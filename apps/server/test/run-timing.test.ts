import { describe, expect, it } from "vitest";
import type { RunEvent } from "@astrolabe/contracts/events";
import { summarizeRunTiming } from "../src/engine/run-timing.js";

const RUN = "00000000-0000-4000-8000-000000000001";
let seq = 0;
const at = (s: number): string => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();
const ev = (e: Record<string, unknown>, s: number): RunEvent =>
  ({ runId: RUN, seq: seq++, at: at(s), ...e }) as RunEvent;
const started = (id: string, task: string, attempt: number, s: number): RunEvent =>
  ev({ type: "task.started", taskId: id, task, attempt }, s);

describe("summarizeRunTiming", () => {
  it("splits client time, server checks and the gaps between tasks; a retry keeps its task id", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      started("S0.skill#1", "S0.skill", 1, 1),
      ev({ type: "task.submitted", taskId: "S0.skill#1" }, 41),
      ev({ type: "task.accepted", taskId: "S0.skill#1" }, 42),
      // 600 s of server work (a job) before the next task opens
      started("S5.gems#1", "S5.gems", 1, 642),
      ev({ type: "task.submitted", taskId: "S5.gems#1" }, 662),
      ev(
        { type: "task.rejected", taskId: "S5.gems#1", findings: [], attempt: 1, maxAttempts: 3 },
        664,
      ),
      started("S5.gems#1", "S5.gems", 2, 664),
      ev({ type: "task.submitted", taskId: "S5.gems#1" }, 674),
      ev({ type: "task.accepted", taskId: "S5.gems#1" }, 675),
      ev({ type: "run.phase", phase: "done" }, 700),
    ];
    const t = summarizeRunTiming(RUN, events);
    expect(t.wallMs).toBe(700_000);
    expect(t.tasks.map((x) => [x.task, x.attempt, x.outcome])).toEqual([
      ["S0.skill", 1, "accepted"],
      ["S5.gems", 1, "rejected"],
      ["S5.gems", 2, "accepted"],
    ]);
    expect(t.tasks[0]).toMatchObject({ clientMs: 40_000, checkMs: 1_000 });
    expect(t.tasks[1]).toMatchObject({ clientMs: 20_000, checkMs: 2_000, gapBeforeMs: 600_000 });
    expect(t.clientMs).toBe(70_000);
    expect(t.checkMs).toBe(4_000);
    expect(t.gapMs).toBe(600_000);
    // 25 s after the last answer (publish) and 1 s before the first task are not hidden
    expect(t.unaccountedMs).toBe(700_000 - 70_000 - 4_000 - 600_000 - 0);
    expect(t.unmeasuredAttempts).toBe(0);
    expect(t.byTask["S5.gems"]).toEqual({
      attempts: 2,
      clientMs: 30_000,
      checkMs: 3_000,
      gapMs: 600_000,
      unmeasured: 0,
    });
  });

  it("books an attempt the engine dropped as abandoned, not as server time of the next gap", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      started("S6.notes#1", "S6.notes", 1, 10),
      // redone before any answer: the next attempt opens at 100
      started("S6.notes#1", "S6.notes", 1, 100),
      ev({ type: "task.submitted", taskId: "S6.notes#1" }, 130),
      ev({ type: "task.accepted", taskId: "S6.notes#1" }, 131),
    ];
    const t = summarizeRunTiming(RUN, events);
    expect(t.tasks[0]).toMatchObject({ outcome: "abandoned", abandonedMs: 90_000 });
    expect(t.tasks[0]?.clientMs).toBeUndefined();
    expect(t.tasks[1]?.gapBeforeMs).toBe(0);
    expect(t.abandonedMs).toBe(90_000);
    expect(t.gapMs).toBe(0);
  });

  it("books player waiting by run phase: question, escalation, pause and failure", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      started("S4.pick#1", "S4.selection", 1, 1),
      // the engine sets the phase first, then the question event
      ev({ type: "run.phase", phase: "waiting_user" }, 11),
      ev({ type: "ask_user", askId: "a", question: "q", options: [] }, 11),
      ev({ type: "run.phase", phase: "planning" }, 61),
      ev({ type: "task.submitted", taskId: "S4.pick#1" }, 71),
      ev({ type: "task.accepted", taskId: "S4.pick#1" }, 72),
      // a pause; the intervention event arrives at the same moment and must not end it
      ev({ type: "run.phase", phase: "paused" }, 73),
      ev({ type: "feedback.queued", intervention: { kind: "pause" } }, 73),
      ev({ type: "run.phase", phase: "planning" }, 373),
      started("S4.pick#2", "S4.selection", 1, 374),
    ];
    const t = summarizeRunTiming(RUN, events);
    expect(t.userMs).toBe(50_000 + 300_000);
    expect(t.tasks[0]).toMatchObject({ clientMs: 20_000, userMs: 50_000 });
    expect(t.tasks[1]?.gapBeforeMs).toBe(2_000);
    expect(t.unmeasuredAttempts).toBe(1);
    expect(t.byTask["S4.selection"]?.unmeasured).toBe(1);
  });

  it("does not count the player's waiting twice in an abandoned attempt; the failed state waits", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      started("S6.notes#1", "S6.notes", 1, 0),
      ev({ type: "run.phase", phase: "waiting_user" }, 10),
      ev({ type: "run.phase", phase: "planning" }, 200),
      ev({ type: "run.phase", phase: "failed" }, 210),
      // resumed after 50 minutes
      ev({ type: "run.phase", phase: "planning" }, 3210),
      started("S6.notes#1", "S6.notes", 1, 3211),
      ev({ type: "task.submitted", taskId: "S6.notes#1" }, 3220),
      ev({ type: "task.accepted", taskId: "S6.notes#1" }, 3221),
    ];
    const t = summarizeRunTiming(RUN, events);
    expect(t.tasks[0]).toMatchObject({ outcome: "abandoned", abandonedMs: 20_000 });
    expect(t.userMs).toBe(190_000 + 3_000_000);
    expect(t.gapMs).toBe(1_000);
    expect(t.unaccountedMs).toBeGreaterThanOrEqual(0);
  });

  it("books the idle time of a finished run, reopened by a comment, as player time", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      started("S9.faq#1", "S9.faq", 1, 1),
      ev({ type: "task.submitted", taskId: "S9.faq#1" }, 5),
      ev({ type: "task.accepted", taskId: "S9.faq#1" }, 6),
      ev({ type: "run.phase", phase: "done" }, 7),
      ev({ type: "run.phase", phase: "planning" }, 86_407),
      started("S9.faq#1", "S9.faq", 1, 86_408),
    ];
    const t = summarizeRunTiming(RUN, events);
    expect(t.userMs).toBe(86_400_000);
    expect(t.tasks[1]?.gapBeforeMs).toBe(2_000);
  });

  it("does not invent numbers for a run without tasks or too few events", () => {
    seq = 0;
    const t = summarizeRunTiming(RUN, [ev({ type: "run.phase", phase: "planning" }, 0)]);
    expect(t.wallMs).toBeUndefined();
    expect(t.unaccountedMs).toBeUndefined();
    expect(t).toMatchObject({ clientMs: 0, tasks: [], byTask: {}, unmeasuredAttempts: 0 });
  });
});
