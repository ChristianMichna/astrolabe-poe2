import { describe, expect, it, vi } from "vitest";
import { BuildState, type RichText } from "@astrolabe/contracts/build";
import { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import type { ProgressionStageTree } from "../src/ports.js";
import {
  ascendancyPointsByStage,
  type S6Config,
  StoredStages,
  notesTask,
  planStep,
  stagesJob,
} from "../src/stages/s6-progression.js";

const s6: S6Config = {
  stages: [
    {
      key: "early",
      label: "Early",
      kind: "campaign",
      act: 1,
      levelRange: [1, 10],
      passivePoints: 1,
    },
    { key: "late", label: "Late", kind: "endgame", levelRange: [11, 20], passivePoints: 2 },
  ],
  ascendancyUnlocks: [],
  calcProfiles: ["default"],
  objective: { weights: { FakeMetric: 1 }, floors: {}, floorsFromMetrics: {} },
};
const text = (t: string): RichText => [{ type: "text", text: t }];
const tree = (key: string, nodes: string[]): ProgressionStageTree => ({
  key,
  state: BuildState.parse({
    classId: "FixClassA",
    level: 10,
    tree: { allocated: nodes.map((nodeId) => ({ nodeId })) },
    skills: [],
    items: [],
  }),
  allocationOrder: nodes,
  respecs: [],
  unspent: 0,
  calcs: { default: { status: "ok", calcId: "calc-1" } } as never,
});
const trees = [tree("early", ["a"]), tree("late", ["a", "b"])];
const noProgressionCtx = {
  run: { request: {} },
  result: () => undefined,
} as never as PipelineContext;
const config = { promptVersion: "t" } as StageConfig;

describe("s6 config", () => {
  const base = { calcProfiles: ["default"], objective: { weights: { M: 1 } } };
  const stage = (key: string, range: [number, number], points: number) => ({
    key,
    label: key,
    kind: "campaign" as const,
    levelRange: range,
    passivePoints: points,
  });
  const parse = (stages: unknown[]) => StageConfig.shape.s6.safeParse({ ...base, stages }).success;

  it("rejects duplicate keys, reversed or overlapping bands and shrinking points", () => {
    expect(parse([stage("a", [1, 5], 1), stage("b", [6, 9], 2)])).toBe(true);
    expect(parse([stage("a", [1, 5], 1), stage("a", [6, 9], 2)])).toBe(false);
    expect(parse([stage("a", [5, 1], 1)])).toBe(false);
    expect(parse([stage("a", [1, 5], 1), stage("b", [5, 9], 2)])).toBe(false);
    expect(parse([stage("a", [1, 5], 3), stage("b", [6, 9], 2)])).toBe(false);
  });
});

describe("s6 ascendancy unlocks", () => {
  const base = { calcProfiles: ["default"], objective: { weights: { M: 1 } } };
  const parse = (ascendancyUnlocks: unknown[]) =>
    StageConfig.shape.s6.safeParse({ ...base, ascendancyUnlocks }).success;

  it("needs points that rise along the list and a stage only once", () => {
    expect(parse([])).toBe(true);
    expect(
      parse([
        { stage: "act-2", points: 2 },
        { stage: "act-3", points: 4 },
      ]),
    ).toBe(true);
    expect(
      parse([
        { stage: "act-2", points: 4 },
        { stage: "act-3", points: 2 },
      ]),
    ).toBe(false);
    expect(
      parse([
        { stage: "act-2", points: 2 },
        { stage: "act-2", points: 4 },
      ]),
    ).toBe(false);
  });

  it("gives each stage the points of the last unlock up to it", () => {
    const unlocks = [{ stage: "early", points: 2 }];
    expect([
      ...(ascendancyPointsByStage({ ...s6, ascendancyUnlocks: unlocks }) as Map<string, number>),
    ]).toEqual([
      ["early", 2],
      ["late", 2],
    ]);
    expect(ascendancyPointsByStage(s6)).toEqual(new Map());
  });

  it("names an unlock for a stage that is not in the table, or out of order", () => {
    expect(
      ascendancyPointsByStage({ ...s6, ascendancyUnlocks: [{ stage: "act-9", points: 2 }] }),
    ).toMatch(/act-9/);
    expect(
      ascendancyPointsByStage({
        ...s6,
        ascendancyUnlocks: [
          { stage: "late", points: 2 },
          { stage: "early", points: 4 },
        ],
      }),
    ).toMatch(/rise/);
  });

  it("blocks the job on an invalid schedule and hands the points to the progression port", async () => {
    const optimizeProgression = vi.fn<(input: unknown) => Promise<never>>(() =>
      Promise.resolve([] as never),
    );
    const ctx = { ...(noProgressionCtx as object), progression: { optimizeProgression } } as never;
    const bad = stagesJob(
      ctx,
      { ...s6, ascendancyUnlocks: [{ stage: "nope", points: 2 }] },
      {} as never,
      {} as never,
      {} as never,
    );
    expect(bad).toMatchObject({ kind: "blocked", error: { code: "ascendancy_unlocks_invalid" } });
    const step = stagesJob(
      ctx,
      { ...s6, ascendancyUnlocks: [{ stage: "early", points: 2 }] },
      {} as never,
      {} as never,
      {} as never,
    );
    if (step.kind !== "job") throw new Error(`expected a job, got ${step.kind}`);
    await step.run({ run: { request: {} } } as never);
    const call = optimizeProgression.mock.calls[0]?.[0] as {
      stages: { key: string; ascendancyPoints?: number }[];
    };
    expect(call.stages.map((s) => [s.key, s.ascendancyPoints])).toEqual([
      ["early", 2],
      ["late", 2],
    ]);
  });
});

describe("S6 stages", () => {
  it("hands each stage its own bar from S6.gems and leaves the others to the target", async () => {
    const optimizeProgression = vi.fn<(input: unknown) => Promise<never>>(() =>
      Promise.resolve([] as never),
    );
    const bar = [{ key: "lv" }] as never[];
    const step = stagesJob(
      { ...(noProgressionCtx as object), progression: { optimizeProgression } } as never,
      s6,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      new Map([["early", bar]]),
    );
    if (step.kind !== "job") throw new Error(`expected a job, got ${step.kind}`);
    await step.run({ run: { request: {} } } as never);
    const call = optimizeProgression.mock.calls[0]?.[0] as {
      stages: { key: string; skills?: unknown }[];
    };
    expect(call.stages.map((s) => [s.key, s.skills])).toEqual([
      ["early", bar],
      ["late", undefined],
    ]);
  });

  it("blocks visibly without the PoB progression service", () => {
    const step = stagesJob(noProgressionCtx, s6, {} as never, {} as never, {} as never);
    expect(step).toMatchObject({ kind: "blocked", error: { code: "progression_unavailable" } });
  });

  it("gives each stage the respec threshold of its kind (campaign or endgame)", async () => {
    const optimizeProgression = vi.fn<(input: unknown) => Promise<never>>(() =>
      Promise.resolve([] as never),
    );
    const run = async (config: S6Config) => {
      optimizeProgression.mockClear();
      const step = stagesJob(
        { ...(noProgressionCtx as object), progression: { optimizeProgression } } as never,
        config,
        {} as never,
        {} as never,
        {} as never,
      );
      if (step.kind !== "job") throw new Error(`expected a job, got ${step.kind}`);
      await step.run({ run: { request: {} } } as never);
      const call = optimizeProgression.mock.calls[0]?.[0] as {
        stages: { key: string; respecMinGainRatio?: number }[];
      };
      return call.stages.map((s) => [s.key, s.respecMinGainRatio]);
    };
    const respec = { maxRespecs: 1, maxRefund: 8, metric: "FakeMetric" };
    expect(
      await run({ ...s6, respec: { ...respec, minGainRatio: { campaign: 3, endgame: 1 } } }),
    ).toEqual([
      ["early", 3],
      ["late", 1],
    ]);
    // A kind without a threshold never respecs; without the rule no stage does.
    expect(await run({ ...s6, respec: { ...respec, minGainRatio: { endgame: 1 } } })).toEqual([
      ["early", undefined],
      ["late", 1],
    ]);
    expect(await run(s6)).toEqual([
      ["early", undefined],
      ["late", undefined],
    ]);
  });

  it("asks for every stage key exactly once", async () => {
    const spec = notesTask(
      { run: { request: {} }, result: () => undefined, catalog: {} } as never,
      config,
      s6,
      trees,
    );
    const note = (key: string) => ({ key, tasks: [text("Do it")], dangers: [], rationale: [] });
    const bad = await spec.check?.(
      { stages: [note("early"), note("early"), note("zzz")] },
      {} as never,
    );
    expect(bad?.map((f) => f.code).sort()).toEqual([
      "missing_stage",
      "unknown_or_duplicate_stage",
      "unknown_or_duplicate_stage",
    ]);
    const ok = await spec.check?.({ stages: [note("early"), note("late")] }, {} as never);
    expect(ok).toEqual([]);
  });

  it("fails the plan step when a stage is missing from the stored results", async () => {
    const notes = { stages: [{ key: "early", tasks: [text("x")], dangers: [], rationale: [] }] };
    const step = planStep(s6, trees, notes);
    if (step.kind !== "server") throw new Error("expected a server step");
    expect(() => step.run({} as never)).toThrow(/missing/);
  });

  it("assembles the plan from the measured stages and the texts", async () => {
    const notes = {
      stages: ["early", "late"].map((key) => ({
        key,
        tasks: [text("Do it")],
        dangers: [],
        rationale: [],
      })),
    };
    const step = planStep(s6, trees, notes);
    if (step.kind !== "server") throw new Error("expected a server step");
    const plan = (await step.run({} as never)) as { stages: { key: string; order: number }[] };
    expect(plan.stages.map((s) => [s.key, s.order])).toEqual([
      ["early", 0],
      ["late", 1],
    ]);
  });

  it("carries a respec check that could not be calculated into the plan", async () => {
    const skipped = [
      tree("early", ["a"]),
      { ...tree("late", ["a", "b"]), respecSkipped: "evaluation_budget" as const },
    ];
    // The stored job result is read back through the schema, so the field must survive it.
    const stored = StoredStages.parse(JSON.parse(JSON.stringify(skipped)));
    expect(stored.map((t) => t.respecSkipped)).toEqual([undefined, "evaluation_budget"]);
    const notes = {
      stages: ["early", "late"].map((key) => ({
        key,
        tasks: [text("Do it")],
        dangers: [],
        rationale: [],
      })),
    };
    const step = planStep(s6, stored as ProgressionStageTree[], notes);
    if (step.kind !== "server") throw new Error("expected a server step");
    const plan = (await step.run({} as never)) as {
      stages: { key: string; respecSkipped?: string }[];
    };
    expect(plan.stages.map((s) => [s.key, s.respecSkipped])).toEqual([
      ["early", undefined],
      ["late", "evaluation_budget"],
    ]);
  });

  it("carries a respec the rule turned down into the plan and the notes context", async () => {
    const respecDeclined = {
      reasons: ["gain_below_threshold"],
      metric: "FakeMetric",
      refunds: ["a"],
      alternative: { calcs: { default: { status: "ok", calcId: "calc-alt" } } },
      gain: { status: "uncalibrated", reason: "fixture" },
    };
    const declined = [tree("early", ["a"]), { ...tree("late", ["a", "b"]), respecDeclined }];
    const stored = StoredStages.parse(JSON.parse(JSON.stringify(declined)));
    expect(stored.map((t) => t.respecDeclined?.reasons)).toEqual([
      undefined,
      ["gain_below_threshold"],
    ]);
    const notes = {
      stages: ["early", "late"].map((key) => ({
        key,
        tasks: [text("Do it")],
        dangers: [],
        rationale: [],
      })),
    };
    const step = planStep(s6, stored as ProgressionStageTree[], notes);
    if (step.kind !== "server") throw new Error("expected a server step");
    const plan = (await step.run({} as never)) as {
      stages: { key: string; respecDeclined?: unknown }[];
    };
    expect(plan.stages.map((s) => [s.key, s.respecDeclined])).toEqual([
      ["early", undefined],
      ["late", respecDeclined],
    ]);
    // Claude writes the stage notes knowing why the stage stays nested.
    const spec = notesTask(
      { run: { request: {} }, result: () => undefined, catalog: {} } as never,
      config,
      s6,
      stored as ProgressionStageTree[],
    );
    const context = spec.context as { stages: { key: string; respecDeclined?: unknown }[] };
    expect(context.stages.map((s) => [s.key, s.respecDeclined])).toEqual([
      ["early", undefined],
      ["late", respecDeclined],
    ]);
  });

  it("tells Claude which nodes a respecced stage refunds", () => {
    const stages = [tree("early", ["a"]), { ...tree("late", ["b"]), respecs: ["a"] }];
    const spec = notesTask(
      { run: { request: {} }, result: () => undefined, catalog: {} } as never,
      config,
      s6,
      stages as ProgressionStageTree[],
    );
    const context = spec.context as { stages: { key: string; respecs?: string[] }[] };
    expect(context.stages.map((s) => [s.key, s.respecs])).toEqual([
      ["early", []],
      ["late", ["a"]],
    ]);
  });
  it("tells Claude which ascendancy nodes each stage adds (its trial)", () => {
    const withAscendancy = (key: string, nodes: string[], ascendancy: string[]) => {
      const t = tree(key, nodes);
      return {
        ...t,
        state: BuildState.parse({ ...t.state, tree: { ...t.state.tree, ascendancy } }),
      };
    };
    const stages = [
      withAscendancy("early", ["a"], []),
      withAscendancy("late", ["a", "b"], ["AscStart", "Asc1"]),
    ];
    const spec = notesTask(
      { run: { request: {} }, result: () => undefined, catalog: {} } as never,
      config,
      s6,
      stages as ProgressionStageTree[],
    );
    const context = spec.context as { stages: { key: string; newAscendancyNodes?: string[] }[] };
    expect(context.stages.map((s) => [s.key, s.newAscendancyNodes])).toEqual([
      ["early", []],
      ["late", ["AscStart", "Asc1"]],
    ]);
  });
});
