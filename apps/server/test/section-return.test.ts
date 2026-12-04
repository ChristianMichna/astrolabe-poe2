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

  /**
   * S9.summary with a cut after it (asked again whenever the summary changes), S9.faq, a report,
   * one return of the summary, then S9.after. With `between`, S9.between comes after a rewritten
   * summary and before its cut.
   */
  function cutRun(between: boolean) {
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
    const text = z.object({ text: z.string() });
    const pipeline: Pipeline = {
      id: "section-cut",
      plan: (ctx) => {
        const summary = ctx.result("S9.summary") as { text: string } | undefined;
        if (summary === undefined) return write("S9.summary", text);
        const rewritten = summary.text !== "s1";
        if (between && rewritten && ctx.result("S9.between") === undefined) {
          return write("S9.between", text);
        }
        const cut = ctx.result("S9.cut-summary") as { of: string } | undefined;
        if (cut?.of !== summary.text) {
          return write("S9.cut-summary", z.object({ of: z.string().min(1) }));
        }
        const voice = ctx.result("S9.voice-summary") as { of: string } | undefined;
        if (voice?.of !== summary.text) {
          return write("S9.voice-summary", z.object({ of: z.string().min(1) }));
        }
        if (ctx.result("S9.faq") === undefined) return write("S9.faq", text);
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
        if (ctx.result("S9.after") === undefined) return write("S9.after", text);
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
    return engine;
  }

  async function driver(engine: ForgeEngine) {
    const { runId, sessionCode } = await engine.createRun(REQUEST, "section-cut");
    let step = (await engine.attach(sessionCode)).next;
    return {
      step: () => step,
      answer: async (payload: Record<string, string>, accepted = true) => {
        const t = task(step);
        const out = await engine.submit({ runId, taskId: t.taskId, attempt: t.attempt, payload });
        if ((out.result === "accepted") !== accepted) throw new Error(`unexpected ${out.result}`);
        step = out.next;
      },
    };
  }

  it("shows the findings of a returned part to its cut and voice rounds, and to no later task", async () => {
    const run = await driver(cutRun(false));
    await run.answer({ text: "s1" });
    expect(task(run.step()).findings).toEqual([]);
    await run.answer({ of: "s1" });
    await run.answer({ of: "s1" });
    await run.answer({ text: "faq" });
    // Returned: the summary is written again, then cut again, both with the findings.
    expect(task(run.step())).toMatchObject({
      type: "S9.summary",
      findings: [{ code: "critic_issue" }],
    });
    await run.answer({ text: "s2" });
    const cut = task(run.step());
    expect(cut).toMatchObject({ type: "S9.cut-summary", findings: [{ code: "critic_issue" }] });
    // A cut may only delete: it is told to keep what answers the findings, not to fix them.
    expect(cut.instructions).toContain("may only delete");
    expect(cut.instructions).not.toContain("Redo the answer");
    // A rejected attempt keeps the returned findings next to the check's own.
    await run.answer({ of: "" }, false);
    expect(task(run.step()).findings.map((f) => f.code)).toContain("critic_issue");
    expect(task(run.step()).findings.length).toBeGreaterThan(1);
    await run.answer({ of: "s2" });
    // The voice round comes next and still has them; it is told it may only reword.
    const voice = task(run.step());
    expect(voice).toMatchObject({ type: "S9.voice-summary", findings: [{ code: "critic_issue" }] });
    expect(voice.instructions).toContain("may only reword");
    await run.answer({ of: "s2" });
    expect(task(run.step())).toMatchObject({ type: "S9.after", findings: [] });
    await run.answer({ text: "after" });
    expect(run.step()).toMatchObject({ kind: "done" });
  });

  it("drops carried findings when another task starts before the cut", async () => {
    const run = await driver(cutRun(true));
    await run.answer({ text: "s1" });
    await run.answer({ of: "s1" });
    await run.answer({ of: "s1" });
    await run.answer({ text: "faq" });
    await run.answer({ text: "s2" });
    expect(task(run.step())).toMatchObject({ type: "S9.between", findings: [] });
    await run.answer({ text: "between" });
    expect(task(run.step())).toMatchObject({ type: "S9.cut-summary", findings: [] });
    await run.answer({ of: "s2" });
    expect(task(run.step())).toMatchObject({ type: "S9.voice-summary", findings: [] });
  });

  it("drops carried findings when the part is written anew after a comment", async () => {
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
    const round = z.object({ of: z.string().min(1) });
    const pipeline: Pipeline = {
      id: "section-cut-comment",
      plan: (ctx) => {
        const summary = ctx.result("S9.summary") as { text: string } | undefined;
        if (summary === undefined) return write("S9.summary", z.object({ text: z.string() }));
        const cut = ctx.result("S9.cut-summary") as { of: string } | undefined;
        if (cut?.of !== summary.text) return write("S9.cut-summary", round);
        const voice = ctx.result("S9.voice-summary") as { of: string } | undefined;
        if (voice?.of !== summary.text) return write("S9.voice-summary", round);
        if (ctx.result("S10.report") === undefined) {
          return {
            kind: "server",
            key: "S10.report",
            type: "S10",
            run: async () => ({ n: ++reports }),
          };
        }
        // The second report (after the first comment) returns the summary.
        if (reports === 2 && summary.text === "s2") {
          return {
            kind: "return",
            stage: "S9.summary",
            findings: [finding],
            maxReturns: 2,
            summary: "x",
          };
        }
        if (ctx.result("S11.guide") === undefined) {
          return {
            kind: "server",
            key: "S11.guide",
            type: "S11",
            run: async () => ({ metadata: { guideId: ctx.run.runId, revision: 0 } }),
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
    const { runId, sessionCode } = await engine.createRun(REQUEST, "section-cut-comment");
    let step = (await engine.attach(sessionCode)).next;
    const answer = async (payload: Record<string, string>) => {
      const t = task(step);
      const out = await engine.submit({ runId, taskId: t.taskId, attempt: t.attempt, payload });
      if (out.result !== "accepted") throw new Error("rejected");
      step = out.next;
    };
    const comment = async (id: string) => {
      await engine.intervene(runId, {
        kind: "comment",
        commentId: id,
        section: "S9.summary",
        text: "x",
      });
      step = await engine.next(runId);
    };
    for (const p of [{ text: "s1" }, { of: "s1" }, { of: "s1" }]) await answer(p);
    expect(step).toMatchObject({ kind: "done" });
    await comment("c1");
    for (const p of [{ text: "s2" }, { of: "s2" }, { of: "s2" }]) await answer(p);
    // Returned: the summary is written again with the findings, and its cut takes them.
    expect(task(step)).toMatchObject({ type: "S9.summary", findings: [{ code: "critic_issue" }] });
    await answer({ text: "s3" });
    expect(task(step)).toMatchObject({
      type: "S9.cut-summary",
      findings: [{ code: "critic_issue" }],
    });
    // The player comments on the summary before the rounds are through: its text is gone, and
    // so are the findings carried to its rounds.
    await comment("c2");
    expect(task(step)).toMatchObject({ type: "S9.summary", findings: [] });
    await answer({ text: "s4" });
    expect(task(step)).toMatchObject({ type: "S9.cut-summary", findings: [] });
    await answer({ of: "s4" });
    expect(task(step)).toMatchObject({ type: "S9.voice-summary", findings: [] });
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
