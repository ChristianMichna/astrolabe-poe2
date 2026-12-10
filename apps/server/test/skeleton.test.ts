import { describe, expect, it, vi } from "vitest";
import type { TreeOptimizeInput } from "@astrolabe/optimizer";
import {
  ArchetypeCandidate,
  BuildRequest,
  BuildState,
  SkillSetup,
  PriorityConfig,
  ProgressionStage,
  SkillProfile,
} from "@astrolabe/contracts/build";
import { CatalogShard } from "@astrolabe/contracts/catalog";
import { CalcId } from "@astrolabe/contracts/common";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { RunStore } from "../src/store/run-store.js";
import { PobSkeleton, connectedPart, type SkeletonSettings } from "../src/calc/skeleton.js";
import { createMemoryLogger } from "../src/logger.js";
import type { FinishableStage } from "@astrolabe/agents";
import { RELEASE, REQUEST, SHARDS, candidate } from "./fixtures.js";

const node = (id: string, connections: string[], extra: object = {}) => ({
  id,
  name: id,
  kind: "small",
  stats: [],
  position: { groupId: "g", orbit: 0, orbitIndex: 0 },
  connections,
  ...extra,
});
const catalog = new MemoryCatalog(RELEASE, [
  ...SHARDS,
  CatalogShard.parse({
    schemaVersion: 1,
    dataReleaseId: RELEASE,
    kind: "passiveNode",
    entities: [
      node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
      node("FixN1", ["FixStartA", "FixN2"]),
      node("FixN2", ["FixN1"]),
    ],
  }),
]);

const profile = SkillProfile.parse({
  mainSkillId: "FixGemMain",
  tags: [],
  scalingStats: [],
  supportCandidates: ["FixGemSupport", "FixGemOther"],
  relevantUniques: [],
  relevantNodes: ["FixN2", "NotInTree"],
  ascendancyCandidates: [],
});
const cand = ArchetypeCandidate.parse(candidate("a", "FixClassA", "FixAscA1"));

function setup(
  optimizeResult: object,
  stagesResult?: object,
  usedCatalog = catalog,
  targetExtra: {
    unsupportedMods?: "avoid" | "accept";
    unsupportedMaxRounds?: number;
    warmRefineRounds?: number;
  } = {},
  extra: {
    refineRounds?: number;
    rebaseMinNodes?: number;
    minion?: { skillKinds: string[]; statMap: Record<string, string> };
    placeholderWeapon?: { slot: string; rarity: string };
    calc?: { calculate: unknown; getResult: unknown };
    respec?: { maxRespecs: number; maxRefund: number; metric: string };
    progressionProfiles?: string[];
    settings?: Partial<SkeletonSettings>;
    priorities?: PriorityConfig;
  } = {},
) {
  const optimize = vi.fn<(input: TreeOptimizeInput) => Promise<never>>(() =>
    Promise.resolve(optimizeResult as never),
  );
  const optimizeStages = vi.fn(() => Promise.resolve(stagesResult as never));
  const withBuild = vi.fn((_state: unknown, fn: (h: string) => Promise<unknown>) => fn("handle-1"));
  const getResult = vi.fn(() => Promise.resolve({ unsupportedMods: [] as string[] } as never));
  const calculate = vi.fn(() =>
    Promise.resolve({ "as-saved": { status: "ok" as const, calcId: CalcId.parse("calc-1") } }),
  );
  const logger = createMemoryLogger();
  const skeleton = new PobSkeleton({
    pob: { withBuild } as never,
    pool: { request: () => Promise.reject(new Error("not used")) } as never,
    calc: { engine: "pob", calculate, getResult, ...extra.calc } as never,
    catalog: usedCatalog,
    optimizerConfig: {
      ...(extra.refineRounds === undefined ? {} : { maxRefineRounds: extra.refineRounds }),
      ...(extra.rebaseMinNodes === undefined ? {} : { rebaseMinNodes: extra.rebaseMinNodes }),
    } as never,
    settings: {
      level: 10,
      passivePoints: 2,
      maxGemLevel: 1,
      attributes: [],
      supportCount: 1,
      calcProfiles: ["as-saved"],
      objective: { weights: { FullDPS: 1 }, floors: {} },
      ...(extra.placeholderWeapon === undefined
        ? {}
        : { placeholderWeapon: extra.placeholderWeapon }),
      ...extra.settings,
    },
    target: {
      calcProfiles: ["as-saved"],
      objective: { weights: { FullDPS: 1 }, floors: {} },
      ...targetExtra,
    },
    progression: {
      calcProfiles: extra.progressionProfiles ?? ["as-saved"],
      objective: { weights: { FullDPS: 1 }, floors: {} },
      ...(extra.respec === undefined ? {} : { respec: extra.respec }),
    },
    ...(extra.minion === undefined ? {} : { minion: extra.minion }),
    ...(extra.priorities === undefined ? {} : { priorities: extra.priorities }),
    logger,
    optimize,
    optimizeStages: optimizeStages as never,
  });
  return { skeleton, optimize, optimizeStages, withBuild, calculate, getResult, logger };
}

/** A calc result with one line PoB does not calculate, named by the passives that carry it. */
const sourced = (line: string, ...nodeIds: string[]) =>
  ({
    unsupportedMods: [line],
    unsupportedModSources: [
      { line, sources: nodeIds.map((nodeId) => ({ kind: "passive", nodeId })) },
    ],
  }) as never;

