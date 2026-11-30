import { describe, expect, it } from "vitest";
import type { PoolBatchSample, RunEvent } from "@astrolabe/contracts/events";
import {
  stageOf,
  summarizeRunTelemetry,
  type TelemetrySample,
} from "../src/engine/run-telemetry.js";
import { renderRunTelemetry } from "../src/telemetry-text.js";
import { RunStore } from "../src/store/run-store.js";
import { PoolTelemetrySink, TelemetryRecorder } from "../src/telemetry.js";

const RUN = "00000000-0000-4000-8000-000000000001";
let seq = 0;
const at = (s: number): string => new Date(Date.UTC(2026, 10, 30, 12, 0, s)).toISOString();
const ev = (e: Record<string, unknown>, s: number): RunEvent =>
  ({ runId: RUN, seq: seq++, at: at(s), ...e }) as RunEvent;
const finding = (gate: string, code: string) => ({
  gate,
  severity: "error",
  code,
  message: "x",
});

const batch = (patchMs: number, ok = true): PoolBatchSample => ({
  candidates: 100,
  fast: 90,
  slow: 10,
  baseMs: 1000,
  candidatesMs: 9000,
  chunkMs: 8000,
  fallbackMs: 0,
  waitMs: 100,
  workerCpu: { loadMs: 10, patchMs, calcMs: 60, restoreMs: 5 },
  pathsAtOnce: 3,
  ok,
});

function events(): RunEvent[] {
  seq = 0;
  return [
    ev({ type: "run.phase", phase: "planning" }, 0),
    ev({ type: "task.started", taskId: "S5.gems#1", task: "S5.gems", attempt: 1 }, 1),
    ev({ type: "task.submitted", taskId: "S5.gems#1" }, 21),
    ev(
      {
        type: "task.rejected",
        taskId: "S5.gems#1",
        findings: [finding("G1", "unknown_entity"), finding("G1", "unknown_entity")],
        attempt: 1,
        maxAttempts: 3,
      },
      22,
    ),
    ev({ type: "task.started", taskId: "S5.gems#1", task: "S5.gems", attempt: 2 }, 22),
    ev({ type: "task.submitted", taskId: "S5.gems#1" }, 32),
    ev({ type: "task.accepted", taskId: "S5.gems#1" }, 33),
    ev(
      { type: "job.state", jobKey: "S5.tree", label: "Tree search", state: "running", resumes: 0 },
      34,
    ),
    ev(
      { type: "job.state", jobKey: "S5.tree", label: "Tree search", state: "finished", resumes: 0 },
      134,
    ),
    ev({ type: "task.started", taskId: "S9.gear#2", task: "S9.gear", attempt: 1 }, 135),
    ev({ type: "task.submitted", taskId: "S9.gear#2" }, 155),
    ev({ type: "task.accepted", taskId: "S9.gear#2" }, 156),
    ev({ type: "run.phase", phase: "done" }, 157),
  ];
}

const poolIn =
  (list: { at: string; batch: PoolBatchSample }[]) =>
  (windows: readonly { from: string; to: string }[]) =>
    list.filter((p) => windows.some((w) => p.at >= w.from && p.at <= w.to));

const samples: TelemetrySample[] = [
  { kind: "calc", runId: RUN, at: at(5), task: "S5.gems", ms: 400, profiles: 2, failedProfiles: 1 },
  { kind: "calc", runId: RUN, at: at(6), task: "S5.gems", ms: 100, profiles: 2, failedProfiles: 0 },
  { kind: "traffic", runId: RUN, at: at(1), task: "S5.gems", direction: "toClaude", chars: 5000 },
  { kind: "traffic", runId: RUN, at: at(21), task: "S5.gems", direction: "fromClaude", chars: 800 },
  { kind: "traffic", runId: RUN, at: at(135), task: "S9.gear", direction: "toClaude", chars: 7000 },
];

