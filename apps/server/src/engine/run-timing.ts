import type { RunEvent } from "@astrolabe/contracts/events";

/** How an attempt ended: answered and checked, handed back by the server, or not finished. */
export type AttemptOutcome = "accepted" | "rejected" | "abandoned" | "open";

/**
 * One task attempt. A field that is absent was not measured (never `0` as a stand-in): an attempt
 * that was not submitted has no `openMs`, one that was not checked has no `checkMs`.
 */
export interface TaskTiming {
  taskId: string;
  task: string;
  attempt: number;
  /** task.started to task.submitted, without time the player took to answer a question. */
  clientMs?: number;
  /** Time inside the attempt spent waiting for the player (questions). */
  userMs?: number;
  /** task.submitted to task.accepted or task.rejected: the server checked the answer. */
  checkMs?: number;
  /** End of the previous attempt to this task.started, without player waiting: server work such as jobs. */
  gapBeforeMs?: number;
  /** An attempt that never got an answer: time from its start to the event that closed it. */
  abandonedMs?: number;
  outcome: AttemptOutcome;
}

export interface RunTiming {
  runId: string;
  /** First to last event; absent for a run with fewer than two events. */
  wallMs?: number;
  /** Time the client spent on answered tasks. */
  clientMs: number;
  /** Server checks of answers. */
  checkMs: number;
  /** Server work between tasks (jobs), measured as gaps before attempts. */
  gapMs: number;
  /** Time the run waited for the player (questions, escalations). */
  userMs: number;
  /** Time spent on attempts that never got an answer (handed back, redone, failed). */
  abandonedMs: number;
  /** wall minus everything above: start-up before the first task, publish after the last, an attempt still running. */
  unaccountedMs?: number;
  /** Attempts with a missing part (not submitted, not checked); their sums are lower bounds. */
  unmeasuredAttempts: number;
  tasks: TaskTiming[];
  /** Per task type; `unmeasured` attempts make the sums lower bounds. */
  byTask: Record<
    string,
    { attempts: number; clientMs: number; checkMs: number; gapMs: number; unmeasured: number }
  >;
}

interface Interval {
  from: number;
  to: number;
}

const at = (iso: string): number => Date.parse(iso);

function overlap(a: Interval, list: readonly Interval[]): number {
  let total = 0;
  for (const b of list) total += Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
  return total;
}

/** Phases in which the run waits for the player: question, pause, failure until resume or redo, a finished guide until it is commented on. */
const WAITING: ReadonlySet<string> = new Set(["waiting_user", "paused", "failed", "done"]);

/**
 * Where the time of a run went, from its events alone (no extra bookkeeping). `events` are the
 * events of one run in `seq` order. Attempts the engine drops without an answer (redo, hand-back,
 * failure) are closed by the next attempt or the end of the run and counted as abandoned.
 */
export function summarizeRunTiming(runId: string, events: readonly RunEvent[]): RunTiming {
  const tasks: TaskTiming[] = [];
  const user: Interval[] = [];
  interface Open {
    timing: TaskTiming;
    startedAt: number;
    submittedAt?: number;
  }
  const starts = new Map<TaskTiming, number>();
  let current: Open | undefined;
  let lastEnd: number | undefined;
  let waitingSince: number | undefined;

  const closeWaiting = (now: number): void => {
    if (waitingSince !== undefined) user.push({ from: waitingSince, to: now });
    waitingSince = undefined;
  };
  const abandon = (now: number): void => {
    if (current === undefined) return;
    if (current.submittedAt === undefined) {
      current.timing.abandonedMs = now - current.startedAt;
    }
    current.timing.outcome = "abandoned";
    lastEnd = Math.max(lastEnd ?? now, now);
    current = undefined;
  };

  for (const event of events) {
    const now = at(event.at);
    switch (event.type) {
      case "task.started": {
        closeWaiting(now);
        abandon(now);
        const timing: TaskTiming = {
          taskId: event.taskId,
          task: event.task,
          attempt: event.attempt,
          outcome: "open",
        };
        // a gap is only measured when something ended before this attempt
        if (lastEnd !== undefined) timing.gapBeforeMs = Math.max(0, now - lastEnd);
        tasks.push(timing);
        starts.set(timing, now);
        current = { timing, startedAt: now };
        break;
      }
      case "task.submitted":
        if (current?.timing.taskId === event.taskId) {
          current.submittedAt = now;
          current.timing.clientMs = now - current.startedAt; // user time is taken off below
        }
        break;
      case "task.accepted":
      case "task.rejected":
        if (current?.timing.taskId === event.taskId) {
          if (current.submittedAt !== undefined) current.timing.checkMs = now - current.submittedAt;
          current.timing.outcome = event.type === "task.accepted" ? "accepted" : "rejected";
          lastEnd = Math.max(lastEnd ?? now, now);
          current = undefined;
        }
        break;
      case "run.phase":
        if (WAITING.has(event.phase)) {
          waitingSince ??= now;
          if (event.phase === "failed" || event.phase === "done") abandon(now);
        } else {
          closeWaiting(now);
        }
        break;
      default:
    }
  }
  const last = events.length > 0 ? at((events[events.length - 1] as RunEvent).at) : undefined;
  if (last !== undefined) {
    closeWaiting(last);
  }

  let clientMs = 0;
  let checkMs = 0;
  let gapMs = 0;
  let abandonedMs = 0;
  let unmeasured = 0;
  const byTask: RunTiming["byTask"] = {};
  // user time inside answered attempts and gaps moves to user time
  for (const t of tasks) {
    const from = starts.get(t) as number;
    if (t.clientMs !== undefined) {
      const inside = overlap({ from, to: from + t.clientMs }, user);
      t.userMs = inside;
      t.clientMs -= inside;
      clientMs += t.clientMs;
    }
    if (t.checkMs !== undefined) checkMs += t.checkMs;
    if (t.gapBeforeMs !== undefined) {
      t.gapBeforeMs -= overlap({ from: from - t.gapBeforeMs, to: from }, user);
      gapMs += t.gapBeforeMs;
    }
    if (t.abandonedMs !== undefined) {
      t.abandonedMs -= overlap({ from, to: from + t.abandonedMs }, user);
      abandonedMs += t.abandonedMs;
    }
    // still running, or answered but never checked: its time is a lower bound
    if (t.outcome === "open" || (t.clientMs !== undefined && t.checkMs === undefined)) {
      unmeasured += 1;
    }
    const entry = (byTask[t.task] ??= {
      attempts: 0,
      clientMs: 0,
      checkMs: 0,
      gapMs: 0,
      unmeasured: 0,
    });
    entry.attempts += 1;
    if (t.outcome === "open" || (t.clientMs !== undefined && t.checkMs === undefined)) {
      entry.unmeasured += 1;
    }
    entry.clientMs += t.clientMs ?? 0;
    entry.checkMs += t.checkMs ?? 0;
    entry.gapMs += t.gapBeforeMs ?? 0;
  }
  const userMs = user.reduce((sum, i) => sum + (i.to - i.from), 0);
  const first = events.length > 0 ? at((events[0] as RunEvent).at) : undefined;
  const wallMs =
    first !== undefined && last !== undefined && events.length > 1 ? last - first : undefined;
  return {
    runId,
    ...(wallMs === undefined ? {} : { wallMs }),
    clientMs,
    checkMs,
    gapMs,
    userMs,
    abandonedMs,
    ...(wallMs === undefined
      ? {}
      : { unaccountedMs: wallMs - clientMs - checkMs - gapMs - userMs - abandonedMs }),
    unmeasuredAttempts: unmeasured,
    tasks,
    byTask,
  };
}