describe("PobSkeleton", () => {
  it("builds the empty skeleton, optimises within the budget and measures the result", async () => {
    const { skeleton, optimize, withBuild, calculate } = setup({
      allocated: ["FixN1", "FixN2"],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    });
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });

    const start = withBuild.mock.calls[0]?.[0] as {
      skills: { supports: unknown[] }[];
      level: number;
    };
    expect(start.level).toBe(10);
    expect(start.skills[0]?.supports).toHaveLength(1);
    const call = optimize.mock.calls[0]?.[0];
    expect(call).toMatchObject({ budget: 2, objective: { weights: { FullDPS: 1 } } });
    expect(call?.priorityNodeIds).toEqual(["FixN2"]);
    expect(out.skeleton.tree.allocated.map((n) => n.nodeId)).toEqual(["FixN1", "FixN2"]);
    expect(out.calcs).toEqual({ "as-saved": { status: "ok", calcId: "calc-1" } });
    // one measurement to find nodes PoB does not calculate, then the final one
    expect(calculate).toHaveBeenCalledTimes(2);
  });

  it("hands the tree search's evaluator rebaseMinNodes and logs a failed build of the search's tree", async () => {
    const { skeleton, optimize, logger } = setup(
      {
        allocated: ["FixN1", "FixN2"],
        feasible: true,
        violations: [],
        failedEvaluationCount: 0,
        failedEvaluations: [],
        stoppedBy: "budget_spent",
      },
      {},
      undefined,
      {},
      { rebaseMinNodes: 1 },
    );
    optimize.mockImplementationOnce(async (input) => {
      // the pool of this setup answers nothing: the build of the hinted tree fails, then the batch
      await input.evaluator
        .evaluate([["FixN1", "FixN2"] as never], ["FullDPS"], { base: ["FixN1"] as never })
        .catch(() => undefined);
      return {
        allocated: ["FixN1", "FixN2"],
        feasible: true,
        violations: [],
        failedEvaluationCount: 0,
        failedEvaluations: [],
        stoppedBy: "budget_spent",
      } as never;
    });
    await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
    expect(logger.entries).toContainEqual({
      level: "warn",
      message: "tree search patches every state from the loaded build",
    });
  });

  describe("placeholder weapon", () => {
    const optimized = {
      allocated: ["FixN1"],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    };
    const base = (id: string, itemClass: string, level: number, tags: string[] = []) => ({
      id,
      name: id,
      itemClass,
      tags,
      requirements: { level },
      implicitModIds: [],
      properties: {},
    });
    const withWeapons = Object.assign(Object.create(catalog) as typeof catalog, {
      release: {
        itemSlots: { slots: [{ id: "Weapon 1", itemClasses: ["Bow", "Mace"] }] },
        rarities: { rarities: [{ id: "normal", name: "Normal" }] },
      },
      list: (kind: string) =>
        kind === "baseItem"
          ? [
              base("HighBow", "Bow", 30),
              base("LowBow", "Bow", 1),
              base("UniqueBow", "Bow", 0, ["unique"]),
              base("LowMace", "Mace", 1),
            ].map((entity) => ({ kind: "baseItem", id: entity.id, entity }))
          : catalog.list(kind as never),
    });
    // the engine measures damage only for a bow; the stats follow the items of the state
    const engine = (damage: Record<string, number>) => {
      const seen = new Map<string, number>();
      return {
        calculate: vi.fn((input: { state: { items: { item: { baseItemId: string } }[] } }) => {
          const id = input.state.items[0]?.item.baseItemId ?? "none";
          seen.set(`calc-${id}`, damage[id] ?? 0);
          return Promise.resolve({ "as-saved": { status: "ok", calcId: `calc-${id}` } });
        }),
        getResult: vi.fn((id: string) =>
          Promise.resolve({ unsupportedMods: [], stats: { FullDPS: seen.get(id) ?? 0 } }),
        ),
      };
    };
    const slotConfig = { slot: "Weapon 1", rarity: "normal" };

    it("chooses the weapon with the configured objective, not the player's sliders", async () => {
      const calc = engine({ LowBow: 50, LowMace: 10 });
      const priorities = PriorityConfig.parse({
        version: "fixture-1",
        sliders: [
          {
            id: "b",
            label: "B",
            description: "Raises FixEHP.",
            metrics: { FixEHP: 1 },
            default: 1,
          },
        ],
      });
      const { skeleton } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        { placeholderWeapon: slotConfig, calc, priorities },
      );
      // Damage is not weighted at all; the weapon is still the one PoB measures best for damage.
      const request = {
        ...REQUEST,
        preferences: { ...REQUEST.preferences, priorities: { b: 100 } },
      } as typeof REQUEST;
      const out = await skeleton.evaluate({ request, profile, candidate: cand });
      expect(out.skeleton.items[0]?.item).toMatchObject({ baseItemId: "LowBow" });
    });

    it("equips the lowest-requirement base of the class PoB measures best", async () => {
      const calc = engine({ LowBow: 50, LowMace: 10 });
      const { skeleton, withBuild } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        {
          placeholderWeapon: slotConfig,
          calc,
        },
      );
      const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      expect(out.skeleton.items).toEqual([
        {
          slot: "Weapon 1",
          item: {
            kind: "crafted",
            baseItemId: "LowBow",
            rarity: "normal",
            mods: [],
            socketables: [],
          },
        },
      ]);
      expect((withBuild.mock.calls[0]?.[0] as { items: unknown[] }).items).toHaveLength(1);
    });

    it("leaves out a weapon whose requirement PoB reports as unmet for the class", async () => {
      const calc = engine({ LowBow: 50, LowMace: 10 });
      const measured = calc.getResult.getMockImplementation();
      calc.getResult.mockImplementation(async (id: string) => {
        const result = await measured?.(id);
        const stats: Record<string, number> = { ...result?.stats, FixAttr: 5 };
        // the bow asks for more of the fixture attribute than the class has
        if (id === "calc-LowBow") stats.ReqFixAttr = 9;
        return { unsupportedMods: [], stats } as never;
      });
      const { skeleton } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        {
          placeholderWeapon: slotConfig,
          calc,
          settings: { attributes: [{ id: "fix_attr", have: "FixAttr", need: "ReqFixAttr" }] },
        },
      );
      const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      expect(out.skeleton.items[0]?.item).toMatchObject({ baseItemId: "LowMace" });
    });

    it("equips nothing when no weapon beats the build without one", async () => {
      const { skeleton } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        {
          placeholderWeapon: slotConfig,
          calc: engine({}),
        },
      );
      const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      expect(out.skeleton.items).toEqual([]);
    });

    it("measures the weapons once per skill and fails for a slot the release lacks", async () => {
      const calc = engine({ LowBow: 50 });
      const { skeleton } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        {
          placeholderWeapon: slotConfig,
          calc,
        },
      );
      await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      const first = calc.calculate.mock.calls.length;
      await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      // the second evaluation only measures its own skeleton, not the weapons again
      expect(calc.calculate.mock.calls.length - first).toBeLessThan(first);
      const { skeleton: odd } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        {
          placeholderWeapon: { slot: "Nowhere", rarity: "normal" },
        },
      );
      await expect(odd.evaluate({ request: REQUEST, profile, candidate: cand })).rejects.toThrow(
        /item slot Nowhere/,
      );
    });

    it("fails visibly for an unknown rarity or a missing objective stat", async () => {
      const { skeleton: rare } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        { placeholderWeapon: { slot: "Weapon 1", rarity: "mythic" } },
      );
      await expect(rare.evaluate({ request: REQUEST, profile, candidate: cand })).rejects.toThrow(
        /rarity mythic/,
      );
      const blind = {
        calculate: engine({ LowBow: 50 }).calculate,
        getResult: () => Promise.resolve({ unsupportedMods: [], stats: {} }),
      };
      const { skeleton } = setup(
        optimized,
        undefined,
        withWeapons,
        {},
        { placeholderWeapon: slotConfig, calc: blind },
      );
      await expect(
        skeleton.evaluate({ request: REQUEST, profile, candidate: cand }),
      ).rejects.toThrow(/reported no FullDPS/);
    });
  });

  describe("target build priorities", () => {
    const optimized = {
      allocated: ["FixN1"],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    };
    // Fixture sliders over fantasy metric names; the weights come from the positions only.
    const priorities = PriorityConfig.parse({
      version: "fixture-1",
      sliders: [
        {
          id: "a",
          label: "A",
          description: "Raises FullDPS.",
          metrics: { FullDPS: 1 },
          default: 100,
        },
        { id: "b", label: "B", description: "Raises FixEHP.", metrics: { FixEHP: 1 }, default: 0 },
      ],
    });
    const request = (p: Record<string, number>) =>
      ({ ...REQUEST, preferences: { ...REQUEST.preferences, priorities: p } }) as typeof REQUEST;
    const state = BuildState.parse({
      classId: "FixClassA",
      level: 20,
      tree: { allocated: [] },
      skills: [],
      items: [],
    });

    it("weighs the skeleton (S3) and target (S5) searches with the player's sliders", async () => {
      const { skeleton, optimize } = setup(optimized, undefined, catalog, {}, { priorities });
      await skeleton.evaluate({ request: request({ a: 25, b: 100 }), profile, candidate: cand });
      expect(optimize.mock.calls[0]?.[0].objective).toEqual({
        weights: { FullDPS: 0.25, FixEHP: 1 },
        floors: {},
      });
      await skeleton.optimizeTree({
        request: request({ b: 50 }),
        profile,
        candidate: cand,
        state,
        passivePoints: 3,
      });
      expect(optimize.mock.calls.at(-1)?.[0].objective.weights).toEqual({ FixEHP: 1 });
    });

    it("weighs the progression search (S6) with the player's sliders", async () => {
      const stagesResult = {
        stages: [
          {
            key: "late",
            budget: 1,
            allocated: ["FixN1"],
            allocationOrder: ["FixN1"],
            respecs: [],
            unspent: 0,
            metrics: {},
            calcId: "calc-1",
            violations: [],
            feasible: true,
            stoppedBy: "budget_spent",
          },
        ],
        evaluations: 1,
        failedEvaluations: [],
        failedEvaluationCount: 0,
        respecSkipped: [],
        respecDeclined: [],
      };
      const { skeleton, optimizeStages } = setup(
        optimized,
        stagesResult,
        catalog,
        {},
        { priorities },
      );
      await skeleton.optimizeProgression({
        request: request({ a: 100, b: 50 }),
        profile,
        candidate: cand,
        target: {
          candidateKey: "a",
          state: BuildState.parse({ ...state, tree: { allocated: [{ nodeId: "FixN1" }] } }),
          calcs: {},
          rationale: [],
        } as never,
        stages: [{ key: "late", budget: 1, level: 20 }],
      });
      const call = (
        optimizeStages.mock.calls as unknown as [{ objective: { weights: object } }][]
      )[0];
      expect(call?.[0].objective.weights).toEqual({ FullDPS: 1, FixEHP: 0.5 });
    });

    it("keeps the configured weights without positions", async () => {
      const { skeleton, optimize } = setup(optimized, undefined, catalog, {}, { priorities });
      await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      expect(optimize.mock.calls[0]?.[0].objective.weights).toEqual({ FullDPS: 1 });
    });

    it("fails visibly for positions the server has no sliders for", async () => {
      const { skeleton } = setup(optimized);
      await expect(
        skeleton.evaluate({ request: request({ a: 10 }), profile, candidate: cand }),
      ).rejects.toThrow(/no priority sliders/);
    });
  });

  describe("minion builds", () => {
    const optimized = {
      allocated: ["FixN1"],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    };
    const minion = { skillKinds: ["Minion"], statMap: { FullDPS: "MinionCombinedDPS" } };
    const withKind = (kind: string) =>
      Object.assign(Object.create(catalog) as typeof catalog, {
        get: (ref: { kind: string; id: string }) =>
          ref.kind === "gem" && ref.id === "FixGemMain"
            ? {
                ref,
                entity: {
                  id: "FixGemMain",
                  name: "Fixture FixGemMain",
                  kind,
                  tags: ["minion"],
                  levels: [{ level: 1, requirements: { attributes: {} }, stats: {} }],
                },
              }
            : catalog.get(ref as never),
      });

    it("optimises a minion skill for PoB's minion damage instead of the player's", async () => {
      const { skeleton, optimize } = setup(
        optimized,
        undefined,
        withKind("Minion"),
        {},
        { minion },
      );
      await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
      expect(optimize.mock.calls[0]?.[0].objective.weights).toEqual({ MinionCombinedDPS: 1 });
    });

    it("uses the minion stats in the target tree search (S5)", async () => {
      const { skeleton, optimize } = setup(
        optimized,
        undefined,
        withKind("Minion"),
        {},
        {
          minion: {
            skillKinds: ["Minion"],
            statMap: { FullDPS: "MinionCombinedDPS", CombinedDPS: "MinionCombinedDPS" },
          },
        },
      );
      const state = BuildState.parse({
        classId: "FixClassA",
        level: 20,
        tree: { allocated: [] },
        skills: [],
        items: [],
      });
      await skeleton.optimizeTree({
        request: REQUEST,
        profile,
        candidate: cand,
        state,
        passivePoints: 3,
      });
      expect(optimize.mock.calls[0]?.[0].objective.weights).toEqual({ MinionCombinedDPS: 1 });
    });

    it("uses the minion stats in the progression search (S6)", async () => {
      const wrapped = {
        stages: [
          {
            key: "late",
            budget: 2,
            allocated: ["FixN1", "FixN2"],
            allocationOrder: ["FixN1", "FixN2"],
            respecs: [],
            unspent: 0,
            metrics: {},
            calcId: "calc-1",
            violations: [],
            feasible: true,
            stoppedBy: "budget_spent",
          },
        ],
        evaluations: 1,
        failedEvaluations: [],
        failedEvaluationCount: 0,
        respecSkipped: [],
        respecDeclined: [],
      };
      const { skeleton, optimizeStages } = setup(
        optimized,
        wrapped,
        withKind("Minion"),
        {},
        {
          minion,
        },
      );
      const state = BuildState.parse({
        classId: "FixClassA",
        level: 20,
        tree: { allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }] },
        skills: [],
        items: [],
      });
      await skeleton.optimizeProgression({
        request: REQUEST,
        profile,
        candidate: cand,
        target: { candidateKey: "a", state, calcs: {}, rationale: [] } as never,
        stages: [{ key: "late", budget: 2, level: 20 }],
      });
      const call = (
        optimizeStages.mock.calls as unknown as [{ objective: { weights: object } }][]
      )[0];
      expect(call?.[0].objective.weights).toEqual({ MinionCombinedDPS: 1 });
    });

    it("measures the respec gain of a minion build on the minion stat (S6)", async () => {
      const wrapped = {
        stages: [
          {
            key: "late",
            budget: 2,
            allocated: ["FixN1", "FixN2"],
            allocationOrder: ["FixN1", "FixN2"],
            respecs: [],
            unspent: 0,
            metrics: {},
            calcId: "calc-1",
            violations: [],
            feasible: true,
            stoppedBy: "budget_spent",
          },
        ],
        evaluations: 1,
        failedEvaluations: [],
        failedEvaluationCount: 0,
        respecSkipped: [],
        respecDeclined: [],
      };
      const run = async (kind: string) => {
        const { skeleton, optimizeStages } = setup(
          optimized,
          wrapped,
          withKind(kind),
          {},
          {
            minion,
            respec: { maxRespecs: 1, maxRefund: 4, metric: "FullDPS" },
          },
        );
        const state = BuildState.parse({
          classId: "FixClassA",
          level: 20,
          tree: { allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }] },
          skills: [],
          items: [],
        });
        await skeleton.optimizeProgression({
          request: REQUEST,
          profile,
          candidate: cand,
          target: { candidateKey: "a", state, calcs: {}, rationale: [] } as never,
          stages: [{ key: "late", budget: 2, level: 20 }],
        });
        return (optimizeStages.mock.calls as unknown as [{ respec?: { metric: string } }][])[0]?.[0]
          .respec?.metric;
      };
      expect(await run("Minion")).toBe("MinionCombinedDPS");
      expect(await run("Spell")).toBe("FullDPS");
    });

    it("keeps the configured objective for other skills and without the setting", async () => {
      for (const [tags, extra] of [
        [["Spell"], { minion }],
        [["Minion"], {}],
      ] as const) {
        const { skeleton, optimize } = setup(optimized, undefined, withKind(tags[0]), {}, extra);
        await skeleton.evaluate({ request: REQUEST, profile, candidate: cand });
        expect(optimize.mock.calls[0]?.[0].objective.weights).toEqual({ FullDPS: 1 });
      }
    });
  });

  describe("optimizeProgression (S6)", () => {
    const target = {
      candidateKey: "a",
      state: BuildState.parse({
        classId: "FixClassA",
        level: 20,
        tree: { allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }] },
        skills: [],
        items: [],
      }),
      calcs: {},
      rationale: [],
    } as never;
    const stage = (key: string, allocated: string[], feasible = true) => ({
      key,
      budget: allocated.length,
      allocated,
      allocationOrder: allocated,
      respecs: [],
      unspent: 0,
      metrics: {},
      calcId: "calc-1",
      violations: feasible ? [] : [{ stat: "x" }],
      feasible,
      stoppedBy: "budget_spent",
    });
    const input = {
      request: REQUEST,
      profile,
      candidate: cand,
      target,
      stages: [
        { key: "early", budget: 1, level: 10 },
        { key: "late", budget: 2, level: 20 },
      ],
    };
    const wrap = (stages: object[]) => ({
      stages,
      evaluations: 3,
      failedEvaluations: [],
      failedEvaluationCount: 0,
      respecSkipped: [],
      respecDeclined: [],
    });

    it("returns nested stage builds with a measurement each", async () => {
      const { skeleton, calculate } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
      );
      const out = await skeleton.optimizeProgression(input);
      expect(out.map((s) => [s.key, s.state.tree.allocated.length])).toEqual([
        ["early", 1],
        ["late", 2],
      ]);
      expect(calculate).toHaveBeenCalledTimes(2);
      expect(out.map((s) => s.state.level)).toEqual([10, 20]);
    });

    it("measures a stage with its own skills when the request has them, the others with the target's", async () => {
      const { skeleton, calculate } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
      );
      const early = [
        SkillSetup.parse({
          key: "main",
          role: "main",
          gem: { gemId: "FixGemMain", level: 1 },
          supports: [],
        }),
      ];
      const out = await skeleton.optimizeProgression({
        ...input,
        stages: [
          { key: "early", budget: 1, level: 10, skills: early },
          { key: "late", budget: 2, level: 20 },
        ],
      });
      expect(out[0]?.state.skills.map((s) => s.gem.gemId)).toEqual(["FixGemMain"]);
      expect(out[1]?.state.skills).toEqual([]);
      const measured = (calculate.mock.calls as unknown as [{ state: BuildState }][]).map(
        (c) => c[0].state.skills.length,
      );
      expect(measured).toEqual([1, 0]);
    });

    /** A catalog whose ascendancy is a chain start - Asc1 - Asc2 - Asc3 (the target lists them out of order). */
    const ascendancyCatalog = () => {
      const ascShard = (shard: (typeof SHARDS)[number]): unknown =>
        shard.kind === "ascendancy"
          ? {
              ...shard,
              entities: shard.entities.map((e) =>
                e.id === "FixAscA1"
                  ? {
                      ...e,
                      startNodeId: "FixAscStart",
                      nodeIds: ["FixAscStart", "FixAsc1", "FixAsc2", "FixAsc3"],
                    }
                  : e,
              ),
            }
          : shard;
      return new MemoryCatalog(RELEASE, [
        ...(SHARDS.map(ascShard) as never as typeof SHARDS),
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"]),
            node("FixAscStart", ["FixAsc1"], { ascendancyId: "FixAscA1" }),
            node("FixAsc1", ["FixAscStart", "FixAsc2"], { ascendancyId: "FixAscA1" }),
            node("FixAsc2", ["FixAsc1", "FixAsc3"], { ascendancyId: "FixAscA1" }),
            node("FixAsc3", ["FixAsc2"], { ascendancyId: "FixAscA1" }),
          ],
        }),
      ]);
    };
    const withAscendancyNodes = (ascendancy: string[]) =>
      ({
        ...(target as object),
        state: BuildState.parse({
          ...(target as { state: object }).state,
          tree: { allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }], ascendancy },
        }),
      }) as never;

    it("gives the stages their ascendancy points in an order PoB can allocate, each extending the one before", async () => {
      const three = [
        stage("early", ["FixN1"]),
        stage("mid", ["FixN1", "FixN2"]),
        stage("late", ["FixN1", "FixN2"]),
      ];
      const { skeleton, calculate } = setup({}, wrap(three), ascendancyCatalog());
      const out = await skeleton.optimizeProgression({
        ...input,
        // the search listed the chain out of order
        target: withAscendancyNodes(["FixAsc2", "FixAsc3", "FixAsc1"]),
        stages: [
          { key: "early", budget: 1, level: 5, ascendancyPoints: 0 },
          { key: "mid", budget: 2, level: 10, ascendancyPoints: 2 },
          { key: "late", budget: 2, level: 20, ascendancyPoints: 2 },
        ],
      });
      expect(out.map((s) => [s.key, s.state.tree.ascendancy])).toEqual([
        ["early", []],
        ["mid", ["FixAsc1", "FixAsc2"]],
        // the stage at the target level takes all of the target's nodes, in the same order
        ["late", ["FixAsc1", "FixAsc2", "FixAsc3"]],
      ]);
      // each stage is measured with its own ascendancy nodes
      const measured = (calculate.mock.calls as unknown as [{ state: BuildState }][]).map(
        (c) => c[0].state.tree.ascendancy,
      );
      expect(measured).toEqual([[], ["FixAsc1", "FixAsc2"], ["FixAsc1", "FixAsc2", "FixAsc3"]]);
    });

    it("leaves the start node out of the stages: it is no point", async () => {
      const { skeleton } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        ascendancyCatalog(),
      );
      const out = await skeleton.optimizeProgression({
        ...input,
        target: withAscendancyNodes(["FixAsc1", "FixAscStart", "FixAsc2"]),
        stages: [
          { key: "early", budget: 1, level: 10, ascendancyPoints: 1 },
          { key: "late", budget: 2, level: 20 },
        ],
      });
      expect(out.map((o) => o.state.tree.ascendancy)).toEqual([
        ["FixAsc1"],
        ["FixAsc1", "FixAsc2"],
      ]);
    });

    it("keeps the target's own list for the target level stage when no trial schedule is given", async () => {
      const { skeleton } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        ascendancyCatalog(),
      );
      const out = await skeleton.optimizeProgression({
        ...input,
        target: withAscendancyNodes(["FixAsc2", "FixAsc1"]),
      });
      expect(out.map((o) => o.state.tree.ascendancy)).toEqual([[], ["FixAsc2", "FixAsc1"]]);
    });

    it("fails visibly when the target's ascendancy does not connect to its start", async () => {
      const { skeleton } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        ascendancyCatalog(),
      );
      await expect(
        skeleton.optimizeProgression({
          ...input,
          target: withAscendancyNodes(["FixAsc3"]),
          stages: [
            { key: "early", budget: 1, level: 10, ascendancyPoints: 1 },
            { key: "late", budget: 2, level: 20 },
          ],
        }),
      ).rejects.toThrow(/not connected/);
    });

    it("gives the stages at the target level the target's ascendancy, earlier ones none", async () => {
      const withAscendancy = {
        ...(target as object),
        state: BuildState.parse({
          ...(target as { state: object }).state,
          tree: {
            allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }],
            ascendancy: ["FixAsc1", "FixAsc2"],
          },
        }),
      } as never;
      const { skeleton, calculate } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        ascendancyCatalog(),
      );
      const out = await skeleton.optimizeProgression({ ...input, target: withAscendancy });
      expect(out.map((s) => [s.key, s.state.tree.ascendancy])).toEqual([
        ["early", []],
        ["late", ["FixAsc1", "FixAsc2"]],
      ]);
      // The measurement of the last stage includes the ascendancy nodes.
      const measured = (calculate.mock.calls as unknown as [{ state: BuildState }][]).map(
        (c) => c[0].state.tree.ascendancy,
      );
      expect(measured).toEqual([[], ["FixAsc1", "FixAsc2"]]);
    });

    it("fails visibly when no stage reaches the target level of an ascendancy", async () => {
      const withAscendancy = {
        ...(target as object),
        state: BuildState.parse({
          ...(target as { state: object }).state,
          tree: { allocated: [{ nodeId: "FixN1" }, { nodeId: "FixN2" }], ascendancy: ["FixAsc1"] },
        }),
      } as never;
      const { skeleton } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        ascendancyCatalog(),
      );
      await expect(
        skeleton.optimizeProgression({
          ...input,
          target: withAscendancy,
          stages: [
            { key: "early", budget: 1, level: 10 },
            { key: "late", budget: 2, level: 19 },
          ],
        }),
      ).rejects.toThrow(/target level/);
    });

    it("hands the respec rule and the stages that may respec to the optimiser", async () => {
      const respec = { maxRespecs: 1, maxRefund: 4, metric: "CombinedDPS" };
      const { skeleton, optimizeStages } = setup(
        {},
        wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
        undefined,
        {},
        { respec },
      );
      await skeleton.optimizeProgression({
        ...input,
        stages: [
          input.stages[0] as never,
          { ...(input.stages[1] as object), respecMinGainRatio: 3 },
        ],
      } as never);
      const call = (
        optimizeStages.mock.calls as unknown as [
          { respec?: unknown; stages: { key: string; respecMinGainRatio?: number }[] },
        ][]
      )[0]?.[0];
      expect(call?.respec).toEqual(respec);
      expect(call?.stages.map((s) => s.respecMinGainRatio)).toEqual([undefined, 3]);
    });

    it("logs the stages whose respec check could not be calculated", async () => {
      const { skeleton, logger } = setup(
        {},
        {
          ...wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
          respecSkipped: [{ stageKey: "late", reason: "evaluation_budget" }],
        },
      );
      const warn = vi.spyOn(logger, "warn");
      await skeleton.optimizeProgression(input);
      expect(warn).toHaveBeenCalledWith(
        "progression skipped respec checks it could not calculate",
        {
          candidate: input.candidate.key,
          respecSkipped: [{ stageKey: "late", reason: "evaluation_budget" }],
        },
      );
    });

    it("stores a respec check that could not be calculated with its stage", async () => {
      const { skeleton } = setup(
        {},
        {
          ...wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
          respecSkipped: [{ stageKey: "late", reason: "evaluation_failed" }],
        },
      );
      const out = await skeleton.optimizeProgression(input);
      expect(out.map((s) => [s.key, s.respecSkipped])).toEqual([
        ["early", undefined],
        ["late", "evaluation_failed"],
      ]);
      expect(out[0]).not.toHaveProperty("respecSkipped");
    });

    it("fails visibly when a skipped respec check names an unknown stage", async () => {
      const { skeleton } = setup(
        {},
        {
          ...wrap([stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])]),
          respecSkipped: [{ stageKey: "nowhere", reason: "evaluation_budget" }],
        },
      );
      await expect(skeleton.optimizeProgression(input)).rejects.toThrow(/unknown stage nowhere/);
    });

    describe("declined respecs", () => {
      const decline = (extra: object = {}) => ({
        stageKey: "late",
        reasons: ["gain_below_threshold"],
        metric: "fake.alpha",
        refunds: ["FixN1"],
        allocated: ["FixN2"],
        ...extra,
      });
      const stages = [stage("early", ["FixN1"]), stage("late", ["FixN1", "FixN2"])];
      /** calc-fake behind the persisting calc port, so stored ids can be resolved afterwards. */
      const persisted = (failWhen?: (state: BuildState) => string | undefined) => {
        const store = new RunStore(":memory:");
        const fake = new CalcFake({
          dataReleaseId: RELEASE,
          ...(failWhen === undefined ? {} : { failWhen }),
        });
        const calc = new PersistedCalc(fake, store);
        return {
          store,
          calc: {
            calculate: calc.calculate.bind(calc),
            getResult: calc.getResult.bind(calc),
          },
        };
      };
      const asStage = (out: Awaited<ReturnType<PobSkeleton["optimizeProgression"]>>[number]) =>
        ProgressionStage.safeParse({
          key: out.key,
          order: 1,
          label: "Late",
          kind: "endgame",
          levelRange: [20, 20],
          state: out.state,
          allocationOrder: out.allocationOrder,
          respecs: out.respecs,
          ...(out.respecDeclined === undefined ? {} : { respecDeclined: out.respecDeclined }),
          tasks: [[{ type: "text", text: "Allocate the stage." }]],
          calcs: out.calcs,
        });
      const onlyRefunded = (state: BuildState) =>
        state.tree.allocated.length === 1 && state.tree.allocated[0]?.nodeId === "FixN2"
          ? "re-pick does not load"
          : undefined;

      it("measures the declined re-pick in every profile and derives the gain from PoB", async () => {
        const { store, calc } = persisted();
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc },
        );
        const out = await skeleton.optimizeProgression(input);
        const late = out[1];
        const declined = late?.respecDeclined;
        expect(declined?.reasons).toEqual(["gain_below_threshold"]);
        expect(declined?.refunds).toEqual(["FixN1"]);
        expect(declined?.metric).toBe("fake.alpha");
        const alt = declined?.alternative.calcs["as-saved"];
        const nested = late?.calcs["as-saved"];
        if (alt?.status !== "ok" || nested?.status !== "ok") throw new Error("not measured");
        expect(alt.calcId).not.toBe(nested.calcId);
        // Both measurements are stored, so their ids resolve after a restart.
        const altResult = store.loadCalcResult(alt.calcId);
        const nestedResult = store.loadCalcResult(nested.calcId);
        expect(altResult?.stats["fake.level"]).toBe(20);
        if (altResult === undefined || nestedResult === undefined) throw new Error("not stored");
        if (declined?.gain.status !== "ok") throw new Error("gain missing");
        expect(declined.gain.value).toBeCloseTo(
          (altResult.stats["fake.alpha"] as number) / (nestedResult.stats["fake.alpha"] as number) -
            1,
        );
        expect(declined.gain.source).toMatchObject({ kind: "derived", formula: "respec.gain" });
        if (declined.gain.source.kind !== "derived") throw new Error("not derived");
        expect(declined.gain.source.inputs.map((i) => i.kind === "pob" && i.calcId)).toEqual([
          nested.calcId,
          alt.calcId,
        ]);
        expect(asStage(late as never).success).toBe(true);
        expect(out[0]).not.toHaveProperty("respecDeclined");
      });

      it("derives the gain from the finished stage the caller keeps (attribute choice)", async () => {
        const { calc } = persisted();
        const calculate = vi.spyOn(calc, "calculate");
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc },
        );
        // Like the attribute choice: every node gets a choice and the stage is measured again.
        const finishStage = vi.fn(async (m: FinishableStage): Promise<FinishableStage> => {
          const state = BuildState.parse({
            ...m.state,
            tree: {
              ...m.state.tree,
              allocated: m.state.tree.allocated.map((n) => ({ ...n, attribute: "int" })),
            },
          });
          return {
            state,
            calcs: await calc.calculate({ state, profiles: Object.keys(m.calcs), overrides: {} }),
          };
        });
        const out = await skeleton.optimizeProgression({ ...input, finishStage });
        expect(finishStage).toHaveBeenCalledTimes(2);
        const late = out[1];
        expect(late?.state.tree.allocated.every((n) => n.attribute === "int")).toBe(true);
        const nested = late?.calcs["as-saved"];
        const declined = late?.respecDeclined;
        if (nested?.status !== "ok" || declined?.gain.status !== "ok")
          throw new Error("not measured");
        if (declined.gain.source.kind !== "derived") throw new Error("not derived");
        // The gain is derived from the calculation the stage stores, so the plan accepts it.
        expect(declined.gain.source.inputs[0]).toMatchObject({
          kind: "pob",
          calcId: nested.calcId,
        });
        expect(asStage(late as never).success).toBe(true);
        // The re-pick keeps the stage's choice on the node both share.
        const repick = calculate.mock.calls
          .map(([job]) => job.state)
          .filter(
            (st) => st.tree.allocated.length === 1 && st.tree.allocated[0]?.nodeId === "FixN2",
          );
        expect(repick.length).toBeGreaterThan(0);
        expect(repick.map((st) => st.tree.allocated[0]?.attribute)).toEqual(
          repick.map(() => "int"),
        );
      });

      it("fails visibly when the finished stage cannot be measured", async () => {
        const { calc } = persisted();
        const { skeleton } = setup({}, wrap(stages), undefined, {}, { calc });
        const finishStage = (m: FinishableStage): Promise<FinishableStage> =>
          Promise.resolve({
            state: m.state,
            calcs: Object.fromEntries(
              Object.keys(m.calcs).map((p) => [
                p,
                { status: "failed", error: { code: "x", message: "after the choice" } },
              ]),
            ) as FinishableStage["calcs"],
          });
        await expect(skeleton.optimizeProgression({ ...input, finishStage })).rejects.toThrow(
          /could not measure stage early .*after the choice/,
        );
      });

      it("fails visibly when a declined respec names an unknown stage", async () => {
        const { calc } = persisted();
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline({ stageKey: "nowhere" })] },
          undefined,
          {},
          { calc },
        );
        await expect(skeleton.optimizeProgression(input)).rejects.toThrow(
          /declined the respec of unknown stage nowhere/,
        );
      });

      it("keeps a failed measurement of the re-pick as failed, never as a number", async () => {
        const { calc } = persisted(onlyRefunded);
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc },
        );
        const out = await skeleton.optimizeProgression(input);
        const declined = out[1]?.respecDeclined;
        expect(declined?.alternative.calcs["as-saved"]?.status).toBe("failed");
        expect(declined?.gain).toEqual({
          status: "failed",
          error: { code: "calc_fake_failure", message: "re-pick does not load" },
        });
        expect(asStage(out[1] as never).success).toBe(true);
      });

      it("leaves the gain uncalibrated when PoB does not report the metric", async () => {
        const { calc } = persisted();
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline({ metric: "fake.missing" })] },
          undefined,
          {},
          { calc },
        );
        const out = await skeleton.optimizeProgression(input);
        const gain = out[1]?.respecDeclined?.gain;
        expect(gain?.status).toBe("uncalibrated");
        expect(asStage(out[1] as never).success).toBe(true);
      });

      it("fails visibly when the declined respec contradicts the contract", async () => {
        const { calc } = persisted();
        const { skeleton } = setup(
          {},
          // A refund the stage no longer holds cannot have been declined.
          { ...wrap(stages), respecDeclined: [decline({ refunds: ["FixN3"] })] },
          undefined,
          {},
          { calc },
        );
        await expect(skeleton.optimizeProgression(input)).rejects.toThrow(
          /declined respec of stage late/,
        );
      });

      it("logs the extra measurements of the declined re-picks", async () => {
        const { calc } = persisted();
        const { skeleton, logger } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc },
        );
        const info = vi.spyOn(logger, "info");
        const calculate = vi.spyOn(calc, "calculate");
        await skeleton.optimizeProgression(input);
        expect(info).toHaveBeenCalledWith("progression measured the re-picks the rule declined", {
          candidate: input.candidate.key,
          stages: ["late"],
          measurements: 1,
        });
        // Written once every measurement has run.
        const logged = info.mock.invocationCallOrder.at(-1) ?? 0;
        expect(Math.max(...calculate.mock.invocationCallOrder)).toBeLessThan(logged);
      });

      it("fails visibly when the optimiser declines one stage twice", async () => {
        const { calc } = persisted();
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline(), decline()] },
          undefined,
          {},
          { calc },
        );
        await expect(skeleton.optimizeProgression(input)).rejects.toThrow(
          /declined the respec of stage late more than once/,
        );
      });

      it("derives the gain in the first S6 profile", async () => {
        const { calc } = persisted();
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc, progressionProfiles: ["mapping", "as-saved"] },
        );
        const out = await skeleton.optimizeProgression(input);
        const declined = out[1]?.respecDeclined;
        expect(Object.keys(declined?.alternative.calcs ?? {})).toEqual(["mapping", "as-saved"]);
        if (declined?.gain.status !== "ok" || declined.gain.source.kind !== "derived") {
          throw new Error("gain missing");
        }
        expect(declined.gain.source.inputs.map((i) => i.kind === "pob" && i.calcProfile)).toEqual([
          "mapping",
          "mapping",
        ]);
        expect(asStage(out[1] as never).success).toBe(true);
      });

      describe("warns when the measured gain disagrees with the rule's threshold", () => {
        const run = async (reasons: string[], threshold: number) => {
          const { calc } = persisted();
          const { skeleton, logger } = setup(
            {},
            { ...wrap(stages), respecDeclined: [decline({ reasons })] },
            undefined,
            {},
            { calc },
          );
          const warn = vi.spyOn(logger, "warn");
          await skeleton.optimizeProgression({
            ...input,
            stages: [
              input.stages[0] as never,
              { ...(input.stages[1] as object), respecMinGainRatio: threshold },
            ],
          } as never);
          return warn.mock.calls.filter(
            (c) =>
              c[0] ===
              "the measured gain of a declined re-pick disagrees with the rule's threshold decision",
          );
        };
        // A ratio is never below -1, and never above a threshold this large with calc-fake values.
        it("below the threshold reported, gain above it", async () => {
          const calls = await run(["gain_below_threshold"], -1);
          expect(calls).toHaveLength(1);
          expect(calls[0]?.[1]).toMatchObject({ stage: "late", threshold: -1 });
        });
        it("below the threshold not reported, gain below it", async () => {
          expect(await run(["score_not_better"], 1e9)).toHaveLength(1);
        });
        it("no warning when both agree", async () => {
          expect(await run(["gain_below_threshold"], 1e9)).toHaveLength(0);
          expect(await run(["score_not_better"], -1)).toHaveLength(0);
        });
      });

      /** A calc port with chosen stats: the stage holds FixN1, the re-pick does not. */
      const stubCalc = (
        stats: { stage: Record<string, number>; repick: Record<string, number> },
        opts: { sharedId?: boolean; lose?: ("stage" | "repick")[] } = {},
      ) => {
        const which = (state: BuildState) =>
          state.tree.allocated.some((n) => n.nodeId === "FixN1") ? "stage" : "repick";
        const ids = new Map<string, "stage" | "repick">();
        return {
          calculate: (req: { state: BuildState; profiles: readonly string[] }) => {
            const kind = which(req.state);
            const id = opts.sharedId === true ? "calc-shared" : `calc-${kind}-${req.state.level}`;
            ids.set(id, kind);
            return Promise.resolve(
              Object.fromEntries(
                req.profiles.map((p) => [p, { status: "ok", calcId: CalcId.parse(id) }]),
              ),
            );
          },
          getResult: (calcId: string) => {
            const kind = ids.get(calcId);
            if (kind === undefined || (opts.lose ?? []).includes(kind)) {
              return Promise.resolve(undefined);
            }
            return Promise.resolve({
              calcId,
              pobVersion: "v0.0.0-stub",
              dataReleaseId: RELEASE,
              calcProfile: "as-saved",
              stats: stats[kind],
            });
          },
        };
      };
      const gainWith = async (calc: ReturnType<typeof stubCalc>) => {
        const { skeleton, logger } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          { calc },
        );
        const warn = vi.spyOn(logger, "warn");
        const out = await skeleton.optimizeProgression(input);
        expect(asStage(out[1] as never).success).toBe(true);
        return { gain: out[1]?.respecDeclined?.gain, warn };
      };

      it("leaves the gain uncalibrated when the stage measures no positive value", async () => {
        for (const value of [0, -5]) {
          const { gain, warn } = await gainWith(
            stubCalc({ stage: { "fake.alpha": value }, repick: { "fake.alpha": 10 } }),
          );
          expect(gain?.status).toBe("uncalibrated");
          expect(warn).toHaveBeenCalledWith("the gain of a declined re-pick is uncalibrated", {
            stage: "late",
            reason: expect.stringContaining("no positive fake.alpha") as unknown,
          });
        }
      });

      it("leaves the gain uncalibrated when stage and re-pick share one calculation", async () => {
        const { gain } = await gainWith(
          stubCalc(
            { stage: { "fake.alpha": 10 }, repick: { "fake.alpha": 10 } },
            { sharedId: true },
          ),
        );
        expect(gain?.status).toBe("uncalibrated");
      });

      it("fails the gain when a result is not stored, naming every missing calcId", async () => {
        const one = await gainWith(
          stubCalc(
            { stage: { "fake.alpha": 10 }, repick: { "fake.alpha": 20 } },
            { lose: ["repick"] },
          ),
        );
        expect(one.gain).toEqual({
          status: "failed",
          error: {
            code: "calc_result_missing",
            message: "The result calc-repick-20 is not stored",
          },
        });
        expect(one.warn).toHaveBeenCalledWith(
          "the gain of a declined re-pick could not be derived",
          { stage: "late", error: (one.gain as { error: unknown }).error },
        );
        const both = await gainWith(
          stubCalc(
            { stage: { "fake.alpha": 10 }, repick: { "fake.alpha": 20 } },
            { lose: ["stage", "repick"] },
          ),
        );
        expect(both.gain).toEqual({
          status: "failed",
          error: {
            code: "calc_result_missing",
            message: "The results calc-stage-20, calc-repick-20 are not stored",
          },
        });
      });

      it("fails the gain when the engine leaves out a requested profile", async () => {
        const base = stubCalc({ stage: { "fake.alpha": 10 }, repick: { "fake.alpha": 20 } });
        const { skeleton } = setup(
          {},
          { ...wrap(stages), respecDeclined: [decline()] },
          undefined,
          {},
          {
            calc: {
              calculate: async (req: { state: BuildState; profiles: readonly string[] }) => {
                const all = await base.calculate(req);
                const repick = !req.state.tree.allocated.some((n) => n.nodeId === "FixN1");
                // The re-pick comes back without the first profile, which the gain is derived in.
                return repick ? { "as-saved": all["as-saved"] } : all;
              },
              getResult: base.getResult,
            },
            progressionProfiles: ["mapping", "as-saved"],
          },
        );
        const out = await skeleton.optimizeProgression(input);
        expect(out[1]?.respecDeclined?.gain).toMatchObject({
          status: "failed",
          error: { code: "calc_profile_missing" },
        });
      });

      it("leaves the output unchanged without declined respecs", async () => {
        const { calc } = persisted();
        const calculate = vi.spyOn(calc, "calculate");
        const { skeleton } = setup({}, wrap(stages), undefined, {}, { calc });
        const out = await skeleton.optimizeProgression(input);
        expect(calculate).toHaveBeenCalledTimes(2);
        for (const s of out) expect(s).not.toHaveProperty("respecDeclined");
      });
    });

    it("fails when the last stage does not reach the target tree", async () => {
      const { skeleton } = setup({}, wrap([stage("early", ["FixN1"]), stage("late", ["FixN1"])]));
      await expect(skeleton.optimizeProgression(input)).rejects.toThrow(/target nodes/);
    });

    it("fails visibly when a stage misses the floors", async () => {
      const { skeleton } = setup(
        {},
        wrap([stage("early", ["FixN1"], false), stage("late", ["FixN1", "FixN2"])]),
      );
      await expect(skeleton.optimizeProgression(input)).rejects.toThrow(/floors/);
    });
  });

  describe("optimizeTree (S5)", () => {
    const state = BuildState.parse({
      classId: "FixClassA",
      level: 20,
      tree: { allocated: [] },
      skills: [],
      items: [],
    });
    const done = {
      allocated: ["FixN1", "FixN2"],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    };
    const input = { request: REQUEST, profile, candidate: cand, state, passivePoints: 7 };

    it("optimises within the target budget and measures the tree", async () => {
      const { skeleton, optimize } = setup(done);
      const out = await skeleton.optimizeTree(input);
      expect(optimize.mock.calls[0]?.[0]).toMatchObject({ budget: 7 });
      expect(out.state.level).toBe(20);
      expect(out.state.tree.allocated.map((n) => n.nodeId)).toEqual(["FixN1", "FixN2"]);
      expect(out.calcs["as-saved"]?.status).toBe("ok");
    });

    it("requires the ascendancy node that grants a skill of the setups, even when PoB names its line", async () => {
      const ascShard = (shard: (typeof SHARDS)[number]): unknown =>
        shard.kind === "ascendancy"
          ? {
              ...shard,
              entities: shard.entities.map((e) =>
                e.id === "FixAscA1"
                  ? {
                      ...e,
                      startNodeId: "FixAscStart",
                      nodeIds: ["FixAscStart", "FixAsc1", "FixAsc2"],
                    }
                  : e,
              ),
            }
          : shard;
      const grants = "Grants Skill: Fixture FixGemMain";
      const catalog = new MemoryCatalog(RELEASE, [
        ...(SHARDS.map(ascShard) as never as typeof SHARDS),
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"]),
            node("FixAscStart", ["FixAsc1", "FixAsc2"], { ascendancyId: "FixAscA1" }),
            node("FixAsc1", ["FixAscStart"], { ascendancyId: "FixAscA1" }),
            node("FixAsc2", ["FixAscStart"], {
              ascendancyId: "FixAscA1",
              stats: [{ text: grants }],
            }),
          ],
        }),
      ]);
      const withSkill = BuildState.parse({
        ...state,
        skills: [
          { key: "main", role: "main", gem: { gemId: "FixGemMain", level: 1 }, supports: [] },
        ],
      });
      const { skeleton, optimize, getResult } = setup(done, undefined, catalog);
      optimize.mockResolvedValueOnce(done as never);
      optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc2", "FixAsc1"] } as never);
      getResult.mockResolvedValueOnce({ unsupportedMods: [] } as never); // main tree
      getResult.mockResolvedValueOnce(sourced(grants, "FixAsc2"));
      const out = await skeleton.optimizeTree({ ...input, state: withSkill, ascendancyPoints: 2 });
      expect(optimize.mock.calls[1]?.[0].requiredNodeIds).toEqual(["FixAsc2"]);
      // PoB naming the granting line is no reason to search again without the node
      expect(optimize).toHaveBeenCalledTimes(2);
      expect(out.state.tree.ascendancy).toEqual(["FixAsc2", "FixAsc1"]);
      // without a setup that uses the granted skill nothing is required
      const plain = setup(done, undefined, catalog);
      plain.optimize.mockResolvedValueOnce(done as never);
      plain.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      await plain.skeleton.optimizeTree({ ...input, ascendancyPoints: 2 });
      expect(plain.optimize.mock.calls[1]?.[0].requiredNodeIds).toBeUndefined();
      // a granting node the player excluded is not required, and the log says so
      const excluded = setup(done, undefined, catalog);
      excluded.optimize.mockResolvedValueOnce(done as never);
      excluded.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      await excluded.skeleton.optimizeTree({
        ...input,
        request: { ...REQUEST, exclusions: [{ kind: "passiveNode", id: "FixAsc2" }] },
        state: withSkill,
        ascendancyPoints: 2,
      });
      expect(excluded.optimize.mock.calls[1]?.[0].requiredNodeIds).toBeUndefined();
      expect(excluded.optimize.mock.calls[1]?.[0].forbiddenNodeIds).toContain("FixAsc2");
      expect(
        excluded.logger.records.some(
          (r) => r.level === "warn" && /excluded ascendancy nodes that grant/.test(r.message),
        ),
      ).toBe(true);
    });

    it("searches the ascendancy on top of the main tree with the release's points", async () => {
      const ascShard = (shard: (typeof SHARDS)[number]): unknown =>
        shard.kind === "ascendancy"
          ? {
              ...shard,
              entities: shard.entities.map((e) =>
                e.id === "FixAscA1"
                  ? { ...e, startNodeId: "FixAscStart", nodeIds: ["FixAscStart", "FixAsc1"] }
                  : e,
              ),
            }
          : shard;
      const withAscendancy = new MemoryCatalog(RELEASE, [
        ...(SHARDS.map(ascShard) as never as typeof SHARDS),
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"]),
            node("FixAscStart", ["FixAsc1"], { ascendancyId: "FixAscA1" }),
            node("FixAsc1", ["FixAscStart"], { ascendancyId: "FixAscA1" }),
          ],
        }),
      ]);
      const { skeleton, optimize, withBuild } = setup(done, undefined, withAscendancy);
      optimize.mockResolvedValueOnce(done as never);
      optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      const out = await skeleton.optimizeTree({ ...input, ascendancyPoints: 3 });
      expect(optimize).toHaveBeenCalledTimes(2);
      expect(optimize.mock.calls[1]?.[0]).toMatchObject({ budget: 3 });
      expect([...(optimize.mock.calls[1]?.[0].graph.ids() ?? [])].sort()).toEqual([
        "FixAsc1",
        "FixAscStart",
      ]);
      // the ascendancy search runs on a build that already has the main tree
      const loaded = withBuild.mock.calls[1]?.[0] as { tree: { allocated: unknown[] } };
      expect(loaded.tree.allocated).toHaveLength(2);
      expect(out.state.tree.ascendancy).toEqual(["FixAsc1"]);
      // nodes whose mods PoB does not calculate are banned and the search runs again
      const text = "Fixture mod PoB ignores";
      const skipped = new MemoryCatalog(RELEASE, [
        ...(SHARDS.map(ascShard) as never as typeof SHARDS),
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"]),
            node("FixAscStart", ["FixAsc1"], { ascendancyId: "FixAscA1" }),
            node("FixAsc1", ["FixAscStart"], { ascendancyId: "FixAscA1", stats: [{ text }] }),
          ],
        }),
      ]);
      const again = setup(done, undefined, skipped);
      again.optimize.mockResolvedValueOnce(done as never);
      again.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      again.getResult.mockResolvedValueOnce({ unsupportedMods: [] } as never); // main tree
      again.getResult.mockResolvedValueOnce(sourced(text, "FixAsc1"));
      again.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAscStart"] } as never);
      const second = await again.skeleton.optimizeTree({ ...input, ascendancyPoints: 3 });
      expect(again.optimize.mock.calls[2]?.[0].forbiddenNodeIds).toContain("FixAsc1");
      expect(second.state.tree.ascendancy).toEqual(["FixAscStart"]);
      // a line without sources cannot be attributed: fail, do not guess from the text
      const odd = setup(done, undefined, skipped);
      odd.optimize.mockResolvedValueOnce(done as never);
      odd.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      odd.getResult.mockResolvedValueOnce({ unsupportedMods: [] } as never); // main tree
      odd.getResult.mockResolvedValueOnce({ unsupportedMods: [text] } as never);
      await expect(odd.skeleton.optimizeTree({ ...input, ascendancyPoints: 3 })).rejects.toThrow(
        /not where they come from/,
      );
      // the same text carried by a main tree node does not ban the ascendancy node
      const base = setup(done, undefined, skipped);
      base.optimize.mockResolvedValueOnce(done as never);
      base.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      base.getResult.mockResolvedValueOnce({ unsupportedMods: [] } as never); // main tree
      base.getResult.mockResolvedValueOnce(sourced(text, "FixN1"));
      const kept = await base.skeleton.optimizeTree({ ...input, ascendancyPoints: 3 });
      expect(kept.state.tree.ascendancy).toEqual(["FixAsc1"]);
      // the round cap fails visibly
      const capped = setup(done, undefined, skipped, { unsupportedMaxRounds: 1 });
      capped.optimize.mockResolvedValueOnce(done as never);
      capped.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      capped.getResult.mockResolvedValueOnce({ unsupportedMods: [] } as never); // main tree
      capped.getResult.mockResolvedValueOnce(sourced(text, "FixAsc1"));
      await expect(capped.skeleton.optimizeTree({ ...input, ascendancyPoints: 3 })).rejects.toThrow(
        /after 1 rounds/,
      );
      // accept keeps the node without measuring
      const accepted = setup(done, undefined, skipped, { unsupportedMods: "accept" });
      accepted.optimize.mockResolvedValueOnce(done as never);
      accepted.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
      const acc = await accepted.skeleton.optimizeTree({ ...input, ascendancyPoints: 3 });
      expect(acc.state.tree.ascendancy).toEqual(["FixAsc1"]);
      // an ascendancy search that fails is a failed job, not a target without ascendancy
      optimize.mockResolvedValueOnce(done as never);
      optimize.mockResolvedValueOnce({
        ...done,
        allocated: [],
        failedEvaluationCount: 2,
        failedEvaluations: [{ error: "x" }],
      } as never);
      await expect(skeleton.optimizeTree({ ...input, ascendancyPoints: 3 })).rejects.toThrow(
        /could not evaluate any ascendancy node/,
      );
      // without points there is no ascendancy search
      const plain = setup(done);
      await plain.skeleton.optimizeTree(input);
      expect(plain.optimize).toHaveBeenCalledTimes(1);
    });

    it("bans main tree nodes whose mods PoB does not calculate and searches again", async () => {
      const text = "Fixture main tree mod PoB ignores";
      const flawed = new MemoryCatalog(RELEASE, [
        ...SHARDS,
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"], { stats: [{ text }] }),
          ],
        }),
      ]);
      const { skeleton, optimize, getResult } = setup(done, undefined, flawed);
      optimize.mockResolvedValueOnce(done as never);
      optimize.mockResolvedValueOnce({ ...done, allocated: ["FixN1"] } as never);
      getResult.mockResolvedValueOnce(sourced(text, "FixN2"));
      const out = await skeleton.optimizeTree(input);
      expect(optimize.mock.calls[1]?.[0].forbiddenNodeIds).toContain("FixN2");
      // the second round continues from the first tree without the banned node
      expect(optimize.mock.calls[0]?.[0].allocated).toEqual([]);
      expect(optimize.mock.calls[1]?.[0].allocated).toEqual(["FixN1"]);
      expect(out.state.tree.allocated.map((n) => n.nodeId)).toEqual(["FixN1"]);
      // the cap fails visibly
      const capped = setup(done, undefined, flawed, { unsupportedMaxRounds: 1 });
      capped.getResult.mockResolvedValueOnce(sourced(text, "FixN2"));
      await expect(capped.skeleton.optimizeTree(input)).rejects.toThrow(/after 1 rounds/);
      // accept keeps the node and measures nothing
      const accepted = setup(done, undefined, flawed, { unsupportedMods: "accept" });
      const kept = await accepted.skeleton.optimizeTree(input);
      expect(kept.state.tree.allocated.map((n) => n.nodeId)).toEqual(["FixN1", "FixN2"]);
    });

    it("limits the refine rounds of repeat searches only when configured", async () => {
      const text = "Fixture main tree mod PoB ignores";
      const flawed = new MemoryCatalog(RELEASE, [
        ...SHARDS,
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"], { stats: [{ text }] }),
          ],
        }),
      ]);
      const run = async (warmRefineRounds?: number) => {
        const t = setup(
          done,
          undefined,
          flawed,
          warmRefineRounds === undefined ? {} : { warmRefineRounds },
          { refineRounds: 20 },
        );
        t.optimize.mockResolvedValueOnce(done as never);
        t.optimize.mockResolvedValueOnce({ ...done, allocated: ["FixN1"] } as never);
        t.getResult.mockResolvedValueOnce(sourced(text, "FixN2"));
        const out = await t.skeleton.optimizeTree(input);
        return {
          first: t.optimize.mock.calls[0]?.[0],
          second: t.optimize.mock.calls[1]?.[0],
          tree: out.state.tree.allocated.map((n) => n.nodeId),
        };
      };
      const off = await run();
      expect(off.first?.config.maxRefineRounds).toBe(20);
      expect(off.second?.config.maxRefineRounds).toBe(20);
      const on = await run(3);
      // the first search is untouched, only the search that continues from a tree is limited
      expect(on.first?.config.maxRefineRounds).toBe(20);
      expect(on.second?.config.maxRefineRounds).toBe(3);
      // everything but the limit is identical, and so is the result
      const search = (i: TreeOptimizeInput | undefined) => ({
        allocated: i?.allocated,
        budget: i?.budget,
        objective: i?.objective,
        priorityNodeIds: i?.priorityNodeIds,
        forbiddenNodeIds: i?.forbiddenNodeIds,
      });
      expect(search(on.second)).toEqual(search(off.second));
      expect(on.tree).toEqual(off.tree);
      // 0 turns the refinement of the repeat rounds off
      expect((await run(0)).second?.config.maxRefineRounds).toBe(0);
      // a limit above the optimizer's own maximum never raises it
      expect((await run(50)).second?.config.maxRefineRounds).toBe(20);
    });

    it("keeps to the player's steering of the tree", async () => {
      const clean = setup(done);
      await clean.skeleton.optimizeTree({
        ...input,
        steer: { required: ["FixN2"], forbidden: [], priority: ["FixN2"] },
      });
      const call = clean.optimize.mock.calls[0]?.[0];
      expect(call?.requiredNodeIds).toEqual(["FixN2"]);
      expect(call?.priorityNodeIds?.[0]).toBe("FixN2");
      const forbid = setup(done);
      await forbid.skeleton.optimizeTree({
        ...input,
        steer: { required: [], forbidden: ["FixN1"], priority: [] },
      });
      expect(forbid.optimize.mock.calls[0]?.[0].forbiddenNodeIds).toContain("FixN1");
    });

    it("refuses a required node that is forbidden or outside the tree, and one PoB cannot calculate", async () => {
      const { skeleton } = setup(done);
      await expect(
        skeleton.optimizeTree({
          ...input,
          steer: { required: ["FixN1"], forbidden: ["FixN1"], priority: [] },
        }),
      ).rejects.toThrow(/excluded or forbidden/);
      await expect(
        skeleton.optimizeTree({
          ...input,
          steer: { required: ["FixNowhere"], forbidden: [], priority: [] },
        }),
      ).rejects.toThrow(/outside the main tree/);
      const text = "Fixture main tree mod PoB ignores";
      const flawed = new MemoryCatalog(RELEASE, [
        ...SHARDS,
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"]),
            node("FixN2", ["FixN1"], { stats: [{ text }] }),
          ],
        }),
      ]);
      const unsupported = setup(done, undefined, flawed);
      unsupported.getResult.mockResolvedValueOnce(sourced(text, "FixN2"));
      await expect(
        unsupported.skeleton.optimizeTree({
          ...input,
          steer: { required: ["FixN2"], forbidden: [], priority: [] },
        }),
      ).rejects.toThrow(/asks for nodes whose mods/);
    });

    it("bans the passive PoB names, not every passive with the same text", async () => {
      const line = "Fixture line two nodes share";
      const flawed = new MemoryCatalog(RELEASE, [
        ...SHARDS,
        CatalogShard.parse({
          schemaVersion: 1,
          dataReleaseId: RELEASE,
          kind: "passiveNode",
          entities: [
            node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
            node("FixN1", ["FixStartA", "FixN2"], { stats: [{ text: line }] }),
            node("FixN2", ["FixN1"], { stats: [{ text: `First line\n${line}` }] }),
          ],
        }),
      ]);
      const { skeleton, optimize, getResult } = setup(done, undefined, flawed);
      optimize.mockResolvedValueOnce(done as never);
      optimize.mockResolvedValueOnce({ ...done, allocated: ["FixN1"] } as never);
      getResult.mockResolvedValueOnce(sourced(line, "FixN2"));
      await skeleton.optimizeTree(input);
      expect(optimize.mock.calls[1]?.[0].forbiddenNodeIds).toContain("FixN2");
      expect(optimize.mock.calls[1]?.[0].forbiddenNodeIds).not.toContain("FixN1");
    });

    it("fails when the engine reports unsupported lines without their sources", async () => {
      const { skeleton, getResult } = setup(done);
      getResult.mockResolvedValueOnce({ unsupportedMods: ["Some line"] } as never);
      await expect(skeleton.optimizeTree(input)).rejects.toThrow(/not where they come from/);
    });

    it("fails when the objective floors cannot be met", async () => {
      const { skeleton } = setup({ ...done, feasible: false, violations: [{ stat: "x" }] });
      await expect(skeleton.optimizeTree(input)).rejects.toThrow(/floors/);
    });

    it("fails for a request of another data release", async () => {
      const { skeleton } = setup(done);
      const request = BuildRequest.parse({ ...REQUEST, dataReleaseId: "poe2-1.0.0+r1" });
      await expect(skeleton.optimizeTree({ ...input, request })).rejects.toThrow(/catalog/);
    });
  });

  it("measures with the player's calc overrides", async () => {
    const { skeleton, calculate } = setup({
      allocated: [],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "budget_spent",
    });
    const request = BuildRequest.parse({ ...REQUEST, calcOverrides: { enemyIsBoss: "Uber" } });
    await skeleton.evaluate({ request, profile, candidate: cand });
    expect(calculate).toHaveBeenCalledWith(
      expect.objectContaining({ overrides: { enemyIsBoss: "Uber" } }),
    );
  });

  it("fails for a class without catalog entry and for a request of another release", async () => {
    const { skeleton } = setup({
      allocated: [],
      feasible: true,
      violations: [],
      failedEvaluationCount: 0,
      failedEvaluations: [],
      stoppedBy: "no_gain",
    });
    await expect(
      skeleton.evaluate({
        request: REQUEST,
        profile,
        candidate: ArchetypeCandidate.parse(candidate("b", "NoSuchClass", "FixAscA1")),
      }),
    ).rejects.toThrow(/NoSuchClass/);
    await expect(
      skeleton.evaluate({
        request: BuildRequest.parse({ ...REQUEST, dataReleaseId: "poe2-1.0.0+r1" }),
        profile,
        candidate: cand,
      }),
    ).rejects.toThrow(/targets/);
  });
});

