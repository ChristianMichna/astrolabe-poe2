import { describe, expect, it } from "vitest";
import type {
  CraftingPlan,
  GearPlan,
  ProgressionPlan,
  TargetBuild,
} from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { StageConfig } from "../src/config.js";
import { RespecDeclined, StageGuide } from "@astrolabe/contracts/build";
import { GuideBlock } from "@astrolabe/contracts/guide";
import { depthCheck } from "../src/stages/s9-guide.js";
import { GuideStyle } from "../src/quality/style.js";
import {
  craftDetailKey,
  detailItems,
  detailTask,
  slotDetailKey,
  stageDetailKey,
  tierDetailKey,
  withDetails,
  alternativesUnmentioned,
} from "../src/stages/s9-detail.js";

const text = (t: string) => [{ type: "text" as const, text: t }];
const skill = (key: string, gem: string, supports: string[] = []) => ({
  key,
  gem: { gemId: gem, level: 1 },
  supports: supports.map((s) => ({ gemId: s, level: 1 })),
});
const stage = (key: string, skills: ReturnType<typeof skill>[]) =>
  ({
    key,
    label: key,
    kind: "campaign",
    levelRange: [1, 5],
    state: { skills, tree: { allocated: [], ascendancy: [] } },
    calcs: {},
    tasks: [text(`${key} task`)],
    dangers: [text(`${key} danger`)],
    rationale: [],
    allocationOrder: [],
    respecs: [],
  }) as never;

const plans = {
  progression: {
    stages: [stage("s-one", [skill("a", "GemA")]), stage("s-two", [skill("a", "GemA", ["SupB"])])],
  } as ProgressionPlan,
  gear: {
    tiers: [
      {
        budgetTier: "starter",
        slots: [{ slot: "Helmet", priority: "core" }],
        upgradeOrder: [],
        calcs: {},
      },
    ],
  } as unknown as GearPlan,
  crafting: [{ key: "S8.craft-starter-helmet", slot: "Helmet" }] as unknown as CraftingPlan[],
};
const config = {
  promptVersion: "t",
  s9: { depth: { minTreeNotesPerStage: 1, minStatPrioritiesPerSlot: 1 } },
} as unknown as StageConfig;
const ctx = (results: Record<string, unknown> = {}) =>
  ({
    run: { request: {}, interventions: [] },
    catalog: {},
    result: (k: string) => results[k],
  }) as never as PipelineContext;
const target = { calcs: {} } as never as TargetBuild;

