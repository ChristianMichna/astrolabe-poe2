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

    describe("declined respecs", () => {
      const sorted = (ids: readonly string[] | undefined) => [...(ids ?? [])].sort();

      it("reports a re-pick that refunds more than maxRefund", async () => {
        const result = await run({ ...rule, maxRefund: 0 });
        expect(result.stages[1]?.respecs).toEqual([]);
        expect(result.respecDeclined).toHaveLength(1);
        const [declined] = result.respecDeclined;
        expect(declined).toMatchObject({
          stageKey: "mid",
          reasons: ["refund_too_large"],
          metric: "Dps",
          refunds: ["b1"],
        });
        expect(sorted(declined?.allocated)).toEqual(["a1", "a2"]);
        // The player keeps the refunded nodes: the stage stays nested.
        expect(result.stages[1]?.allocated).toContain("b1");
      });

      it("reports a re-pick whose gain is below the stage threshold", async () => {
        // Nested mid: b1 + a1 (Dps 115), re-pick a1 + a2 (Dps 205): +78 %, below +100 %.
        const result = await run(rule, 1);
        expect(result.respecDeclined).toEqual([
          {
            stageKey: "mid",
            reasons: ["gain_below_threshold"],
            metric: "Dps",
            refunds: ["b1"],
            allocated: expect.arrayContaining(["a1", "a2"]) as unknown,
          },
        ]);
      });

      it("reports a re-pick whose objective total is not better", async () => {
        const result = await optimizeProgression({
          graph: graphOf([
            { id: "start", edges: ["p1", "l1", "q1"], classStart: true },
            { id: "p1", edges: ["p2"] },
            { id: "p2" },
            { id: "l1" },
            { id: "q1" },
          ]),
          target: ["p1", "p2", "l1", "q1"] as PassiveNodeId[],
          stages: [
            { key: "early", budget: 1, objective: { weights: { Res: 1 } } },
            { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
          ],
          objective: { weights: { Life: 1, Dps: 1 } },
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
        expect(result.respecDeclined).toHaveLength(1);
        expect(result.respecDeclined[0]).toMatchObject({
          stageKey: "mid",
          reasons: ["score_not_better"],
          metric: "Life",
          refunds: ["p1"],
        });
        expect(sorted(result.respecDeclined[0]?.allocated)).toEqual(["l1", "q1"]);
      });

      it("reports a re-pick that misses a floor the nested tree meets", async () => {
        const result = await optimizeProgression({
          graph: trap,
          target: trapTarget,
          stages: [
            { key: "early", budget: 1 },
            { key: "mid", budget: 2, respecMinGainRatio: 0.5 },
            { key: "end", budget: 4 },
          ],
          // Life only as a floor, so the floor check is the only part of the rule that blocks.
          objective: { weights: { Dps: 1 }, floors: { Life: 105 } },
          evaluator: new FakeEvaluator({
            stats: { a1: { dmg: 5 }, a2: { dmg: 200 }, b1: { dmg: 10, life: 10 }, b2: {} },
          }),
          config: { ...config, floorPenalty: 0.001 },
          respec: rule,
        });
        expect(result.stages[1]?.respecs).toEqual([]);
        expect(result.respecDeclined).toEqual([
          expect.objectContaining({
            stageKey: "mid",
            reasons: ["adds_floor_violation"],
            refunds: ["b1"],
          }),
        ]);
      });

      it("lists every reason that blocks, in contract order", async () => {
        const result = await run({ ...rule, maxRefund: 0 }, 1);
        expect(result.respecDeclined.map((d) => d.reasons)).toEqual([
          ["gain_below_threshold", "refund_too_large"],
        ]);
      });

      it("reports nothing when the respec is taken", async () => {
        const result = await run(rule);
        expect(result.stages[1]?.respecs).toEqual(["b1"]);
        expect(result.respecDeclined).toEqual([]);
      });

      it("reports nothing when the re-pick refunds no point", async () => {
        // The end stage re-picks the whole target tree, which keeps every node of the stage before.
        const result = await run({ ...rule, maxRefund: 0 });
        expect(result.respecDeclined.map((d) => d.stageKey)).toEqual(["mid"]);
        expect(result.stages[2]?.allocated).toHaveLength(4);
      });

      it("reports nothing and measures nothing more with maxRespecs 0", async () => {
        const off = new FakeEvaluator(trapModel);
        const none = new FakeEvaluator(trapModel);
        const stages = [
          { key: "early", budget: 1, respecMinGainRatio: 1 },
          { key: "mid", budget: 2, respecMinGainRatio: 1 },
        ];
        const base = {
          graph: trap,
          target: trapTarget,
          stages,
          objective: { weights: { Dps: 1 } },
        };
        const disabled = await optimizeProgression({
          ...base,
          evaluator: off,
          config,
          respec: { ...rule, maxRespecs: 0 },
        });
        const withoutRule = await optimizeProgression({ ...base, evaluator: none, config });
        expect(disabled.respecDeclined).toEqual([]);
        expect(off.calls).toBe(none.calls);
        expect(off.evaluated).toBe(none.evaluated);
        expect(disabled.evaluations).toBe(withoutRule.evaluations);
      });

      it("adds no evaluation and does not change the trees", async () => {
        // Trees and engine load recorded before declined respecs were reported.
        const evaluator = new FakeEvaluator(trapModel);
        const result = await optimizeProgression({
          graph: trap,
          target: trapTarget,
          stages: [
            { key: "early", budget: 1, respecMinGainRatio: 1 },
            { key: "mid", budget: 2, respecMinGainRatio: 1 },
            { key: "end", budget: 4, respecMinGainRatio: 1 },
          ],
          objective: { weights: { Dps: 1 } },
          evaluator,
          config,
          respec: { ...rule, maxRefund: 0 },
        });
        expect(result.respecDeclined).toHaveLength(1);
        expect(result.stages.map((s) => s.allocated)).toEqual([
          ["b1"],
          ["b1", "a1"],
          ["b1", "a1", "a2", "b2"],
        ]);
        expect(result.evaluations).toBe(9);
        expect(evaluator.calls).toBe(6);
      });

      it("reports nothing for a stage whose check was skipped or not allowed anymore", async () => {
        const skipped = await optimizeProgression({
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
        expect(skipped.respecSkipped).toHaveLength(1);
        expect(skipped.respecDeclined).toEqual([]);
        // With a second respec allowed, "late" is measured and declined (refund_too_large) ...
        const open = await runChain({ maxRespecs: 2, maxRefund: 1, metric: "Dps" });
        expect(open.respecDeclined.map((d) => d.stageKey)).toContain("late");
        // ... with the one respec used in "mid", "late" is not measured and declines nothing.
        const capped = await runChain({ maxRespecs: 1, maxRefund: 1, metric: "Dps" });
        expect(capped.respecDeclined).toEqual([]);
      });
    });
  });
});
