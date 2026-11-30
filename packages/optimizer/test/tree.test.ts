import type { PassiveNodeId } from "@astrolabe/contracts";
import { describe, expect, it } from "vitest";
import { OptimizerError, optimizeTree, TreeGraph } from "../src/index.ts";
import {
  config,
  FakeEvaluator,
  graphOf,
  makeNodes,
  type FakeModel,
  type FixtureNode,
} from "./fixtures.ts";

const id = (s: string): PassiveNodeId => s as PassiveNodeId;

/*
 * start - a1 - a2 - a3 (damage branch, payoff at the end)
 *   |
 *   b1 - b2 (life branch)
 *   |
 *   c1 - c2 (resistance branch)
 */
const nodes: FixtureNode[] = [
  { id: "start", edges: ["a1", "b1", "c1"], classStart: true },
  { id: "a1", edges: ["a2"] },
  { id: "a2", edges: ["a3"] },
  { id: "a3" },
  { id: "b1", edges: ["b2"] },
  { id: "b2" },
  { id: "c1", edges: ["c2"] },
  { id: "c2" },
  { id: "other-start", edges: ["a1"], classStart: true },
  { id: "asc1", edges: ["a1"], ascendancy: true },
];
const model: FakeModel = {
  stats: {
    a1: { dmg: 5 },
    a2: { dmg: 5 },
    a3: { dmg: 60 },
    b1: { life: 10 },
    b2: { life: 20 },
    c1: { res: 10 },
    c2: { res: 30 },
  },
};
const graph = graphOf(nodes);