describe("connectedPart", () => {
  // S - A - B - C, with a second way S - D - C and a dead end E behind C
  const edges: Record<string, string[]> = {
    S: ["A", "D"],
    A: ["S", "B"],
    B: ["A", "C"],
    C: ["B", "D", "E"],
    D: ["S", "C"],
    E: ["C"],
  };
  const graph = { start: "S", neighbors: (id: string) => edges[id] ?? [] } as never;
  const ids = (list: string[]) => list as never[];

  it("keeps nodes that still hang on the start and orders them from the start outwards", () => {
    expect(connectedPart(graph, ids(["E", "C", "B", "A", "D"]), new Set(["B"]))).toEqual([
      "A",
      "D",
      "C",
      "E",
    ]);
  });

  it("drops what a blocked node cut off, and everything when the start's neighbours are blocked", () => {
    expect(connectedPart(graph, ids(["A", "B", "C", "E"]), new Set(["A"]))).toEqual([]);
    expect(connectedPart(graph, ids(["A", "B"]), new Set(["A", "D"]))).toEqual([]);
    expect(connectedPart(graph, [], new Set())).toEqual([]);
  });
});

describe("PobSkeleton S3: a skeleton per candidate", () => {
  const done = {
    allocated: ["FixN1"],
    feasible: true,
    violations: [],
    failedEvaluationCount: 0,
    failedEvaluations: [],
    stoppedBy: "budget_spent",
  };
  // Fantasy gem: level n needs character level 4·(n−1) and fixture attribute 10·(n−1).
  const gemLevels = [1, 2, 3, 4, 5].map((level) => ({
    level,
    requirements: { level: 4 * (level - 1), attributes: { fix_attr: 10 * (level - 1) } },
    stats: {},
  }));
  const shards = SHARDS.map((shard) => {
    if (shard.kind === "ascendancy") {
      return {
        ...shard,
        entities: shard.entities
          .map((e) =>
            e.id === "FixAscA1"
              ? { ...e, startNodeId: "FixAscStart", nodeIds: ["FixAscStart", "FixAsc1"] }
              : e,
          )
          .concat([
            // a second ascendancy of the same class (same start node of the main tree)
            {
              id: "FixAscA2",
              name: "Fixture Ascendancy A2",
              classId: "FixClassA",
              startNodeId: "FixAsc2Start",
              nodeIds: ["FixAsc2Start", "FixAsc2"],
            } as never,
          ]),
      };
    }
    if (shard.kind === "gem") {
      return {
        ...shard,
        entities: shard.entities.map((e) =>
          e.id === "FixGemMain" ? { ...e, levels: gemLevels } : e,
        ),
      };
    }
    return shard;
  }) as never as typeof SHARDS;
  const perCandidate = new MemoryCatalog(RELEASE, [
    ...shards,
    CatalogShard.parse({
      schemaVersion: 1,
      dataReleaseId: RELEASE,
      kind: "passiveNode",
      entities: [
        node("FixStartA", ["FixN1"], { classStartFor: ["FixClassA"] }),
        node("FixN1", ["FixStartA", "FixN2"]),
        node("FixN2", ["FixN1"], { stats: [{ text: "Fixture line PoB skips" }] }),
        node("FixAscStart", ["FixAsc1"], { ascendancyId: "FixAscA1" }),
        node("FixAsc1", ["FixAscStart"], { ascendancyId: "FixAscA1" }),
        node("FixAsc2Start", ["FixAsc2"], { ascendancyId: "FixAscA2" }),
        node("FixAsc2", ["FixAsc2Start"], { ascendancyId: "FixAscA2" }),
      ],
    }),
  ]);
  const attributes = [{ id: "fix_attr", have: "FixAttr", need: "ReqFixAttr" }];
  /**
   * A fake engine whose requirement follows the main gem's catalog level (plus `extraNeed`) and
   * whose attribute total is `have`; it records the gem level of every measured state.
   */
  const engine = (
    have: number,
    extraNeed = 0,
    unsupported: (s: BuildState) => string[] = () => [],
    baseNeed = 0,
  ) => {
    const results = new Map<string, Record<string, number>>();
    const lines = new Map<string, string[]>();
    const levels: number[] = [];
    let n = 0;
    return {
      levels,
      calculate: vi.fn((input: { state: BuildState; profiles: string[] }) => {
        const level = input.state.skills[0]?.gem.level ?? 1;
        levels.push(level);
        const need = baseNeed + 10 * (level - 1) + (level > 1 ? extraNeed : 0);
        const id = `calc-${String((n += 1))}`;
        lines.set(id, unsupported(input.state));
        results.set(id, {
          FullDPS: level + input.state.items.length,
          FixAttr: have,
          ...(need > 0 ? { ReqFixAttr: need } : {}),
        });
        return Promise.resolve(
          Object.fromEntries(input.profiles.map((p) => [p, { status: "ok", calcId: id }])),
        );
      }),
      getResult: vi.fn((id: string): Promise<object> =>
        Promise.resolve({
          unsupportedMods: lines.get(id) ?? [],
          unsupportedModSources: (lines.get(id) ?? []).map((line) => ({
            line,
            sources: [{ kind: "passive", nodeId: "FixN2" }],
          })),
          warnings: [],
          stats: results.get(id),
        }),
      ),
    };
  };
  const withKeyNodes = ArchetypeCandidate.parse({
    ...candidate("a", "FixClassA", "FixAscA1"),
    keyEntities: [
      { kind: "gem", id: "FixGemMain" },
      { kind: "passiveNode", id: "FixN1" },
      { kind: "passiveNode", id: "FixAsc1" },
    ],
  });

  it("takes the candidate's own ascendancy nodes and looks at its key passives first", async () => {
    const calc = engine(100);
    const { skeleton, optimize, withBuild } = setup(
      done,
      undefined,
      perCandidate,
      {},
      {
        calc,
        settings: { level: 20, maxGemLevel: 3, ascendancyPoints: 2, attributes },
      },
    );
    optimize.mockResolvedValueOnce({ ...done, allocated: ["FixAsc1"] } as never);
    optimize.mockResolvedValueOnce(done as never);
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    expect(optimize).toHaveBeenCalledTimes(2);
    // the ascendancy first, then the main tree on top of it
    expect(optimize.mock.calls[0]?.[0]).toMatchObject({ budget: 2 });
    expect(optimize.mock.calls[0]?.[0].priorityNodeIds).toEqual(["FixAsc1"]);
    expect(optimize.mock.calls[1]?.[0].priorityNodeIds).toEqual(["FixN1", "FixN2"]);
    const loaded = withBuild.mock.calls[1]?.[0] as BuildState;
    expect(loaded.tree.ascendancy).toEqual(["FixAsc1"]);
    expect(out.skeleton.ascendancyId).toBe("FixAscA1");
    expect(out.skeleton.tree.ascendancy).toEqual(["FixAsc1"]);
    // level 20 allows level 5, maxGemLevel caps it at 3, and the attributes suffice
    expect(out.skeleton.skills[0]?.gem.level).toBe(3);
  });

  it("starts at the level the character level allows and lowers it to the measured attributes", async () => {
    const calc = engine(15);
    const { skeleton } = setup(
      done,
      undefined,
      perCandidate,
      {},
      {
        calc,
        settings: { level: 12, maxGemLevel: 5, attributes },
      },
    );
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    // character level 12 allows gem level 4; an attribute total of 15 allows level 2 only
    expect(calc.levels[0]).toBe(4);
    expect(out.skeleton.skills[0]?.gem.level).toBe(2);
    expect(out.skeleton.tree.ascendancy).toEqual([]);
  });

  it("keeps lowering while PoB reports more than the catalog requirement", async () => {
    // the catalog allows level 3 for a total of 20; PoB asks 5 more from level 2 on
    const calc = engine(20, 5);
    const { skeleton } = setup(
      done,
      undefined,
      perCandidate,
      {},
      {
        calc,
        settings: { level: 20, maxGemLevel: 5, attributes },
      },
    );
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    expect(out.skeleton.skills[0]?.gem.level).toBe(2);
  });

  it("keeps the skeleton and names the support when only a flat per-support requirement remains", async () => {
    // PoB asks a flat 5 per support gem whatever its level (ReqInt 10 for two blue supports in a
    // real run); no gem level lowers it, so the skeleton must not fail but say what causes it.
    const results = new Map<string, Record<string, number>>();
    let n = 0;
    const calc = {
      calculate: vi.fn((input: { state: BuildState; profiles: string[] }) => {
        const id = `calc-${String((n += 1))}`;
        results.set(id, {
          FullDPS: 1,
          FixAttr: 3,
          ReqFixAttr: 5 * input.state.skills.flatMap((s) => s.supports).length,
        });
        return Promise.resolve(
          Object.fromEntries(input.profiles.map((p) => [p, { status: "ok", calcId: id }])),
        );
      }),
      getResult: vi.fn((id: string): Promise<object> =>
        Promise.resolve({ unsupportedMods: [], warnings: [], stats: results.get(id) }),
      ),
    };
    const { skeleton, logger } = setup(
      done,
      undefined,
      perCandidate,
      {},
      { calc, settings: { level: 20, maxGemLevel: 5, attributes } },
    );
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    expect(out.skeleton.skills[0]?.supports).toHaveLength(1);
    expect(out.calcs["as-saved"]?.status).toBe("ok");
    const warning = logger.records.find((r) => /no gem level can lower/.test(r.message));
    expect(warning?.context).toMatchObject({
      candidate: withKeyNodes.key,
      attributes: { FixAttr: 3, ReqFixAttr: 5 },
      causes: ["support gem Fixture FixGemSupport"],
    });
  });

  it("refuses to guess attributes PoB did not report", async () => {
    const calc = engine(10);
    calc.getResult.mockImplementation(() =>
      Promise.resolve({ unsupportedMods: [], warnings: [], stats: { FullDPS: 1 } }),
    );
    const { skeleton } = setup(
      done,
      undefined,
      perCandidate,
      {},
      {
        calc,
        settings: { level: 20, maxGemLevel: 5, attributes },
      },
    );
    await expect(
      skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes }),
    ).rejects.toThrow(/reported no FixAttr/);
  });

  it("gives two candidates of one class their own ascendancy and skeleton", async () => {
    const calc = engine(100);
    const { skeleton, optimize } = setup(
      done,
      undefined,
      perCandidate,
      {},
      { calc, settings: { level: 20, maxGemLevel: 3, ascendancyPoints: 1, attributes } },
    );
    // the fake search takes the first node of whatever graph it is given that is not the start
    optimize.mockImplementation((input) => {
      const ids = [...input.graph.ids()].filter((id) => id !== input.graph.start);
      return Promise.resolve({ ...done, allocated: ids.slice(0, 1) } as never);
    });
    const first = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    const second = await skeleton.evaluate({
      request: REQUEST,
      profile,
      candidate: ArchetypeCandidate.parse(candidate("b", "FixClassA", "FixAscA2")),
    });
    expect(first.skeleton.tree.ascendancy).toEqual(["FixAsc1"]);
    expect(second.skeleton.tree.ascendancy).toEqual(["FixAsc2"]);
    expect(second.skeleton.ascendancyId).toBe("FixAscA2");
    expect(first.calcs).not.toEqual(second.calcs);
  });

  it("bans main tree nodes whose mods PoB does not calculate and searches again", async () => {
    const calc = engine(100, 0, (state) =>
      state.tree.allocated.some((n) => n.nodeId === "FixN2") ? ["Fixture line PoB skips"] : [],
    );
    const { skeleton, optimize } = setup(
      done,
      undefined,
      perCandidate,
      {},
      { calc, settings: { level: 20, maxGemLevel: 3, attributes } },
    );
    optimize.mockResolvedValueOnce({ ...done, allocated: ["FixN1", "FixN2"] } as never);
    optimize.mockResolvedValueOnce(done as never);
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    expect(optimize).toHaveBeenCalledTimes(2);
    expect(optimize.mock.calls[1]?.[0].forbiddenNodeIds).toContain("FixN2");
    expect(out.skeleton.tree.allocated.map((n) => n.nodeId)).toEqual(["FixN1"]);
  });

  it("keeps a weapon when the gap without it is already as large", async () => {
    // the gems at their lowest level ask for nothing; the class lacks 4 of the attribute with
    // or without the weapon, so the weapon does not cause the gap
    const calc = engine(0, 0, () => [], 4);
    const withBow = Object.assign(Object.create(perCandidate) as typeof perCandidate, {
      release: {
        itemSlots: { slots: [{ id: "Weapon 1", itemClasses: ["Bow"] }] },
        rarities: { rarities: [{ id: "normal", name: "Normal" }] },
      },
      list: (kind: string) =>
        kind === "baseItem"
          ? [
              {
                kind: "baseItem",
                id: "LowBow",
                entity: {
                  id: "LowBow",
                  name: "LowBow",
                  itemClass: "Bow",
                  tags: [],
                  requirements: { level: 1 },
                  implicitModIds: [],
                  properties: {},
                },
              },
            ]
          : perCandidate.list(kind as never),
    });
    const made = setup(
      done,
      undefined,
      withBow,
      {},
      {
        calc,
        placeholderWeapon: { slot: "Weapon 1", rarity: "normal" },
        settings: { level: 20, maxGemLevel: 3, attributes },
      },
    );
    // the weapon is not left out; the gap that remains is kept and named, not an error
    const { skeleton, logger } = made;
    const out = await skeleton.evaluate({ request: REQUEST, profile, candidate: withKeyNodes });
    expect(out.calcs["as-saved"]?.status).toBe("ok");
    expect(
      logger.records.find((r) => /no gem level can lower/.test(r.message))?.context,
    ).toMatchObject({ causes: expect.arrayContaining(["item LowBow"]) as unknown });
    // the last measurement (the attribute check of the skeleton) still wears the bow
    const last = calc.calculate.mock.calls.at(-1)?.[0] as { state: BuildState };
    expect(last.state.items.map((i) => i.item)).toMatchObject([{ baseItemId: "LowBow" }]);
  });
});
