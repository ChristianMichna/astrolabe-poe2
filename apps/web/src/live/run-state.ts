import type { RunEvent } from "@astrolabe/contracts/events";

type JobState = Extract<RunEvent, { type: "job.state" }>["state"];

/** What the status strip shows about a run, derived from its event stream only. */
export interface RunLive {
  readonly lastSeq: number;
  /** Time of the newest event (ms since epoch); 0 before the first one. Tells a live change from a replay. */
  readonly lastEventAt: number;
  readonly phase: "planning" | "waiting_user" | "paused" | "done" | "failed" | "created";
  readonly currentTask: { readonly task: string; readonly attempt: number } | undefined;
  readonly acceptedTasks: number;
  readonly rejectedAttempts: number;
  readonly lastFindings: readonly string[];
  readonly calcCompleted: number;
  readonly calcFailure: string | undefined;
  readonly question: { readonly question: string; readonly options: readonly string[] } | undefined;
  readonly guideReady: boolean;
  /** Id of the finished guide (from `guide.ready`), for the export. */
  readonly guideId: string | undefined;
  /** The background job that runs now (tree search, pricing); `resuming` = continued after a restart. */
  readonly job:
    | {
        readonly label: string;
        readonly state: Extract<JobState, "running" | "resuming">;
        readonly resumes: number;
      }
    | undefined;
}

export const EMPTY_RUN: RunLive = {
  lastSeq: -1,
  lastEventAt: 0,
  phase: "created",
  currentTask: undefined,
  acceptedTasks: 0,
  rejectedAttempts: 0,
  lastFindings: [],
  calcCompleted: 0,
  calcFailure: undefined,
  question: undefined,
  guideReady: false,
  guideId: undefined,
  job: undefined,
};

/** Folds one event into the state. Events at or below `lastSeq` are ignored (replays). */
export function applyRunEvent(state: RunLive, event: RunEvent): RunLive {
  if (event.seq <= state.lastSeq) return state;
  const next = { ...state, lastSeq: event.seq, lastEventAt: Date.parse(event.at) };
  switch (event.type) {
    case "run.phase":
      return {
        ...next,
        phase: event.phase,
        // A job runs only while the run plans; in every other phase nothing is calculated.
        job: event.phase === "planning" ? next.job : undefined,
        question: event.phase === "waiting_user" ? next.question : undefined,
      };
    case "task.started":
      return {
        ...next,
        currentTask: { task: event.task, attempt: event.attempt },
        lastFindings: event.attempt === 1 ? [] : next.lastFindings,
      };
    case "task.submitted":
      return next;
    case "task.accepted":
      return {
        ...next,
        acceptedTasks: next.acceptedTasks + 1,
        currentTask: undefined,
        lastFindings: [],
      };
    case "task.rejected":
      return {
        ...next,
        rejectedAttempts: next.rejectedAttempts + 1,
        lastFindings: event.findings.map((f) => f.message),
      };
    case "calc.completed":
      return { ...next, calcCompleted: next.calcCompleted + 1, calcFailure: undefined };
    case "calc.failed":
      return { ...next, calcFailure: event.error.message };
    case "ask_user":
      return { ...next, question: { question: event.question, options: event.options } };
    case "feedback.queued":
      return next;
    case "guide.ready":
      return { ...next, guideReady: true, guideId: event.guideId };
    case "job.state":
      // Finished, failed and cancelled jobs leave nothing to show here.
      return {
        ...next,
        job:
          event.state === "running" || event.state === "resuming"
            ? { label: event.label, state: event.state, resumes: event.resumes }
            : undefined,
      };
  }
}

/** What a notification is about (the same kinds the desktop bridge accepts). */
export type RunNotice = "run-finished" | "run-question" | "run-failed";

/**
 * Which notification a change of the run calls for, if any. Only a change that just happened
 * counts: when the page opens a run again the server replays its events, and a finished run must
 * not announce itself a second time.
 */
export function noticeFor(
  before: RunLive,
  after: RunLive,
  nowMs: number,
  freshMs: number,
): RunNotice | undefined {
  if (after.lastSeq === before.lastSeq) return undefined;
  // An unreadable time (NaN) is not fresh: better no notification than one for a replay.
  if (!(nowMs - after.lastEventAt <= freshMs)) return undefined;
  const waiting = (run: RunLive) => run.phase === "waiting_user" || run.question !== undefined;
  if (waiting(after) && !waiting(before)) return "run-question";
  if (after.phase !== before.phase) {
    if (after.phase === "done") return "run-finished";
    if (after.phase === "failed") return "run-failed";
  }
  return undefined;
}
