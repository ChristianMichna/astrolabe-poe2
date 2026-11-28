import type { RunEvent } from "@astrolabe/contracts/events";

/** One task attempt as seen in the event log. */
export interface TaskTiming {
  taskId: string;
  task: string;
  attempt: number;
  /** task.started to task.submitted: the task was open on the client (reading, thinking, research, tool calls). */
  openMs: number | undefined;
  /** task.submitted to task.accepted or task.rejected: the server checked the answer. */
  checkMs: number | undefined;
  /** End of the previous task (accepted) to this task.started: server work such as jobs (tree search) between tasks. */
  gapBeforeMs: number | undefined;
  outcome: "accepted" | "rejected" | "open";
}

export interface RunTiming {
  runId: string;
  /** First to last event. */
  wallMs: number;
  /** Sum of `openMs`: time the client spent on tasks. */
  clientMs: number;
  /** Sum of `checkMs` and `gapBeforeMs`: time the server spent between and after answers. */
  serverMs: number;
  tasks: TaskTiming[];
  /** Per task type: attempts, client time and server time. */
  byTask: Record<string, { attempts: number; clientMs: number; serverMs: number }>;
}

const ms = (from: string | undefined, to: string | undefined): number | undefined =>
  from === undefined || to === undefined ? undefined : Date.parse(to) - Date.parse(from);

/**
 * Where the time of a run went, from its events alone (no extra bookkeeping). `events` are the
 * events of one run in `seq` order. A gap before a task that never ran on the client (server steps)
 * shows as `gapBeforeMs` of the next client task.
 */
export function summarizeRunTiming(runId: string, events: readonly RunEvent[]): RunTiming {
  const tasks: TaskTiming[] = [];
  const open = new Map<string, { timing: TaskTiming; startedAt: string; submittedAt?: string }>();
  let lastEnd: string | undefined;
  for (const event of events) {
    switch (event.type) {
      case "task.started": {
        const timing: TaskTiming = {
          taskId: event.taskId,
          task: event.task,
          attempt: event.attempt,
          openMs: undefined,
          checkMs: undefined,
          gapBeforeMs: ms(lastEnd, event.at),
          outcome: "open",
        };
        tasks.push(timing);
        open.set(event.taskId, { timing, startedAt: event.at });
        break;
      }
      case "task.submitted": {
        const entry = open.get(event.taskId);
        if (entry === undefined) break;
        entry.submittedAt = event.at;
        entry.timing.openMs = ms(entry.startedAt, event.at);
        break;
      }
      case "task.accepted":
      case "task.rejected": {
        const entry = open.get(event.taskId);
        if (entry === undefined) break;
        entry.timing.checkMs = ms(entry.submittedAt, event.at);
        entry.timing.outcome = event.type === "task.accepted" ? "accepted" : "rejected";
        lastEnd = event.at;
        open.delete(event.taskId);
        break;
      }
      default:
    }
  }
  const byTask: RunTiming["byTask"] = {};
  let clientMs = 0;
  let serverMs = 0;
  for (const t of tasks) {
    const client = t.openMs ?? 0;
    const server = (t.checkMs ?? 0) + (t.gapBeforeMs ?? 0);
    clientMs += client;
    serverMs += server;
    const entry = (byTask[t.task] ??= { attempts: 0, clientMs: 0, serverMs: 0 });
    entry.attempts += 1;
    entry.clientMs += client;
    entry.serverMs += server;
  }
  const first = events[0]?.at;
  const last = events[events.length - 1]?.at;
  return {
    runId,
    wallMs: ms(first, last) ?? 0,
    clientMs,
    serverMs,
    tasks,
    byTask,
  };
}
