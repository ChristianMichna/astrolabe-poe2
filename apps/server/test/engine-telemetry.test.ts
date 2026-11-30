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
    expect(telemetry.calc.calls).toBeGreaterThan(0);
    expect(telemetry.calc.failedProfiles).toBe(0);
    expect(telemetry.calc.byTask.length).toBeGreaterThan(0);
    expect(telemetry.traffic.toClaudeChars).toBeGreaterThan(0);
    expect(telemetry.traffic.fromClaudeChars).toBeGreaterThanOrEqual(JSON.stringify(first).length);
    expect(telemetry.stages.map((s) => s.stage)).toContain("S2");
    expect(telemetry.pool).toBeUndefined(); // calc-fake has no pool

    await expect(engine.telemetry("00000000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({
      code: "unknown_run",
    });
  });
});
