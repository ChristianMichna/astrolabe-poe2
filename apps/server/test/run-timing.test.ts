import { describe, expect, it } from "vitest";
import type { RunEvent } from "@astrolabe/contracts/events";
import { summarizeRunTiming } from "../src/engine/run-timing.js";

const RUN = "00000000-0000-4000-8000-000000000001";
let seq = 0;
const at = (s: number): string => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();
const ev = (e: Record<string, unknown>, s: number): RunEvent =>
  ({ runId: RUN, seq: seq++, at: at(s), ...e }) as RunEvent;

describe("summarizeRunTiming", () => {
  it("splits client time, server checks and the gaps between tasks", () => {
    seq = 0;
    const events = [
      ev({ type: "run.phase", phase: "planning" }, 0),
      ev({ type: "task.started", taskId: "S0.skill#1", task: "S0.skill", attempt: 1 }, 1),
      ev({ type: "task.submitted", taskId: "S0.skill#1" }, 41),
      ev({ type: "task.accepted", taskId: "S0.skill#1" }, 42),
      // 600 s of server work (a job) before the next task opens
      ev({ type: "task.started", taskId: "S5.gems#1", task: "S5.gems", attempt: 1 }, 642),
      ev({ type: "task.submitted", taskId: "S5.gems#1" }, 662),
      ev(
        { type: "task.rejected", taskId: "S5.gems#1", findings: [], attempt: 1, maxAttempts: 3 },
        664,
      ),
      ev({ type: "task.started", taskId: "S5.gems#2", task: "S5.gems", attempt: 2 }, 664),
      ev({ type: "run.phase", phase: "done" }, 700),
    ];
    const timing = summarizeRunTiming(RUN, events);
    expect(timing.wallMs).toBe(700_000);
    expect(timing.tasks.map((t) => [t.task, t.attempt, t.outcome])).toEqual([
      ["S0.skill", 1, "accepted"],
      ["S5.gems", 1, "rejected"],
      ["S5.gems", 2, "open"],
    ]);
    expect(timing.tasks[0]).toMatchObject({ openMs: 40_000, checkMs: 1_000 });
    expect(timing.tasks[1]).toMatchObject({ openMs: 20_000, checkMs: 2_000, gapBeforeMs: 600_000 });
    expect(timing.clientMs).toBe(60_000);
    expect(timing.serverMs).toBe(1_000 + 600_000 + 2_000 + 0);
    expect(timing.byTask["S5.gems"]).toEqual({ attempts: 2, clientMs: 20_000, serverMs: 602_000 });
  });

  it("handles a run without tasks", () => {
    seq = 0;
    const timing = summarizeRunTiming(RUN, [ev({ type: "run.phase", phase: "planning" }, 0)]);
    expect(timing).toMatchObject({ wallMs: 0, clientMs: 0, serverMs: 0, tasks: [], byTask: {} });
  });
});