describe("optimizeTree", () => {
  it("reports evaluation progress with non-decreasing counts", async () => {
    const seen: number[] = [];
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config,
      onProgress: (n) => seen.push(n),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen[seen.length - 1]).toBeLessThanOrEqual(result.evaluations);
  });

  it("finds the best 3-point tree and spends all points", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
    });
    expect(result.allocated).toEqual(["a1", "a2", "a3"]);
    expect(result.unspent).toBe(0);
    expect(result.feasible).toBe(true);
    expect(result.priorSource).toBe("exploration");
    expect(result.metrics["Dps"]).toBe(170);
    expect(result.baseMetrics["Dps"]).toBe(100);
    expect(result.calcId).toBe("fake-a1,a2,a3");
  });

  it("never walks through ascendancy nodes or foreign class starts", async () => {
    const evaluator = new FakeEvaluator({
      stats: { ...model.stats, asc1: { dmg: 1000 }, "other-start": { dmg: 1000 } },
    });
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 4,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
    });
    expect(result.allocated).not.toContain("asc1");
    expect(result.allocated).not.toContain("other-start");
  });

  it("meets a floor even when damage would be higher elsewhere", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 4,
      objective: { weights: { Dps: 1 }, floors: { Res: 40 } },
      evaluator,
      config,
    });
    expect(result.feasible).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.metrics["Res"]).toBeGreaterThanOrEqual(40);
    expect(result.allocated).toEqual(expect.arrayContaining(["c1", "c2"]));
  });

  it("reports an unreachable floor instead of hiding it", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1 }, floors: { Res: 100 } },
      evaluator,
      config,
    });
    expect(result.feasible).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({ metric: "Res", required: 100 });
  });

  it("offers a node that needs other nodes only when all of them are in the build", () => {
    const shape = [
      { id: "start", edges: ["a1", "l1"], classStart: true },
      { id: "a1" },
      { id: "l1", edges: ["l2"], unlockedBy: ["key1", "key2"] },
      { id: "l2", unlockedBy: ["key1"] },
    ];
    const without = graphOf(shape);
    expect(without.has("a1")).toBe(true);
    expect(without.has("l1")).toBe(false);
    expect(without.has("l2")).toBe(false);
    const partial = graphOf(shape, "start", new Set(["key1"]));
    expect(partial.has("l1")).toBe(false);
    expect(partial.has("l2")).toBe(true);
    const full = graphOf(shape, "start", new Set(["key1", "key2"]));
    expect(full.has("l1")).toBe(true);
  });

  it("searches an ascendancy graph from its own start, with its own nodes only", async () => {
    const asc: FixtureNode[] = [
      { id: "main-start", edges: ["m1", "as"], classStart: true },
      { id: "m1", edges: ["x1"] },
      { id: "as", edges: ["x1", "y1"], ascendancy: true },
      { id: "x1", edges: ["x2"], ascendancy: true },
      { id: "x2", ascendancy: true },
      { id: "y1", ascendancy: true },
    ];
    const ascGraph = TreeGraph.buildAscendancy(makeNodes(asc), "fixture-asc" as never, id("as"));
    // edges to and from the main tree are dropped on both sides
    expect([...ascGraph.ids()].sort()).toEqual(["as", "x1", "x2", "y1"]);
    expect([...ascGraph.neighbors("as")].sort()).toEqual(["x1", "y1"]);
    expect([...ascGraph.neighbors("x1")].sort()).toEqual(["as", "x2"]);
    expect(TreeGraph.build(makeNodes(asc), id("main-start")).has("as")).toBe(false);
    const result = await optimizeTree({
      graph: ascGraph,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator({ stats: { x1: { dmg: 5 }, x2: { dmg: 60 }, y1: { dmg: 1 } } }),
      config,
    });
    expect([...result.allocated].sort()).toEqual(["x1", "x2"]);
  });

  it("rejects an ascendancy start that is missing or belongs to the main tree", () => {
    const shape: FixtureNode[] = [
      { id: "m1", edges: ["as"], classStart: true },
      { id: "as", edges: ["x1"], ascendancy: true },
      { id: "x1", ascendancy: true },
    ];
    const asc = (ascendancyId: string, start: string) => () =>
      TreeGraph.buildAscendancy(makeNodes(shape), ascendancyId as never, id(start));
    expect(asc("other-asc", "as")).toThrow(OptimizerError);
    expect(asc("fixture-asc", "m1")).toThrow(OptimizerError);
    expect(asc("fixture-asc", "none")).toThrow(OptimizerError);
  });

  it("offers an ascendancy node with unlockedBy only when its unlocking nodes are available", () => {
    const shape: FixtureNode[] = [
      { id: "as", edges: ["x1", "x2"], ascendancy: true },
      { id: "x1", ascendancy: true },
      { id: "x2", ascendancy: true, unlockedBy: ["x1"] },
    ];
    const build = (available: string[]) =>
      TreeGraph.buildAscendancy(
        makeNodes(shape),
        "fixture-asc" as never,
        id("as"),
        new Set(available),
      );
    expect(build([]).has("x2")).toBe(false);
    expect(build(["x1"]).has("x2")).toBe(true);
  });

  it("holds a metric to another metric measured in the same evaluation", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1 }, floorsFromMetrics: { Res: "Life" } },
      evaluator,
      config,
    });
    expect(result.feasible).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      metric: "Res",
      required: result.metrics["Life"],
      actual: result.metrics["Res"],
    });
    const met = await optimizeTree({
      graph,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1 }, floorsFromMetrics: { Dps: "Life" } },
      evaluator,
      config,
    });
    expect(met.feasible).toBe(true);
  });

  it("swaps a weak node for a better one when the budget is full", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [id("b1"), id("b2")],
      budget: 2,
      objective: { weights: { Dps: 1, Life: 0.01 } },
      evaluator,
      config: { ...config, maxPathCost: 1 },
    });
    // The life branch is replaced step by step by damage nodes where it pays off.
    expect(result.removed.length).toBeGreaterThan(0);
    expect(result.score).toBeGreaterThan(0);
  });

  it("honors required, forbidden and locked nodes", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [id("b1")],
      budget: 4,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
      requiredNodeIds: [id("c2")],
      forbiddenNodeIds: [id("a3")],
      lockedNodeIds: [id("b1")],
    });
    expect(result.allocated).toEqual(expect.arrayContaining(["b1", "c1", "c2"]));
    expect(result.allocated).not.toContain("a3");
  });

  it("uses node power as prior and needs fewer evaluations", async () => {
    const plain = new FakeEvaluator(model);
    const powered = new FakeEvaluator(model, { withNodePower: true });
    const run = (evaluator: FakeEvaluator) =>
      optimizeTree({
        graph,
        allocated: [],
        budget: 3,
        objective: { weights: { Dps: 1 } },
        evaluator,
        config,
      });
    const a = await run(plain);
    const b = await run(powered);
    expect(b.priorSource).toBe("nodePower");
    expect(powered.nodePowerCalls).toBe(1);
    // an absent priority list stays absent (full sweep), it is never turned into []
    expect(powered.nodePowerCandidates).toEqual([undefined]);
    expect(b.allocated.slice().sort()).toEqual(a.allocated.slice().sort());
    expect(b.evaluations).toBeLessThanOrEqual(a.evaluations);
  });

  it("leaves already allocated priority nodes out of the node power request", async () => {
    // PoB rejects a node power candidate that is already allocated (warm start of a later round).
    const seen: string[][] = [];
    const powered = new FakeEvaluator(model, { withNodePower: true });
    const inner = powered.nodePower;
    powered.nodePower = (base, candidates, metrics) => {
      const asked = [...(candidates ?? [])];
      seen.push(asked);
      const clash = asked.find((c) => base.includes(c));
      if (clash !== undefined) return Promise.reject(new Error(`Passive is allocated: ${clash}`));
      return inner?.(base, candidates, metrics) ?? Promise.resolve(undefined);
    };
    const result = await optimizeTree({
      graph,
      allocated: [id("b1")],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: powered,
      config,
      priorityNodeIds: [id("b1"), id("c1")],
    });
    expect(seen).toEqual([["c1"]]);
    expect(result.priorSource).toBe("nodePower");
  });

  it("skips node power when every priority node is already allocated", async () => {
    const powered = new FakeEvaluator(model, { withNodePower: true });
    const result = await optimizeTree({
      graph,
      allocated: [id("b1")],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: powered,
      config,
      priorityNodeIds: [id("b1")],
    });
    expect(powered.nodePowerCalls).toBe(0);
    expect(result.priorSource).toBe("exploration");
  });

  it("does not ask for node power when the priority list is empty", async () => {
    const powered = new FakeEvaluator(model, { withNodePower: true });
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: powered,
      config,
      priorityNodeIds: [],
    });
    expect(powered.nodePowerCalls).toBe(0);
    expect(result.priorSource).toBe("exploration");
  });

  describe("priority nodes are filtered before the node power measurement", () => {
    const run = (extra: {
      allocated?: PassiveNodeId[];
      required?: PassiveNodeId[];
      forbidden?: PassiveNodeId[];
      priority: PassiveNodeId[];
    }) => {
      const evaluator = new FakeEvaluator(model, { withNodePower: true });
      const result = optimizeTree({
        graph,
        allocated: extra.allocated ?? [],
        budget: 3,
        objective: { weights: { Dps: 1 } },
        evaluator,
        config,
        priorityNodeIds: extra.priority,
        ...(extra.required === undefined ? {} : { requiredNodeIds: extra.required }),
        ...(extra.forbidden === undefined ? {} : { forbiddenNodeIds: extra.forbidden }),
      });
      return { evaluator, result };
    };

    it("drops priority nodes that are already allocated (warm start)", async () => {
      const { evaluator, result } = run({
        allocated: [id("a1"), id("a2")],
        priority: [id("a2"), id("a3"), id("b1")],
      });
      await expect(result).resolves.toMatchObject({ priorSource: "nodePower" });
      expect(evaluator.nodePowerCandidates).toEqual([["a3", "b1"]]);
    });

    it("drops priority nodes that a required path allocates", async () => {
      const { evaluator, result } = run({
        required: [id("b2")],
        priority: [id("b1"), id("b2"), id("a1")],
      });
      await result;
      expect(evaluator.nodePowerCandidates).toEqual([["a1"]]);
    });

    it("drops duplicates and forbidden priority nodes", async () => {
      const { evaluator, result } = run({
        forbidden: [id("c1")],
        priority: [id("a1"), id("c1"), id("a1"), id("b1")],
      });
      await result;
      expect(evaluator.nodePowerCandidates).toEqual([["a1", "b1"]]);
    });

    it("drops priority nodes that cannot be reached any more", async () => {
      // a1 is forbidden, so a2 and a3 are cut off from the class start
      const { evaluator, result } = run({
        forbidden: [id("a1")],
        priority: [id("a3"), id("a2"), id("b1")],
      });
      await result;
      expect(evaluator.nodePowerCandidates).toEqual([["b1"]]);
    });

    it("measures nothing, and does not sweep, when no priority node is left", async () => {
      const { evaluator, result } = run({
        allocated: [id("a1")],
        priority: [id("a1")],
      });
      await expect(result).resolves.toMatchObject({ priorSource: "exploration" });
      expect(evaluator.nodePowerCalls).toBe(0);
    });
  });

  it("skips states the engine cannot calculate and reports them", async () => {
    const evaluator = new FakeEvaluator({
      ...model,
      failWhen: (state) => state.includes("a3"),
    });
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
    });
    expect(result.allocated).not.toContain("a3");
    expect(result.failedEvaluationCount).toBeGreaterThan(0);
    expect(result.failedEvaluations[0]?.error.kind).toBe("calc_failed");
  });

  it("fails loudly when the start state cannot be calculated", async () => {
    const evaluator = new FakeEvaluator({ ...model, failWhen: () => true });
    await expect(
      optimizeTree({
        graph,
        allocated: [],
        budget: 3,
        objective: { weights: { Dps: 1 } },
        evaluator,
        config,
      }),
    ).rejects.toMatchObject({ kind: "base_failed" });
  });

  it("treats a missing metric as a failure, not as zero", async () => {
    const evaluator = new FakeEvaluator(model);
    await expect(
      optimizeTree({
        graph,
        allocated: [],
        budget: 3,
        objective: { weights: { Unknown: 1 } },
        evaluator,
        config,
      }),
    ).rejects.toMatchObject({ kind: "base_failed" });
  });

  it("wraps an unusable engine with the cause", async () => {
    const cause = new Error("pool down");
    const evaluator = {
      evaluate: () => Promise.reject(cause),
    };
    const error = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OptimizerError);
    expect((error as OptimizerError).kind).toBe("evaluator_failed");
    expect((error as OptimizerError).cause).toBe(cause);
  });

  it("stops at the evaluation budget and says so", async () => {
    const evaluator = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 7,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config: { ...config, maxEvaluations: 3 },
    });
    expect(result.evaluations).toBeLessThanOrEqual(3);
    expect(result.stoppedBy).toBe("evaluation_budget");
    expect(result.unspent).toBeGreaterThan(0);
  });

  it("rejects invalid input", async () => {
    const base = {
      graph,
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config,
    };
    await expect(optimizeTree({ ...base, allocated: [id("a2")] })).rejects.toMatchObject({
      kind: "invalid_input",
    });
    await expect(optimizeTree({ ...base, allocated: [id("asc1")] })).rejects.toMatchObject({
      kind: "invalid_input",
    });
    await expect(optimizeTree({ ...base, allocated: [], budget: -1 })).rejects.toMatchObject({
      kind: "invalid_input",
    });
    await expect(
      optimizeTree({ ...base, allocated: [], requiredNodeIds: [id("a3")], budget: 2 }),
    ).rejects.toMatchObject({ kind: "infeasible" });
    await expect(
      optimizeTree({ ...base, allocated: [], objective: { weights: {} } }),
    ).rejects.toMatchObject({ kind: "invalid_input" });
  });

  it("is deterministic", async () => {
    const run = () =>
      optimizeTree({
        graph,
        allocated: [],
        budget: 5,
        objective: { weights: { Dps: 1, Life: 0.5 } },
        evaluator: new FakeEvaluator(model),
        config,
      });
    expect(await run()).toEqual(await run());
  });

  it("reaches the brute-force optimum on a tree with synergy", async () => {
    const synergyModel: FakeModel = {
      stats: { a1: { dmg: 10 }, a2: { dmg: 10 }, b1: { dmg: 12 }, b2: { dmg: 12 }, c1: { dmg: 1 } },
      synergy: [{ a: "a2", b: "b2", mult: 2 }],
    };
    const g = graphOf([
      { id: "start", edges: ["a1", "b1", "c1"], classStart: true },
      { id: "a1", edges: ["a2"] },
      { id: "a2" },
      { id: "b1", edges: ["b2"] },
      { id: "b2" },
      { id: "c1" },
    ]);
    const evaluator = new FakeEvaluator(synergyModel);
    const result = await optimizeTree({
      graph: g,
      allocated: [],
      budget: 4,
      objective: { weights: { Dps: 1 } },
      evaluator,
      config,
    });
    // Brute force over all node subsets of size 4 that stay connected.
    const ids = ["a1", "a2", "b1", "b2", "c1"];
    let best = 0;
    for (let mask = 0; mask < 1 << ids.length; mask++) {
      const subset = ids.filter((_, i) => mask & (1 << i));
      if (subset.length !== 4 || !g.isConnected(new Set(subset))) continue;
      const dps = (await evaluator.evaluate([subset], ["Dps"]))[0];
      if (dps?.ok) best = Math.max(best, dps.metrics["Dps"] as number);
    }
    expect(result.metrics["Dps"]).toBe(best);
  });
});

