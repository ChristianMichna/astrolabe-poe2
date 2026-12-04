import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTask, type Pipeline } from "@astrolabe/agents";
import type { ForgeStep } from "@astrolabe/contracts/forge";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, REQUEST, RELEASE, fixtureCatalog } from "./fixtures.js";

const finding = {
  gate: "G8" as const,
  severity: "error" as const,
  code: "critic_issue",
  message: "The summary contradicts the data.",
  returnTo: "S9.summary",
};

function task(step: ForgeStep) {
  if (step.kind !== "task") throw new Error(`expected task, got ${JSON.stringify(step)}`);
  return step.task;
}

describe("a gate returns one guide section", () => {
  it("redoes every returned section, each with its own findings", async () => {
    let reports = 0;
    const pipeline: Pipeline = {
      id: "section-return",
      plan: (ctx) => {
        for (const key of ["S9.summary", "S9.faq"]) {
          if (ctx.result(key) === undefined) {
            return {
              kind: "task",
              spec: defineTask<{ text: string }>({
                key,
                type: key,
                instructions: `Write ${key}.`,
                promptVersion: "t",
                context: {},
                schema: z.object({ text: z.string() }),
                allowedTools: [],
              }),
            };
          }
        }
        if (ctx.result("S10.report") === undefined) {
          return {
            kind: "server",
            key: "S10.report",
            type: "S10",
            run: async () => ({ n: ++reports }),
          };
        }
        if (reports === 1) {
          return {
            kind: "return",
            stage: "S9.summary",
            findings: [finding, { ...finding, code: "other", returnTo: "S9.faq" }],
            maxReturns: 2,
            summary: "x",
          };
        }
        return { kind: "done" };
      },
    };
    const store = new RunStore(":memory:");
    const engine = new ForgeEngine({
      store,
      catalog: fixtureCatalog(),
      calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
      config: CONFIG,
      pipelines: [pipeline],
      calcProfiles: CONFIG.pipelines.poc.calcProfiles,
    });
    const { runId, sessionCode } = await engine.createRun(REQUEST, "section-return");
    let t = task((await engine.attach(sessionCode)).next);
    let out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload: { text: "s1" } });
    if (out.result !== "accepted") throw new Error("rejected");
    t = task(out.next);
    out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload: { text: "faq" } });
    if (out.result !== "accepted") throw new Error("rejected");
    // The gates returned both sections: each is asked again, with the findings that name it.
    t = task(out.next);
    expect(t.type).toBe("S9.summary");
    expect(t.findings).toEqual([expect.objectContaining({ code: "critic_issue" })]);
    // The task says it was returned, so the findings are not overlooked.
    expect(t.instructions).toContain("returned this task");
    out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload: { text: "s2" } });
    if (out.result !== "accepted") throw new Error("rejected");
    t = task(out.next);
    expect(t.type).toBe("S9.faq");
    expect(t.findings).toEqual([expect.objectContaining({ code: "other" })]);
    out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload: { text: "faq2" } });
    expect(out).toMatchObject({ result: "accepted", next: { kind: "done" } });
    // Validation ran again.
    expect(reports).toBe(2);
  });

  it("shows the findings of a returned part to its cut, and to no later task", async () => {
    let reports = 0;
    const write = (key: string, schema: z.ZodType<object>) => ({
      kind: "task" as const,
      spec: defineTask<object>({
        key,
        type: key,
        instructions: `Do ${key}.`,
        promptVersion: "t",
        context: {},
        schema,
        allowedTools: [],
      }),
    });
    const pipeline: Pipeline = {
      id: "section-cut",
      plan: (ctx) => {
        const summary = ctx.result("S9.summary") as { text: string } | undefined;
        if (summary === undefined) return write("S9.summary", z.object({ text: z.string() }));
        // The cut is made from one version of the part and asked again once the part changes.
        const cut = ctx.result("S9.cut-summary") as { of: string } | undefined;
        if (cut?.of !== summary.text) return write("S9.cut-summary", z.object({ of: z.string() }));
        if (ctx.result("S9.faq") === undefined)
          return write("S9.faq", z.object({ text: z.string() }));
        if (ctx.result("S10.report") === undefined) {
          return {
            kind: "server",
            key: "S10.report",
            type: "S10",
            run: async () => ({ n: ++reports }),
          };
        }
        if (reports === 1) {
          return {
            kind: "return",
            stage: "S9.summary",
            findings: [finding],
            maxReturns: 2,
            summary: "x",
          };
        }
        if (ctx.result("S9.after") === undefined)
          return write("S9.after", z.object({ text: z.string() }));
        return { kind: "done" };
      },
    };
    const store = new RunStore(":memory:");
    const engine = new ForgeEngine({
      store,
      catalog: fixtureCatalog(),
      calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
      config: CONFIG,
      pipelines: [pipeline],
      calcProfiles: CONFIG.pipelines.poc.calcProfiles,
    });
    const { runId, sessionCode } = await engine.createRun(REQUEST, "section-cut");
    let step = (await engine.attach(sessionCode)).next;
    const answer = async (payload: Record<string, string>) => {
      const t = task(step);
      const out = await engine.submit({ runId, taskId: t.taskId, attempt: 1, payload });
      if (out.result !== "accepted") throw new Error("rejected");
      step = out.next;
    };
    await answer({ text: "s1" });
    expect(task(step).findings).toEqual([]);
    await answer({ of: "s1" });
    await answer({ text: "faq" });
    // Returned: the summary is written again, then cut again, both with the findings.
    expect(task(step)).toMatchObject({ type: "S9.summary", findings: [{ code: "critic_issue" }] });
    await answer({ text: "s2" });
    expect(task(step)).toMatchObject({
      type: "S9.cut-summary",
      findings: [{ code: "critic_issue" }],
    });
    await answer({ of: "s2" });
    expect(task(step)).toMatchObject({ type: "S9.after", findings: [] });
    await answer({ text: "after" });
    expect(step).toMatchObject({ kind: "done" });
  });

  it("counts the returns of each part, so pairing parts does not stretch the budget", async () => {
    let reports = 0;
    const pipeline: Pipeline = {
      id: "section-budget",
      plan: (ctx) => {
        for (const key of ["S9.summary", "S9.faq"]) {
          if (ctx.result(key) === undefined) {
            return {
              kind: "task",
              spec: defineTask<{ text: string }>({
                key,
                type: key,
                instructions: `Write ${key}.`,
                promptVersion: "t",
                context: {},
                schema: z.object({ text: z.string() }),
                allowedTools: [],
              }),
            };
          }
        }
        if (ctx.result("S10.report") === undefined) {
          return {
            kind: "server",
            key: "S10.report",
            type: "S10",
            run: async () => ({ n: ++reports }),
          };
        }
        // Returns faq alone every time; maxReturns is 2.
        return {
          kind: "return",
          stage: "S9.faq",
          findings: [{ ...finding, returnTo: "S9.faq" }],
          maxReturns: 2,
          summary: "x",
        };
      },
    };
    const store = new RunStore(":memory:");
    const engine = new ForgeEngine({
      store,
      catalog: fixtureCatalog(),
      calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
      config: CONFIG,
      pipelines: [pipeline],
      calcProfiles: CONFIG.pipelines.poc.calcProfiles,
    });
    const { runId, sessionCode } = await engine.createRun(REQUEST, "section-budget");
    let step = (await engine.attach(sessionCode)).next;
    for (let i = 0; i < 10 && step.kind === "task"; i++) {
      const out = await engine.submit({
        runId,
        taskId: step.task.taskId,
        attempt: 1,
        payload: { text: "t" },
      });
      if (out.result !== "accepted") throw new Error("rejected");
      step = out.next;
    }
    // faq was written once and returned twice; the third return fails the run visibly.
    expect(step).toMatchObject({ kind: "failed", error: { code: "returns_exhausted" } });
    expect(reports).toBe(3);
  });
});
