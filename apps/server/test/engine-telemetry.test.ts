import { describe, expect, it } from "vitest";
import type { ForgeStep } from "@astrolabe/contracts/forge";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, REQUEST, RELEASE, candidate, fixtureCatalog } from "./fixtures.js";

function taskOf(step: ForgeStep) {
  if (step.kind !== "task") throw new Error(`expected task, got ${step.kind}`);
  return step.task;
}

describe("run telemetry in the forge loop", () => {
  it("times the calculations of a run and counts the characters exchanged with Claude", async () => {
    const store = new RunStore(":memory:");
    const engine = new ForgeEngine({
      store,
      telemetry: new TelemetryRecorder(store),
      catalog: fixtureCatalog(),
      calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
      config: CONFIG,
      pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
      calcProfiles: CONFIG.pipelines.poc.calcProfiles,
    });
    const { runId, sessionCode } = await engine.createRun(REQUEST, "poc");
    let t = taskOf((await engine.attach(sessionCode)).next);
    const first = candidate("a", "FixClassA", "FixAscA1");
    let out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload: first });
    t = taskOf(out.next);
    out = await engine.submit({
      runId,
      taskId: t.taskId,
      attempt: 1,
      payload: candidate("b", "FixClassB", "FixAscB1"),
    });
    expect(out.result).toBe("accepted"); // S3 ran on the server and calculated both candidates

    const telemetry = await engine.telemetry(runId);
    expect(telemetry.calc?.calls).toBeGreaterThan(0);
    expect(telemetry.calc?.failedProfiles).toBe(0);
    expect(telemetry.calc?.byTask.length).toBeGreaterThan(0);
    expect(telemetry.traffic?.toClaudeChars).toBeGreaterThan(0);
    expect(telemetry.traffic?.fromClaudeChars).toBeGreaterThanOrEqual(JSON.stringify(first).length);
    expect(telemetry.stages.map((s) => s.stage)).toContain("S2");
    expect(telemetry.pool).toBeUndefined(); // calc-fake has no pool

    await expect(engine.telemetry("00000000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({
      code: "unknown_run",
    });
  });

  it("marks the pool figures when another run's job ran at the same time", async () => {
    const store = new RunStore(":memory:");
    const at = (sec: number): string => new Date(Date.UTC(2026, 10, 30, 12, 0, sec)).toISOString();
    const engine = new ForgeEngine({
      store,
      telemetry: new TelemetryRecorder(store),
      catalog: fixtureCatalog(),
      calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
      config: CONFIG,
      pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
      calcProfiles: CONFIG.pipelines.poc.calcProfiles,
      now: () => new Date(at(0)),
    });
    const a = await engine.createRun(REQUEST, "poc");
    const b = await engine.createRun(REQUEST, "poc");
    const addJob = (runId: string, from: number, to: number): void => {
      const record = store.load(runId);
      if (record === undefined) throw new Error("run missing");
      const job = (state: "running" | "finished", sec: number, seq: number) => ({
        type: "job.state" as const,
        runId: record.runId,
        seq,
        at: at(sec),
        jobKey: "S5.tree",
        label: "Tree search",
        state,
        resumes: 0,
      });
      const first = record.nextSeq;
      record.nextSeq += 2;
      store.save(record, [job("running", from, first), job("finished", to, first + 1)]);
    };
    addJob(a.runId, 10, 100);
    store.addTelemetry([{ kind: "pool", at: at(60), batch: poolBatch }]);
    expect((await engine.telemetry(a.runId)).pool).toMatchObject({
      batches: 1,
      overlappingRuns: false,
    });
    addJob(b.runId, 50, 90);

    const withOverlap = await engine.telemetry(a.runId);
    expect(withOverlap.pool).toMatchObject({ batches: 1, overlappingRuns: true });
    expect(withOverlap.jobs[0]).toMatchObject({ totalMs: 90_000, state: "finished" });

    // A's job covers B's window too, so B's figures are flagged as well.
    expect((await engine.telemetry(b.runId)).pool?.overlappingRuns).toBe(true);
    store.close();
  });
});

const poolBatch = {
  candidates: 10,
  fast: 10,
  slow: 0,
  baseMs: 1,
  candidatesMs: 1,
  chunkMs: 1,
  fallbackMs: 0,
  waitMs: 0,
  workerCpu: { loadMs: 1, patchMs: 1, calcMs: 1, restoreMs: 1 },
  pathsAtOnce: 0,
  ok: true,
};
