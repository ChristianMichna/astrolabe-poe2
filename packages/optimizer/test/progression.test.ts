import type { PassiveNodeId } from "@astrolabe/contracts";
import { describe, expect, it } from "vitest";
import { optimizeProgression } from "../src/index.ts";
import { config, FakeEvaluator, graphOf, type FakeModel } from "./fixtures.ts";

const graph = graphOf([
  { id: "start", edges: ["a1", "b1"], classStart: true },
  { id: "a1", edges: ["a2"] },
  { id: "a2", edges: ["a3"] },
  { id: "a3" },
  { id: "b1", edges: ["b2"] },
  { id: "b2" },
]);
const target = ["a1", "a2", "a3", "b1", "b2"] as PassiveNodeId[];
const model: FakeModel = {
  stats: { a1: { dmg: 5 }, a2: { dmg: 5 }, a3: { dmg: 40 }, b1: { life: 30 }, b2: { life: 30 } },
};

describe("optimizeProgression", () => {
  it("builds nested stages that end in the target tree", async () => {
    const result = await optimizeProgression({
      graph,
      target,
      stages: [
        { key: "early", budget: 2 },
        { key: "mid", budget: 4 },
        { key: "end", budget: 5 },
      ],
      objective: { weights: { Dps: 1, Life: 0.1 } },
      evaluator: new FakeEvaluator(model),
      config,
    });
    expect(result.stages.map((s) => s.allocated.length)).toEqual([2, 4, 5]);
    for (const [i, stage] of result.stages.entries()) {
      const before = new Set(result.stages[i - 1]?.allocated ?? []);
      for (const node of before) expect(stage.allocated).toContain(node);
      expect(stage.respecs).toEqual([]);
      expect(stage.allocationOrder.every((n) => !before.has(n))).toBe(true);
    }
    expect([...(result.stages[2]?.allocated ?? [])].sort()).toEqual([...target].sort());
    expect(result.stages[2]?.stoppedBy).toBe("target_complete");
  });

  it("keeps every stage connected in allocation order", async () => {
    const result = await optimizeProgression({
      graph,
      target,
      stages: [
        { key: "s1", budget: 1 },
        { key: "s2", budget: 3 },
        { key: "s3", budget: 5 },
      ],
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config,
    });
    const last = result.stages[2]?.allocated ?? [];
    const placed = new Set<string>();
    for (const node of last) {
      placed.add(node);
      expect(graph.isConnected(placed)).toBe(true);
    }
  });

  it("lets a stage objective change the order", async () => {
    const run = (weights: Record<string, number>) =>
      optimizeProgression({
        graph,
        target,
        stages: [{ key: "early", budget: 2, objective: { weights } }],
        objective: { weights: { Dps: 1 } },
        evaluator: new FakeEvaluator(model),
        config,
      });
    const life = await run({ Life: 1 });
    const dmg = await run({ Dps: 1 });
    expect(life.stages[0]?.allocated).toEqual(["b1", "b2"]);
    expect(dmg.stages[0]?.allocated).toEqual(["a1", "a2"]);
  });

  it("reports unspent points when the target is smaller than the budget", async () => {
    const result = await optimizeProgression({
      graph,
      target,
      stages: [{ key: "big", budget: 8 }],
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config,
    });
    expect(result.stages[0]?.unspent).toBe(3);
  });

  it("rejects bad input", async () => {
    const base = {
      graph,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config,
    };
    await expect(
      optimizeProgression({
        ...base,
        target,
        stages: [
          { key: "a", budget: 3 },
          { key: "b", budget: 2 },
        ],
      }),
    ).rejects.toMatchObject({ kind: "invalid_input" });
    await expect(
      optimizeProgression({
        ...base,
        target: ["a3"] as PassiveNodeId[],
        stages: [{ key: "a", budget: 1 }],
      }),
    ).rejects.toMatchObject({ kind: "invalid_input" });
    await expect(optimizeProgression({ ...base, target, stages: [] })).rejects.toMatchObject({
      kind: "invalid_input",
    });
  });

  describe("respec rule", () => {
    const trap = graphOf([
      { id: "start", edges: ["a1", "b1"], classStart: true },
      { id: "a1", edges: ["a2"] },
      { id: "a2" },
      { id: "b1", edges: ["b2"] },
      { id: "b2" },
    ]);
    const trapTarget = ["a1", "a2", "b1", "b2"] as PassiveNodeId[];
    // b1 looks best for one point, but a1 + a2 is worth far more for two.
    const trapModel: FakeModel = {
      stats: { a1: { dmg: 5 }, a2: { dmg: 100 }, b1: { dmg: 10 }, b2: { dmg: 0 } },
    };
    const run = (
      rule: Parameters<typeof optimizeProgression>[0]["respec"],
      // null: the stages carry no respecMinGainRatio (undefined would pick the default).
      gain: number | null = 0.5,
    ) =>
      optimizeProgression({
        graph: trap,
        target: trapTarget,
        stages: [
          { key: "early", budget: 1, ...(gain === null ? {} : { respecMinGainRatio: gain }) },
          { key: "mid", budget: 2, ...(gain === null ? {} : { respecMinGainRatio: gain }) },
          { key: "end", budget: 4, ...(gain === null ? {} : { respecMinGainRatio: gain }) },
        ],
        objective: { weights: { Dps: 1 } },
        evaluator: new FakeEvaluator(trapModel),
        config,
        ...(rule === undefined ? {} : { respec: rule }),
      });
    const rule = { maxRespecs: 1, maxRefund: 2, metric: "Dps" };

    it("never respecs without a rule", async () => {
      const result = await run(undefined);
      expect(result.stages.map((s) => s.respecs)).toEqual([[], [], []]);
      expect(result.stages[1]?.allocated).toContain("b1");
    });

    it("respecs once when the gain is large and says what it refunds", async () => {
      const result = await run(rule);
      expect(result.stages[1]?.respecs).toEqual(["b1"]);
      expect([...(result.stages[1]?.allocated ?? [])].sort()).toEqual(["a1", "a2"]);
      expect(result.stages[2]?.respecs).toEqual([]);
      expect([...(result.stages[2]?.allocated ?? [])].sort()).toEqual([...trapTarget].sort());
    });

    it("does not respec without a stage threshold, with maxRespecs 0, a small gain or maxRefund 0", async () => {
      expect((await run(rule, null)).stages.flatMap((s) => s.respecs)).toEqual([]);
      expect((await run({ ...rule, maxRespecs: 0 })).stages.flatMap((s) => s.respecs)).toEqual([]);
      expect((await run(rule, 5)).stages.flatMap((s) => s.respecs)).toEqual([]);
      expect((await run({ ...rule, maxRefund: 0 })).stages.flatMap((s) => s.respecs)).toEqual([]);
    });

    it("rejects a nonsensical rule", async () => {
      await expect(run(rule, 0)).rejects.toThrow(/respec rule/);
    });

    it("fails visibly when the respec metric cannot be measured", async () => {
      // The metric is requested from the engine; a result without it is no result at all.
      await expect(run({ ...rule, metric: "Missing" })).rejects.toMatchObject({
        kind: "base_failed",
      });
    });

    // Three stages that each gain a lot from re-picking: b1, then a1 + a2, then the c chain.
    const chain = graphOf([
      { id: "start", edges: ["a1", "b1", "c1"], classStart: true },
      { id: "a1", edges: ["a2"] },
      { id: "a2" },
      { id: "b1", edges: ["b2"] },
      { id: "b2" },
      { id: "c1", edges: ["c2"] },
      { id: "c2", edges: ["c3"] },
      { id: "c3" },
    ]);
    const chainTarget = ["a1", "a2", "b1", "b2", "c1", "c2", "c3"] as PassiveNodeId[];
    const chainModel: FakeModel = {
      stats: {
        ...trapModel.stats,
        c1: { dmg: 1 },
        c2: { dmg: 1 },
        c3: { dmg: 1000 },
      },
    };
    const runChain = (respec: { maxRespecs: number; maxRefund: number; metric: string }) =>
      optimizeProgression({
        graph: chain,
        target: chainTarget,
        stages: [
          { key: "early", budget: 1, respecMinGainRatio: 0.5 },
          { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
          { key: "late", budget: 3, respecMinGainRatio: 0.5 },
          { key: "end", budget: 7, respecMinGainRatio: 0.5 },
        ],
        objective: { weights: { Dps: 1 } },
        evaluator: new FakeEvaluator(chainModel),
        config,
        respec,
      });
    const respecsOf = (r: Awaited<ReturnType<typeof runChain>>) => r.stages.map((s) => s.respecs);

    it("stops respeccing once maxRespecs is used up over several stages", async () => {
      expect(respecsOf(await runChain({ ...rule, maxRespecs: 2 }))).toEqual([
        [],
        ["b1"],
        ["a1", "a2"],
        [],
      ]);
      const capped = await runChain({ ...rule, maxRespecs: 1 });
      expect(respecsOf(capped)).toEqual([[], ["b1"], [], []]);
      expect([...(capped.stages[2]?.allocated ?? [])].sort()).toEqual(["a1", "a2", "b1"]);
    });

    it("skips a respec that refunds more than maxRefund but keeps smaller ones", async () => {
      expect(respecsOf(await runChain({ maxRespecs: 2, maxRefund: 1, metric: "Dps" }))).toEqual([
        [],
        ["b1"],
        [],
        [],
      ]);
    });

    it("does not respec when the metric gains but the objective's total drops", async () => {
      // The early stage (resistance only) takes p1, so the nested mid stage reaches p2. The free
      // re-pick takes l1 (best per point) and q1: far ahead on Life, behind on the total.
      const scoreGraph = graphOf([
        { id: "start", edges: ["p1", "l1", "q1"], classStart: true },
        { id: "p1", edges: ["p2"] },
        { id: "p2" },
        { id: "l1" },
        { id: "q1" },
      ]);
      const runScore = (weights: Record<string, number>) =>
        // Gain on Life (+200 %) and refund (p1 only) both allow the re-pick; only the total blocks it.
        optimizeProgression({
          graph: scoreGraph,
          target: ["p1", "p2", "l1", "q1"] as PassiveNodeId[],
          stages: [
            { key: "early", budget: 1, objective: { weights: { Res: 1 } } },
            { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
          ],
          objective: { weights },
          evaluator: new FakeEvaluator({
            stats: {
              p1: { dmg: 30, res: 10 },
              p2: { dmg: 400 },
              l1: { life: 200 },
              q1: { dmg: 50 },
            },
          }),
          config,
          respec: { maxRespecs: 1, maxRefund: 2, metric: "Life" },
        });
      const kept = await runScore({ Life: 1, Dps: 1 });
      expect(kept.stages[1]?.respecs).toEqual([]);
      expect([...(kept.stages[1]?.allocated ?? [])].sort()).toEqual(["p1", "p2"]);
    });

    it("does not respec into a tree that misses a floor the nested tree meets", async () => {
      const floorModel: FakeModel = {
        stats: { a1: { dmg: 5 }, a2: { dmg: 200 }, b1: { dmg: 10, life: 10 }, b2: {} },
      };
      const runFloor = (life: number) =>
        optimizeProgression({
          graph: trap,
          target: trapTarget,
          stages: [
            { key: "early", budget: 1 },
            { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
            { key: "end", budget: 4 },
          ],
          objective: { weights: { Dps: 1 }, floors: { Life: life } },
          evaluator: new FakeEvaluator(floorModel),
          config,
          respec: rule,
        });
      // Without b1 the re-picked tree has Life 100: fine for a floor of 95, not for 105.
      expect((await runFloor(95)).stages[1]?.respecs).toEqual(["b1"]);
      const kept = await runFloor(105);
      expect(kept.stages[1]?.respecs).toEqual([]);
      expect(kept.stages[1]?.feasible).toBe(true);
    });

    it("does not trade one missed floor for another", async () => {
      // The nested tree misses Res (a2 is not reached), the re-pick misses Life (b1 is gone):
      // one violation each, but a new floor metric is missed, so the stage stays nested.
      const result = await optimizeProgression({
        graph: trap,
        target: trapTarget,
        stages: [
          { key: "early", budget: 1 },
          { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
          { key: "end", budget: 4 },
        ],
        objective: { weights: { Dps: 1 }, floors: { Life: 105, Res: 5 } },
        evaluator: new FakeEvaluator({
          stats: {
            a1: { dmg: 5 },
            a2: { dmg: 200, res: 10 },
            b1: { dmg: 10, life: 10 },
            b2: {},
          },
        }),
        config,
        respec: rule,
      });
      expect(result.stages[1]?.respecs).toEqual([]);
      expect(result.stages[1]?.violations.map((v) => v.metric)).toEqual(["Res"]);
    });

    it("reports a stage whose respec check ran out of evaluations", async () => {
      // Five engine calls cover both nested stages; the free re-pick of "mid" needs a sixth.
      const result = await optimizeProgression({
        graph: trap,
        target: trapTarget,
        stages: [
          { key: "early", budget: 1 },
          { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
        ],
        objective: { weights: { Dps: 1 } },
        evaluator: new FakeEvaluator(trapModel),
        config: { ...config, maxEvaluations: 5 },
        respec: rule,
      });
      expect(result.stages.map((s) => s.respecs)).toEqual([[], []]);
      expect(result.respecSkipped).toEqual([{ stageKey: "mid", reason: "evaluation_budget" }]);
    });

    it("reports no skipped respec checks when all of them ran", async () => {
      expect((await run(rule)).respecSkipped).toEqual([]);
    });
  });
});