describe("S9 detail pass", () => {
  it("plans one task per stage, tier, slot and crafting plan with valid task types", () => {
    const items = detailItems(plans);
    expect(items.map((i) => i.key)).toEqual([
      stageDetailKey("s-one"),
      stageDetailKey("s-two"),
      tierDetailKey("starter"),
      slotDetailKey("starter", "Helmet"),
      craftDetailKey("S8.craft-starter-helmet"),
    ]);
    for (const i of items) expect(i.key).toMatch(/^S9\.[a-z][a-z0-9-]*$/);
  });

  it("only lets a stage guide describe gems the stage really has", async () => {
    const item = detailItems(plans).find((i) => i.key === stageDetailKey("s-two"));
    if (item === undefined) throw new Error("stage item missing");
    const spec = detailTask(ctx(), config, item, { plans, target }) as never as {
      check: (p: unknown) => Promise<{ code: string }[]>;
    };
    const guide = (gemChanges: unknown[]) => ({
      intro: text("x"),
      treeNotes: [{ reason: text("y") }],
      gemChanges,
    });
    const gem = (id: string) => ({ kind: "gem", id });
    expect(
      await spec.check(guide([{ action: "add", gem: gem("SupB"), reason: text("r") }])),
    ).toEqual([]);
    expect(
      (await spec.check(guide([{ action: "add", gem: gem("Invented"), reason: text("r") }]))).map(
        (f) => f.code,
      ),
    ).toEqual(["gem_not_in_stage"]);
    expect(
      (await spec.check(guide([{ action: "swap", gem: gem("SupB"), reason: text("r") }]))).map(
        (f) => f.code,
      ),
    ).toEqual(["swap_without_source"]);
    expect(
      (await spec.check({ intro: text("x"), treeNotes: [], gemChanges: [] })).map((f) => f.code),
    ).toEqual(["too_few_tree_notes"]);
  });

  it("shows the stage guide why the stage stays nested, and nothing for a stage without it", () => {
    // A complete declined respec; a stage carries either it or a skipped check, never both.
    const respecDeclined = RespecDeclined.parse({
      reasons: ["gain_below_threshold"],
      metric: "FakeMetric",
      refunds: ["fixture_node"],
      alternative: { calcs: { default: { status: "ok", calcId: "calc-alt" } } },
      gain: { status: "uncalibrated", reason: "fixture" },
    });
    const [first, second] = plans.progression.stages;
    const withRespec = {
      ...plans,
      progression: {
        stages: [
          { ...first, respecSkipped: "evaluation_budget" },
          { ...second, respecDeclined },
          stage("s-three", [skill("a", "GemA")]),
        ],
      } as ProgressionPlan,
    };
    const contextOf = (key: string) => {
      const item = detailItems(withRespec).find((i) => i.key === stageDetailKey(key));
      if (item === undefined) throw new Error("stage item missing");
      const spec = detailTask(ctx(), config, item, { plans: withRespec, target }) as never as {
        context: { stage: Record<string, unknown> };
      };
      return spec.context.stage;
    };
    expect(contextOf("s-one")).toMatchObject({ respecSkipped: "evaluation_budget" });
    expect(contextOf("s-one")).not.toHaveProperty("respecDeclined");
    expect(contextOf("s-two")).toMatchObject({ respecDeclined });
    expect(contextOf("s-two")).not.toHaveProperty("respecSkipped");
    expect(contextOf("s-three")).not.toHaveProperty("respecDeclined");
  });

  it("tells the stage writer which ascendancy nodes the stage adds to the one before", () => {
    const withTree = (key: string, ascendancy: string[]) => {
      const s = stage(key, [skill("a", "GemA")]) as unknown as { state: { tree: object } };
      return { ...s, state: { ...s.state, tree: { allocated: [], ascendancy } } };
    };
    const staged = {
      ...plans,
      progression: {
        stages: [
          withTree("s-one", []),
          withTree("s-two", ["AscA", "AscB"]),
          withTree("s-three", ["AscA", "AscB", "AscC"]),
        ],
      } as never as ProgressionPlan,
    };
    const contextOf = (key: string) => {
      const item = detailItems(staged).find((i) => i.key === stageDetailKey(key));
      if (item === undefined) throw new Error("stage item missing");
      const spec = detailTask(ctx(), config, item, { plans: staged, target }) as never as {
        context: { stage: { newAscendancyNodes: string[] } };
      };
      return spec.context.stage.newAscendancyNodes;
    };
    expect(contextOf("s-one")).toEqual([]);
    expect(contextOf("s-two")).toEqual(["AscA", "AscB"]);
    expect(contextOf("s-three")).toEqual(["AscC"]);
    expect(contextOf("s-three")).not.toHaveProperty("respecSkipped");
  });

  it("gives stage and tier writers their own pressure entry, and no field without the setting", () => {
    const report = {
      status: "measured",
      calcProfile: "mapping",
      entries: [
        { key: "s-one", scope: "stage", withGear: false, points: [] },
        { key: "starter", scope: "stage", withGear: false, points: [] },
        { key: "starter", scope: "gearTier", withGear: true, points: [] },
      ],
    };
    const withPressure = {
      ...config,
      s9: { ...config.s9, pressure: {} },
    } as unknown as StageConfig;
    const contextOf = (key: string, cfg: StageConfig) => {
      const item = detailItems(plans).find((i) => i.key === key);
      if (item === undefined) throw new Error(`item ${key} missing`);
      const spec = detailTask(ctx({ "S9.pressure": report }), cfg, item, {
        plans,
        target,
      }) as never as { context: Record<string, unknown> };
      return spec.context;
    };
    expect(contextOf(stageDetailKey("s-one"), withPressure).pressure).toMatchObject({
      entries: [{ key: "s-one", scope: "stage" }],
    });
    expect(contextOf(tierDetailKey("starter"), withPressure).pressure).toMatchObject({
      entries: [{ key: "starter", scope: "gearTier" }],
    });
    expect(
      (contextOf(tierDetailKey("starter"), withPressure).pressure as { entries: unknown[] })
        .entries,
    ).toHaveLength(1);
    expect(contextOf(stageDetailKey("s-one"), config)).not.toHaveProperty("pressure");
    expect(contextOf(tierDetailKey("starter"), config)).not.toHaveProperty("pressure");
  });

  it("gives stage writers the support measurement, and no field without the setting", () => {
    const report = { status: "measured", metrics: ["Dps"], supports: [] };
    const withCheck = {
      ...config,
      s5: { supportCheck: { metrics: ["Dps"], minRelativeChange: 0, roles: ["main"] } },
    } as unknown as StageConfig;
    const contextOf = (cfg: StageConfig) => {
      const item = detailItems(plans).find((i) => i.key === stageDetailKey("s-one"));
      if (item === undefined) throw new Error("stage item missing");
      return (
        detailTask(ctx({ "S9.supports": report }), cfg, item, { plans, target }) as never as {
          context: Record<string, unknown>;
        }
      ).context;
    };
    expect(contextOf(withCheck).supports).toEqual(report);
    expect(contextOf(config)).not.toHaveProperty("supports");
  });

  it("merges stored detail prose into the plans, and leaves them alone when the pass is off", () => {
    const results = {
      [stageDetailKey("s-one")]: { intro: text("one") },
      [stageDetailKey("s-two")]: { intro: text("two") },
      [tierDetailKey("starter")]: { description: text("tier") },
      [slotDetailKey("starter", "Helmet")]: { why: text("w"), whereToGet: text("g") },
      [craftDetailKey("S8.craft-starter-helmet")]: { overview: text("o") },
    };
    const merged = withDetails(ctx(results), true, plans);
    expect(merged.progression.stages[1]?.guide?.intro).toEqual(text("two"));
    expect(merged.gear.tiers[0]?.description).toEqual(text("tier"));
    expect(merged.gear.tiers[0]?.slots[0]?.guide?.why).toEqual(text("w"));
    expect(merged.crafting[0]?.guide?.overview).toEqual(text("o"));
    expect(withDetails(ctx(), false, plans)).toBe(plans);
    expect(merged.progression.stages[1]?.tasks).toEqual([text("s-two task")]);
    expect(merged.progression.stages[1]?.dangers).toEqual([text("s-two danger")]);
    expect(() => withDetails(ctx({ [stageDetailKey("s-one")]: 5 }), true, plans)).toThrow(
      /unreadable/,
    );
  });

  it("lets a stage detail replace the stage's tasks and dangers", () => {
    const results = {
      [stageDetailKey("s-one")]: { intro: text("one"), tasks: [text("fixed task")] },
      [stageDetailKey("s-two")]: { intro: text("two"), dangers: [text("fixed danger")] },
      [tierDetailKey("starter")]: { description: text("tier") },
      [slotDetailKey("starter", "Helmet")]: { why: text("w"), whereToGet: text("g") },
      [craftDetailKey("S8.craft-starter-helmet")]: { overview: text("o") },
    };
    const merged = withDetails(ctx(results), true, plans);
    expect(merged.progression.stages[0]?.tasks).toEqual([text("fixed task")]);
    expect(merged.progression.stages[0]?.dangers).toEqual([text("s-one danger")]);
    expect(merged.progression.stages[0]?.guide).not.toHaveProperty("tasks");
    expect(merged.progression.stages[1]?.tasks).toEqual([text("s-two task")]);
    expect(merged.progression.stages[1]?.dangers).toEqual([text("fixed danger")]);
    expect(StageGuide.safeParse({ intro: text("x"), tasks: [] }).success).toBe(false);
  });

  it("lets a stage detail replace the stage's rationale", () => {
    const fixed = [{ subject: { kind: "passiveNode", id: "n1" }, reason: text("fixed reason") }];
    const results = {
      [stageDetailKey("s-one")]: { intro: text("one"), rationale: fixed },
      [stageDetailKey("s-two")]: { intro: text("two") },
      [tierDetailKey("starter")]: { description: text("tier") },
      [slotDetailKey("starter", "Helmet")]: { why: text("w"), whereToGet: text("g") },
      [craftDetailKey("S8.craft-starter-helmet")]: { overview: text("o") },
    };
    const merged = withDetails(ctx(results), true, plans);
    expect(merged.progression.stages[0]?.rationale).toEqual(fixed);
    expect(merged.progression.stages[0]?.guide).not.toHaveProperty("rationale");
    expect(merged.progression.stages[1]?.rationale).toEqual([]);
  });

  it("holds sections to the configured depth", () => {
    const depth = { rotationSteps: 2, tips: 1, commonMistakes: 0 } as never;
    const check = depthCheck("playstyle", depth);
    expect(check({ rotationSteps: [1], tips: [] }).map((f) => f.path)).toEqual([
      "/rotationSteps",
      "/tips",
    ]);
    expect(check({ rotationSteps: [1, 2], tips: [1] })).toEqual([]);
  });

  it("keeps digits out of block titles and tells a missing detail from a broken one", () => {
    expect(GuideBlock.safeParse({ title: "Phase 2", detail: text("x") }).success).toBe(false);
    expect(GuideBlock.safeParse({ title: "Warm up", detail: text("x") }).success).toBe(true);
    expect(() => withDetails(ctx(), true, plans)).toThrow(/not been written yet/);
  });

  it("holds a detail task's prose to the style rules of the config", async () => {
    const item = detailItems(plans).find((i) => i.key === tierDetailKey("starter"));
    if (item === undefined) throw new Error("tier item missing");
    const styled = {
      ...config,
      s9: {
        ...config.s9,
        style: GuideStyle.parse({
          version: "t",
          tasks: ["S9.*"],
          rules: [
            { id: "semicolon", description: "No semicolons.", appliesTo: ["S9.*"], pattern: ";" },
          ],
          redundancy: {
            appliesTo: ["S9.*"],
            stopWords: ["the"],
            minWordLength: 3,
            duplicate: { description: "Once.", minContentWords: 4, minShared: 3, overlap: 0.6 },
            reasons: {
              description: "Fewer reasons.",
              appliesTo: ["S9.*"],
              pattern: "because",
              maxShare: 0.25,
              minSentences: 4,
            },
            sameOpener: { description: "Vary.", words: 2 },
          },
        }),
      },
    } as unknown as StageConfig;
    const spec = detailTask(ctx(), styled, item, { plans, target }) as never as {
      check: (p: unknown) => Promise<{ code: string; path?: string }[]>;
    };
    expect(await spec.check({ description: text("Buy the lantern first.") })).toEqual([]);
    const out = await spec.check({ description: text("Buy the lantern; then the rope.") });
    expect(out.map((f) => [f.code, f.path])).toEqual([["style-semicolon", "/description"]]);
  });

  it("writes a detail part against the content plan when one exists", async () => {
    const item = detailItems(plans).find((i) => i.key === tierDetailKey("starter"));
    if (item === undefined) throw new Error("tier item missing");
    const results = {
      "S9.outline-gear": {
        facts: [
          {
            id: "t1",
            home: tierDetailKey("starter"),
            claim: [
              { type: "text", text: "Buy " },
              { type: "entity", ref: { kind: "baseItem", id: "Lantern" } },
              { type: "text", text: " first." },
            ],
          },
        ],
      },
    };
    const spec = detailTask(ctx(results), config, item, { plans, target }) as never as {
      instructions: string;
      context: { outline?: { yours: unknown[] } };
      check: (p: unknown) => Promise<{ code: string }[]>;
    };
    expect(spec.instructions).toContain("outline.yours");
    expect(spec.context.outline?.yours).toHaveLength(1);
    expect((await spec.check({ description: text("Buy rope first.") })).map((f) => f.code)).toEqual(
      ["outline_uncovered"],
    );
    const plain = detailTask(ctx(), config, item, { plans, target }) as never as {
      instructions: string;
    };
    expect(plain.instructions).not.toContain("outline.yours");
  });
});

describe("alternatives notes", () => {
  const note = (kind: string, id: string) => [
    { type: "text" as const, text: "Take " },
    { type: "entity" as const, ref: { kind, id } },
    { type: "text" as const, text: " while it is cheaper." },
  ];
  const unique = { kind: "unique", uniqueId: "FixUnique" } as never;
  const rare = {
    kind: "crafted",
    baseItemId: "FixBase",
    rarity: "r",
    mods: [],
    socketables: [],
  } as never;

  it("needs a note naming each alternative of the plan", () => {
    const codes = (notes: unknown[]) =>
      alternativesUnmentioned([unique, rare], { alternativesNotes: notes as never }).map(
        (f) => f.code,
      );
    expect(codes([note("uniqueItem", "FixUnique"), note("baseItem", "FixBase")])).toEqual([]);
    expect(codes([note("uniqueItem", "FixUnique")])).toEqual(["alternative_unmentioned"]);
    expect(codes([note("baseItem", "FixUnique"), note("baseItem", "FixBase")])).toEqual([
      "alternative_unmentioned",
    ]);
  });

  it("asks nothing of a slot whose plan names no alternatives", () => {
    expect(alternativesUnmentioned([], { alternativesNotes: [] })).toEqual([]);
  });
});
