import { describe, expect, it } from "vitest";
import type { RunEvent } from "@astrolabe/contracts/events";
import { applyRunEvent, EMPTY_RUN, noticeFor } from "./run-state";

const base = { runId: "r1", at: "2026-01-01T00:00:00Z" };
const ev = (seq: number, rest: Record<string, unknown>) => ({ ...base, seq, ...rest }) as RunEvent;

describe("applyRunEvent", () => {
  it("tracks phase, tasks and sent-back answers", () => {
    let s = EMPTY_RUN;
    s = applyRunEvent(s, ev(0, { type: "run.phase", phase: "planning" }));
    s = applyRunEvent(
      s,
      ev(1, { type: "task.started", taskId: "t1", task: "S2.candidates", attempt: 1 }),
    );
    s = applyRunEvent(
      s,
      ev(2, {
        type: "task.rejected",
        taskId: "t1",
        attempt: 1,
        maxAttempts: 3,
        findings: [
          { gate: "G1", severity: "error", code: "unknown_entity", message: "No such gem" },
        ],
      }),
    );
    expect(s.lastFindings).toEqual(["No such gem"]);
    expect(s.rejectedAttempts).toBe(1);
    s = applyRunEvent(
      s,
      ev(3, { type: "task.started", taskId: "t1", task: "S2.candidates", attempt: 2 }),
    );
    expect(s.lastFindings).toEqual(["No such gem"]);
    s = applyRunEvent(s, ev(4, { type: "task.accepted", taskId: "t1" }));
    expect(s).toMatchObject({
      phase: "planning",
      acceptedTasks: 1,
      currentTask: undefined,
      lastFindings: [],
    });
  });

  it("ignores replayed events", () => {
    const first = applyRunEvent(EMPTY_RUN, ev(5, { type: "calc.completed", calcId: "c" }));
    const again = applyRunEvent(first, ev(5, { type: "calc.completed", calcId: "c" }));
    expect(again.calcCompleted).toBe(1);
    expect(again).toBe(first);
  });

  it("shows a failed calculation and clears it after the next success", () => {
    let s = applyRunEvent(
      EMPTY_RUN,
      ev(0, { type: "calc.failed", error: { code: "timeout", message: "Worker timed out" } }),
    );
    expect(s.calcFailure).toBe("Worker timed out");
    s = applyRunEvent(s, ev(1, { type: "calc.completed", calcId: "c" }));
    expect(s.calcFailure).toBeUndefined();
  });

  it("keeps the question until the run leaves waiting_user", () => {
    let s = applyRunEvent(
      EMPTY_RUN,
      ev(0, { type: "ask_user", askId: "a", question: "Which one?", options: ["A"] }),
    );
    s = applyRunEvent(s, ev(1, { type: "run.phase", phase: "waiting_user" }));
    expect(s.question?.question).toBe("Which one?");
    s = applyRunEvent(s, ev(2, { type: "run.phase", phase: "planning" }));
    expect(s.question).toBeUndefined();
  });

  it("keeps the guide id of guide.ready for the export", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const s = applyRunEvent(EMPTY_RUN, ev(0, { type: "guide.ready", guideId: id }));
    expect(s.guideReady).toBe(true);
    expect(s.guideId).toBe(id);
    expect(EMPTY_RUN.guideId).toBeUndefined();
  });

  it("shows a background job, marks one that continues after a restart, and clears it at the end", () => {
    const job = { type: "job.state", jobKey: "S5.tree", label: "searching the tree" };
    let s = applyRunEvent(EMPTY_RUN, ev(0, { ...job, state: "running", resumes: 0 }));
    expect(s.job).toEqual({ label: "searching the tree", state: "running", resumes: 0 });
    s = applyRunEvent(s, ev(1, { ...job, state: "resuming", resumes: 1 }));
    expect(s.job).toEqual({ label: "searching the tree", state: "resuming", resumes: 1 });
    s = applyRunEvent(s, ev(2, { ...job, state: "finished", resumes: 1 }));
    expect(s.job).toBeUndefined();
    s = applyRunEvent(s, ev(3, { ...job, state: "running", resumes: 0 }));
    s = applyRunEvent(s, ev(4, { ...job, state: "failed", resumes: 0 }));
    expect(s.job).toBeUndefined();
    // A redone stage cancels the job; a pause or a question means nothing is calculated now.
    s = applyRunEvent(s, ev(5, { ...job, state: "running", resumes: 0 }));
    s = applyRunEvent(s, ev(6, { ...job, state: "cancelled", resumes: 0 }));
    expect(s.job).toBeUndefined();
    s = applyRunEvent(s, ev(7, { ...job, state: "resuming", resumes: 1 }));
    s = applyRunEvent(s, ev(8, { type: "run.phase", phase: "paused" }));
    expect(s.job).toBeUndefined();
  });
});

describe("noticeFor", () => {
  const now = Date.parse("2026-01-01T00:00:30Z");
  const fresh = 120_000;
  const step = (state: typeof EMPTY_RUN, seq: number, rest: Record<string, unknown>) =>
    applyRunEvent(state, ev(seq, rest));

  it("announces a finished run, a failed run and a question", () => {
    const planning = step(EMPTY_RUN, 0, { type: "run.phase", phase: "planning" });
    const done = step(planning, 1, { type: "run.phase", phase: "done" });
    expect(noticeFor(planning, done, now, fresh)).toBe("run-finished");
    const failed = step(planning, 1, { type: "run.phase", phase: "failed" });
    expect(noticeFor(planning, failed, now, fresh)).toBe("run-failed");
    const asked = step(planning, 1, {
      type: "ask_user",
      askId: "a",
      question: "Which?",
      options: [],
    });
    expect(noticeFor(planning, asked, now, fresh)).toBe("run-question");
  });

  it("announces a question once, not again when the phase follows", () => {
    const planning = step(EMPTY_RUN, 0, { type: "run.phase", phase: "planning" });
    const asked = step(planning, 1, {
      type: "ask_user",
      askId: "a",
      question: "Which?",
      options: [],
    });
    const waiting = step(asked, 2, { type: "run.phase", phase: "waiting_user" });
    expect(noticeFor(asked, waiting, now, fresh)).toBeUndefined();
  });

  it("treats an unreadable event time as not fresh", () => {
    const planning = step(EMPTY_RUN, 0, { type: "run.phase", phase: "planning" });
    const done = applyRunEvent(planning, {
      ...ev(1, { type: "run.phase", phase: "done" }),
      at: "x",
    });
    expect(noticeFor(planning, done, now, fresh)).toBeUndefined();
  });

  it("stays silent for a replayed run and for changes that are not the end", () => {
    const planning = step(EMPTY_RUN, 0, { type: "run.phase", phase: "planning" });
    const done = step(planning, 1, { type: "run.phase", phase: "done" });
    const later = now + 10 * fresh;
    expect(noticeFor(planning, done, later, fresh)).toBeUndefined();
    const task = step(planning, 1, {
      type: "task.started",
      taskId: "t",
      task: "S2.candidates",
      attempt: 1,
    });
    expect(noticeFor(planning, task, now, fresh)).toBeUndefined();
    expect(noticeFor(done, done, now, fresh)).toBeUndefined();
  });
});