describe("optimizeTree robustness", () => {
  it("does not get stuck on targets the engine cannot calculate", async () => {
    // The nearest nodes all fail; farther valid ones must still be found.
    const evaluator = new FakeEvaluator(model);
    const failing = new Set(["a1", "b1"]);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1, Life: 1, Res: 1 } },
      evaluator: {
        evaluate: (states, metrics) =>
          evaluator
            .evaluate(states, metrics)
            .then((out) =>
              out.map((o, i) =>
                (states[i] ?? []).length === 1 && failing.has(states[i]?.[0] ?? "")
                  ? { ok: false as const, error: { kind: "calc_failed" } }
                  : o,
              ),
            ),
      },
      config: { ...config, candidatesPerRound: 2, explorationShare: 1 },
    });
    expect(result.allocated).toEqual(["c1", "c2"]);
    expect(result.failedEvaluationCount).toBe(2);
  });

  it("flags a run cut short by the evaluation budget", async () => {
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 3,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(model),
      config: { ...config, maxEvaluations: 2 },
    });
    expect(result.truncated).toBe(true);
    expect(result.stoppedBy).toBe("evaluation_budget");
  });

  it("survives a transient engine failure and still allocates", async () => {
    let calls = 0;
    const inner = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 1,
      objective: { weights: { Dps: 1 } },
      evaluator: {
        evaluate: (states, metrics) =>
          inner.evaluate(states, metrics).then((out) =>
            out.map((o, i) => {
              if (states[i]?.[0] === "a1" && ++calls === 1) {
                return { ok: false as const, error: { kind: "timeout" } };
              }
              return o;
            }),
          ),
      },
      config: { ...config, candidatesPerRound: 1, explorationShare: 1 },
    });
    expect(result.failedEvaluationCount).toBeGreaterThanOrEqual(1);
    expect(result.allocated.length).toBe(1);
  });

  it("takes the numbers of the confirming calculation", async () => {
    const inner = new FakeEvaluator(model);
    const result = await optimizeTree({
      graph,
      allocated: [],
      budget: 1,
      objective: { weights: { Dps: 1 } },
      evaluator: {
        evaluate: (s, m) => inner.evaluate(s, m),
        confirm: () =>
          Promise.resolve({ ok: true as const, metrics: { Dps: 999 }, calcId: "confirmed" }),
      },
      config,
    });
    expect(result.confirmed).toBe(true);
    expect(result.calcId).toBe("confirmed");
    expect(result.metrics["Dps"]).toBe(999);
  });

  it("rejects the class start as required node", async () => {
    await expect(
      optimizeTree({
        graph,
        allocated: [],
        budget: 3,
        objective: { weights: { Dps: 1 } },
        evaluator: new FakeEvaluator(model),
        config,
        requiredNodeIds: [id("start")],
      }),
    ).rejects.toMatchObject({ kind: "invalid_input" });
  });

  describe("base hint and allocation order", () => {
    /** Records what the search asks for; every state must be allocatable node by node. */
    class RecordingEvaluator extends FakeEvaluator {
      readonly asked: { states: (readonly string[])[]; base: readonly string[] | undefined }[] = [];
      closed = 0;
      unordered: (readonly string[])[] = [];
      constructor(
        model: FakeModel,
        private readonly g: TreeGraph,
      ) {
        super(model);
      }
      override evaluate(
        states: readonly (readonly string[])[],
        metrics: readonly string[],
        options?: { base?: readonly string[] },
      ): ReturnType<FakeEvaluator["evaluate"]> {
        // the search grows its order in place later: keep a copy
        this.asked.push({
          states: states.map((st) => [...st]),
          base: options?.base === undefined ? undefined : [...options.base],
        });
        for (const state of states) {
          const placed = new Set([this.g.start]);
          for (const node of state) {
            if (!this.g.neighbors(node).some((n) => placed.has(n))) this.unordered.push(state);
            placed.add(node);
          }
        }
        return super.evaluate(states, metrics);
      }
      close = (): Promise<void> => {
        this.closed += 1;
        return Promise.resolve();
      };
    }

    it("hands every batch the search's tree as base and closes the evaluator once", async () => {
      const evaluator = new RecordingEvaluator(model, graph);
      await optimizeTree({
        graph,
        allocated: [id("b1"), id("b2")],
        budget: 4,
        objective: { weights: { Dps: 1, Life: 0.01 } },
        evaluator,
        config,
      });
      expect(evaluator.asked.length).toBeGreaterThan(2);
      for (const { states, base } of evaluator.asked) {
        expect(base).toBeDefined();
        const baseSet = new Set(base);
        for (const state of states) {
          // a candidate is the base plus a path or the base with one node swapped; the branch
          // exchange also measures the base without one branch (a leaf and the nodes before it)
          const removed = [...baseSet].filter((n) => !state.includes(n));
          const added = state.filter((n) => !baseSet.has(n));
          if (added.length === 0 && removed.length > 1) {
            expect(removed.length).toBeLessThanOrEqual(config.maxPathCost);
            expect(graph.isConnected(new Set(state))).toBe(true);
          } else {
            expect(removed.length).toBeLessThanOrEqual(1);
          }
        }
      }
      expect(evaluator.closed).toBe(1);
      expect(evaluator.unordered).toEqual([]);
    });

    it("closes the evaluator when the search fails", async () => {
      const evaluator = new RecordingEvaluator(
        { ...model, failWhen: (state) => state.length === 0 },
        graph,
      );
      await expect(
        optimizeTree({
          graph,
          allocated: [],
          budget: 2,
          objective: { weights: { Dps: 1 } },
          evaluator,
          config,
        }),
      ).rejects.toThrow(OptimizerError);
      expect(evaluator.closed).toBe(1);
    });

    /*
     * start - p - q - r
     *   |           |
     *   s --------- t
     * Swapping out q leaves r without a neighbor before it in [p, r, s, t]; PoB would allocate
     * its own path to r. The swap state must come in an order PoB can allocate.
     */
    const loopNodes: FixtureNode[] = [
      { id: "start", edges: ["p", "s"], classStart: true },
      { id: "p", edges: ["q"] },
      { id: "q", edges: ["r"] },
      { id: "r", edges: ["t"] },
      { id: "s", edges: ["t"] },
      { id: "t" },
      { id: "u", edges: ["p"] },
    ];
    const loop = graphOf(loopNodes);

    it("orders nodes so PoB can allocate them one by one, keeping the order where it works", () => {
      expect(loop.allocationOrder(["p", "r", "s", "t"])).toEqual(["p", "s", "t", "r"]);
      expect(loop.allocationOrder(["p", "q", "r"])).toEqual(["p", "q", "r"]);
      // nodes that never connect stay at the end instead of being dropped
      expect(loop.allocationOrder(["r", "p"])).toEqual(["p", "r"]);
      expect(loop.allocationOrder(["t"])).toEqual(["t"]);
    });

    it("measures refine swaps in an order PoB can allocate", async () => {
      const evaluator = new RecordingEvaluator(
        {
          stats: {
            p: { dmg: 1 },
            q: { dmg: 1 },
            r: { dmg: 1 },
            s: { dmg: 1 },
            t: { dmg: 1 },
            u: { dmg: 50 },
          },
        },
        loop,
      );
      const result = await optimizeTree({
        graph: loop,
        allocated: [id("p"), id("q"), id("r"), id("s"), id("t")],
        budget: 5,
        objective: { weights: { Dps: 1 } },
        evaluator,
        config: { ...config, maxPathCost: 1 },
      });
      expect(result.allocated).toContain("u");
      expect(evaluator.unordered).toEqual([]);
    });
  });
});