describe("summarizeRunTelemetry", () => {
  const summary = summarizeRunTelemetry({
    runId: RUN,
    events: events(),
    samples,
    poolBatches: poolIn([
      { at: at(50), batch: batch(700) }, // inside the job
      { at: at(100), batch: batch(300, false) }, // inside the job, failed
      { at: at(140), batch: batch(9000) }, // after the job: not this run's search
    ]),
    samplesLost: 0,
    overlappingRuns: () => true,
    now: new Date(at(200)),
  });

  it("groups attempts into stages and counts sent-back answers", () => {
    expect(summary.stages.map((s) => [s.stage, s.attempts, s.rejected, s.accepted])).toEqual([
      ["S5", 2, 1, 1],
      ["S9", 1, 0, 1],
    ]);
    expect(summary.stages[0]).toMatchObject({ clientMs: 30_000, checkMs: 2_000 });
    expect(summary.wallMs).toBe(157_000);
  });

  it("counts each finding of a rejected answer by task, gate and code", () => {
    expect(summary.gates).toEqual([
      { task: "S5.gems", gate: "G1", code: "unknown_entity", count: 2 },
    ]);
    expect(summary.gatesOmitted).toBe(0);
  });

  it("measures a job from its events", () => {
    expect(summary.jobs).toEqual([
      { jobKey: "S5.tree", label: "Tree search", starts: 1, totalMs: 100_000, state: "finished" },
    ]);
  });

  it("sums only the pool batches that finished inside a job window", () => {
    expect(summary.pool).toMatchObject({
      batches: 2,
      failedBatches: 1,
      candidates: 200,
      overlappingRuns: true,
    });
    expect(summary.pool?.workerCpu.patchMs).toBe(1000);
  });

  it("leaves the pool out when no job ran", () => {
    const noJob = summarizeRunTelemetry({
      runId: RUN,
      events: events().filter((e) => e.type !== "job.state"),
      samples: [],
      poolBatches: poolIn([{ at: at(50), batch: batch(700) }]),
      samplesLost: 0,
      overlappingRuns: () => false,
      now: new Date(at(200)),
    });
    expect(noJob.pool).toBeUndefined();
  });

  it("totals the calc calls and the traffic per stage", () => {
    expect(summary.calc).toMatchObject({ calls: 2, ms: 500, failedProfiles: 1 });
    expect(summary.traffic).toMatchObject({ toClaudeChars: 12_000, fromClaudeChars: 800 });
    expect(summary.traffic?.byStage.map((s) => s.stage)).toEqual(["S5", "S9"]);
  });

  it("counts an unfinished job up to now and a restart as a second start", () => {
    seq = 0;
    const running = summarizeRunTelemetry({
      runId: RUN,
      events: [
        ev(
          {
            type: "job.state",
            jobKey: "S5.tree",
            label: "Tree search",
            state: "running",
            resumes: 0,
          },
          0,
        ),
        ev(
          {
            type: "job.state",
            jobKey: "S5.tree",
            label: "Tree search",
            state: "resuming",
            resumes: 1,
          },
          60,
        ),
      ],
      samples: [],
      poolBatches: poolIn([]),
      samplesLost: 0,
      overlappingRuns: () => false,
      now: new Date(at(100)),
    });
    // the first start ended at the last event before the restart; the app was off in between
    expect(running.jobs[0]).toMatchObject({ starts: 2, totalMs: 0, state: "resuming" });
  });

  it("counts the job that runs now up to now, and a job nobody runs only up to the last event", () => {
    seq = 0;
    const open = [
      ev({ type: "job.state", jobKey: "S5.tree", label: "Tree", state: "running", resumes: 0 }, 0),
      ev({ type: "run.phase", phase: "waiting_user" }, 30),
    ];
    const base = {
      runId: RUN,
      events: open,
      samples: [],
      poolBatches: poolIn([]),
      samplesLost: 0,
      overlappingRuns: () => false,
      now: new Date(at(1000)),
    };
    expect(summarizeRunTelemetry({ ...base, runningJobKey: "S5.tree" }).jobs[0]?.totalMs).toBe(
      1_000_000,
    );
    expect(summarizeRunTelemetry(base).jobs[0]?.totalMs).toBe(30_000);
  });

  it("books job time to the stage of the job, also a stage without a Claude task", () => {
    seq = 0;
    const t = summarizeRunTelemetry({
      runId: RUN,
      events: [
        ev({ type: "task.started", taskId: "S2.c#1", task: "S2.candidate", attempt: 1 }, 0),
        ev({ type: "task.submitted", taskId: "S2.c#1" }, 5),
        ev({ type: "task.accepted", taskId: "S2.c#1" }, 6),
        ev(
          { type: "job.state", jobKey: "S3.evaluate", label: "Eval", state: "running", resumes: 0 },
          7,
        ),
        ev(
          {
            type: "job.state",
            jobKey: "S3.evaluate",
            label: "Eval",
            state: "finished",
            resumes: 0,
          },
          607,
        ),
        ev({ type: "task.started", taskId: "S4.v#2", task: "S4.choice", attempt: 1 }, 608),
      ],
      samples: [],
      poolBatches: poolIn([]),
      samplesLost: 0,
      overlappingRuns: () => false,
      now: new Date(at(700)),
    });
    expect(t.stages.map((x) => [x.stage, x.attempts, x.jobMs])).toEqual([
      ["S2", 1, 0],
      ["S3", 0, 600_000],
      ["S4", 1, 0],
    ]);
  });

  it("does not invent calc or traffic figures when nothing was recorded", () => {
    seq = 0;
    const t = summarizeRunTelemetry({
      runId: RUN,
      events: events(),
      samples: [],
      poolBatches: poolIn([]),
      samplesLost: 3,
      overlappingRuns: () => false,
      now: new Date(at(200)),
    });
    expect(t.calc).toBeUndefined();
    expect(t.traffic).toBeUndefined();
    expect(t.samplesLost).toBe(3);
    const text = renderRunTelemetry(
      { runId: RUN as never, phase: "done", createdAt: at(0), updatedAt: at(157) },
      t,
    );
    expect(text).toContain("calc: not measured");
    expect(text).toContain("traffic: not measured");
    expect(text).toContain("3 measurement(s) could not be stored");
  });

  it("renders a short text report", () => {
    const text = renderRunTelemetry(
      { runId: RUN as never, phase: "done", createdAt: at(0), updatedAt: at(157) },
      summary,
    );
    expect(text).toContain("S5: 2 attempts (1 sent back)");
    expect(text).toContain("sent back: S5.gems G1/unknown_entity x2");
    expect(text).toContain("tokens are not measurable");
  });
});

