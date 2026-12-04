import { describe, expect, it } from "vitest";
import { PassiveNode, type PassiveNodeId } from "@astrolabe/contracts";
import { TreeGraph } from "@astrolabe/optimizer";
import { planRespec, removable } from "../src/review/respec-steps.js";

/* Invented passives and values: the test checks the order of the steps, not the game. */

function graphOf(edges: readonly (readonly [string, string])[]): TreeGraph {
  const ids = new Set<string>(["start"]);
  for (const [a, b] of edges) {
    ids.add(a);
    ids.add(b);
  }
  const nodes = [...ids].map((id, i) =>
    PassiveNode.parse({
      id,
      name: `node ${id}`,
      kind: "fixture-kind",
      stats: [],
      position: { groupId: "g", orbit: 0, orbitIndex: i },
      connections: edges.flatMap(([a, b]) => (a === id ? [b] : [])),
      classStartFor: id === "start" ? ["fixture-class"] : [],
    }),
  );
  return TreeGraph.build(nodes, "start" as PassiveNodeId);
}

const set = (...ids: string[]) => new Set(ids);
const valueScorer = (values: Record<string, number>) => (trees: readonly ReadonlySet<string>[]) =>
  Promise.resolve(trees.map((t) => [...t].reduce((sum, id) => sum + (values[id] ?? 0), 0)));

describe("planRespec", () => {
  const graph = graphOf([
    ["start", "a"],
    ["a", "b"],
    ["b", "c"],
    ["start", "x"],
    ["x", "y"],
    ["start", "p"],
    ["p", "q"],
  ]);

  it("reaches the goal in steps that stay connected and never spend points it does not have", async () => {
    const plan = await planRespec({
      graph,
      current: set("a", "b", "c", "x", "y"),
      goal: set("a", "b", "p", "q"),
      unspent: 0,
      maxSteps: 10,
      score: valueScorer({ p: 5, q: 5, a: 1, b: 1, c: 2, x: 1, y: 1 }),
    });
    expect(plan.remaining).toBeUndefined();
    expect(plan.steps.length).toBeGreaterThan(1);
    let tree = set("a", "b", "c", "x", "y");
    let free = 0;
    for (const step of plan.steps) {
      free += step.remove.length - step.add.length;
      expect(free).toBeGreaterThanOrEqual(0);
      expect(step.pointsLeft).toBe(free);
      for (const id of step.remove) tree.delete(id);
      for (const id of step.add) tree.add(id);
      expect(graph.isConnected(tree)).toBe(true);
      expect(new Set(step.tree)).toEqual(tree);
      tree = new Set(tree);
    }
    expect([...tree].sort()).toEqual(["a", "b", "p", "q"]);
    // The first step takes the passives that score best and gives up what pays for them.
    expect(plan.steps[0]?.add).toEqual(["p", "q"]);
  });

  it("adds the replacement before giving up the passive the kept ones hang on", async () => {
    const hang = graphOf([
      ["start", "r"],
      ["r", "k"],
      ["start", "a"],
      ["a", "k"],
    ]);
    const plan = await planRespec({
      graph: hang,
      current: set("r", "k"),
      goal: set("a", "k"),
      unspent: 0,
      maxSteps: 5,
      score: valueScorer({ a: 1, k: 1, r: 1 }),
    });
    expect(plan.remaining).toBeUndefined();
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ add: ["a"], remove: ["r"] });
  });

  it("says what is left when the goal needs more points than the character has", async () => {
    const plan = await planRespec({
      graph,
      current: set("a"),
      goal: set("a", "b", "c"),
      unspent: 0,
      maxSteps: 5,
      score: valueScorer({}),
    });
    expect(plan.steps).toEqual([]);
    expect(plan.remaining?.add).toEqual(["b", "c"]);
    expect(plan.remaining?.reason).toContain("more unspent points");
  });

  it("takes the part of a long branch the points cover, nearest to the tree first", async () => {
    const plan = await planRespec({
      graph,
      current: set("a"),
      goal: set("a", "b", "c"),
      unspent: 1,
      maxSteps: 5,
      score: valueScorer({ b: 1, c: 1 }),
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ add: ["b"], remove: [], pointsLeft: 0 });
    expect(plan.remaining?.add).toEqual(["c"]);
  });

  it("uses unspent points for plain additions", async () => {
    const plan = await planRespec({
      graph,
      current: set("a"),
      goal: set("a", "b"),
      unspent: 1,
      maxSteps: 5,
      score: valueScorer({ b: 1 }),
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ add: ["b"], remove: [], pointsLeft: 0 });
  });

  it("skips a step Path of Building cannot calculate and says so when none is left", async () => {
    const plan = await planRespec({
      graph,
      current: set("a"),
      goal: set("a", "b"),
      unspent: 1,
      maxSteps: 5,
      score: (trees) => Promise.resolve(trees.map(() => undefined)),
    });
    expect(plan.steps).toEqual([]);
    expect(plan.remaining?.reason).toContain("could not calculate");
  });

  it("stops at the step limit and names the rest", async () => {
    const plan = await planRespec({
      graph,
      current: set("a", "b", "c"),
      goal: set("p", "q", "x", "y"),
      unspent: 0,
      maxSteps: 1,
      score: valueScorer({ p: 1, q: 1, x: 1, y: 1 }),
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.remaining?.reason).toContain("stops after 1 steps");
  });
});

describe("removable", () => {
  it("offers each passive together with the passives that hang on it, and only if all are given up", () => {
    const graph = graphOf([
      ["start", "a"],
      ["a", "b"],
    ]);
    expect(removable(graph, set("a", "b"), set("a", "b"))).toEqual(
      expect.arrayContaining([["b"], ["a", "b"]]),
    );
    expect(removable(graph, set("a", "b"), set("a"))).toEqual([]);
  });
});