describe("branch exchange", () => {
  /*
   * start - b1 - b2        (cheap damage, best per point at every greedy step)
   *   |
   *   a1 - a2 - a3 - a4    (payoff at a4, four points away)
   * With 4 points, greedy growth takes b1 and b2 first and can no longer reach a4; a single-node
   * swap cannot move two points either. Exchanging the branch b1-b2 for a3-a4 can.
   */
  const branchNodes: FixtureNode[] = [
    { id: "start", edges: ["a1", "b1"], classStart: true },
    { id: "a1", edges: ["a2"] },
    { id: "a2", edges: ["a3"] },
    { id: "a3", edges: ["a4"] },
    { id: "a4" },
    { id: "b1", edges: ["b2"] },
    { id: "b2" },
  ];
  const branchGraph = graphOf(branchNodes);
  const branchModel: FakeModel = {
    stats: {
      a1: { dmg: 1 },
      a2: { dmg: 1 },
      a3: { dmg: 1 },
      a4: { dmg: 60 },
      b1: { dmg: 16 },
      b2: { dmg: 16 },
    },
  };
  const exchange = { maxRounds: 5, maxBranches: 48, regrowsPerRound: 4 };
  const run = (
    cfg: typeof config,
    extra: Partial<Parameters<typeof optimizeTree>[0]> = {},
  ): ReturnType<typeof optimizeTree> =>
    optimizeTree({
      graph: branchGraph,
      allocated: [],
      budget: 4,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator(branchModel),
      config: cfg,
      ...extra,
    });

  it("without it, greedy growth and single swaps stay at the worse tree", async () => {
    const withoutExchange = { ...config };
    delete withoutExchange.exchange;
    const result = await run(withoutExchange);
    expect(new Set(result.allocated)).toEqual(new Set(["b1", "b2", "a1", "a2"]));
    expect(result.exchangeStoppedBy).toBe("off");
    expect(result.exchanged).toBe(0);
  });

  it("moves a whole branch when that scores higher, by measured values only", async () => {
    const result = await run({ ...config, exchange });
    expect(new Set(result.allocated)).toEqual(new Set(["a1", "a2", "a3", "a4"]));
    expect(result.metrics["Dps"]).toBe(163);
    expect(result.exchanged).toBe(1);
    expect(result.exchangeStoppedBy).toBe("converged");
    expect(result.unspent).toBe(0);
    expect(branchGraph.isConnected(new Set(result.allocated))).toBe(true);
  });

  it("never takes away a locked node", async () => {
    const result = await run(
      { ...config, exchange },
      { allocated: [id("b1"), id("b2")], lockedNodeIds: [id("b1")] },
    );
    expect(result.allocated).toContain("b1");
    expect(result.allocated).toHaveLength(4);
  });

  it("is switched off with zero rounds and never lowers the score", async () => {
    const off = await run({ ...config, exchange: { ...exchange, maxRounds: 0 } });
    expect(off.exchanged).toBe(0);
    expect(off.exchangeStoppedBy).toBe("off");
    const on = await run({ ...config, exchange });
    expect(on.score).toBeGreaterThanOrEqual(off.score);
  });

  it("keeps all points spent when spendAllPoints is on", async () => {
    // start - p (+10) and start - n (-5): removing n scores higher, but leaves a point unspent
    const small = graphOf([
      { id: "start", edges: ["p", "n"], classStart: true },
      { id: "p" },
      { id: "n" },
    ]);
    const result = await optimizeTree({
      graph: small,
      allocated: [],
      budget: 2,
      objective: { weights: { Dps: 1 } },
      evaluator: new FakeEvaluator({ stats: { p: { dmg: 10 }, n: { dmg: -5 } } }),
      config: { ...config, spendAllPoints: true, exchange },
    });
    expect(new Set(result.allocated)).toEqual(new Set(["p", "n"]));
    expect(result.unspent).toBe(0);
    expect(result.exchanged).toBe(0);
  });

  it("reports the evaluation budget and keeps a full tree when it runs out", async () => {
    const free = await run({ ...config, exchange });
    const reasons = new Set<string>();
    for (let max = 1; max < free.evaluations; max++) {
      let result;
      try {
        result = await run({ ...config, exchange, maxEvaluations: max });
      } catch (error) {
        // too few evaluations for the start or the growth is a visible error, never a tree
        expect(error).toBeInstanceOf(OptimizerError);
        continue;
      }
      expect(result.evaluations).toBeLessThanOrEqual(max);
      expect(branchGraph.isConnected(new Set(result.allocated))).toBe(true);
      if (result.exchanged > 0) expect(result.unspent).toBe(0);
      if (result.exchangeStoppedBy === "evaluation_budget") expect(result.truncated).toBe(true);
      reasons.add(result.exchangeStoppedBy);
    }
    expect(reasons).toContain("evaluation_budget");
  });
});