describe("stageOf", () => {
  it("names the stage of a task and nothing for other keys", () => {
    expect(stageOf("S9.gear")).toBe("S9");
    expect(stageOf("S11")).toBe("S11");
    expect(stageOf("S12")).toBeUndefined();
    expect(stageOf("server")).toBeUndefined();
  });
});

describe("telemetry store", () => {
  it("keeps samples per run, pool batches apart, and prunes old pool batches only", () => {
    const store = new RunStore(":memory:");
    store.addTelemetry([...samples, { kind: "pool", at: at(50), batch: batch(700) }]);
    store.addTelemetry([{ kind: "pool", at: at(5000), batch: batch(1) }]);
    expect(store.telemetryOf(RUN)).toEqual(samples);
    const window = [{ from: at(0), to: at(100) }];
    expect(store.poolTelemetryIn(window).map((p) => p.batch.workerCpu.patchMs)).toEqual([700]);
    // overlapping windows do not count a batch twice
    expect(store.poolTelemetryIn([...window, { from: at(40), to: at(60) }])).toHaveLength(1);
    expect(store.pruneTelemetry(at(1000))).toBe(1);
    expect(store.poolTelemetryIn(window)).toHaveLength(0);
    expect(store.telemetryOf(RUN)).toHaveLength(samples.length);
  });
});

describe("recorder and pool sink", () => {
  it("counts a sample it could not store instead of throwing", () => {
    const warnings: string[] = [];
    const recorder = new TelemetryRecorder(
      {
        addTelemetry: () => {
          throw new Error("disk full");
        },
      },
      { info: () => undefined, error: () => undefined, warn: (m) => warnings.push(m) },
    );
    recorder.traffic(RUN, "S5.gems", "toClaude", 10);
    recorder.traffic(RUN, "S5.gems", "toClaude", 10);
    recorder.flush();
    expect(recorder.lost).toBe(2);
    expect(warnings).toEqual(["telemetry samples lost"]);
  });

  it("keeps early pool batches until the recorder is bound and rejects unknown shapes", () => {
    const stored: TelemetrySample[] = [];
    const warnings: string[] = [];
    const sink = new PoolTelemetrySink({
      info: () => undefined,
      error: () => undefined,
      warn: (m) => warnings.push(m),
    });
    sink.record({ type: "batch-timed", ...batch(5) }); // extra `type` of the pool event is fine
    sink.record({ candidates: "many" });
    const recorder = new TelemetryRecorder({ addTelemetry: (s) => stored.push(...s) });
    sink.bind(recorder);
    sink.record(batch(6));
    recorder.flush();
    expect(stored.map((s) => (s.kind === "pool" ? s.batch.workerCpu.patchMs : -1))).toEqual([5, 6]);
    expect(warnings).toEqual(["pool batch timing has an unexpected shape"]);
  });
});
