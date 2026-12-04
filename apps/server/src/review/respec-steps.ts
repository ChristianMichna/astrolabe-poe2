import type { TreeGraph } from "@astrolabe/optimizer";

/*
 * The order of a respec (F-18): from the tree a character has to the tree a guide stage has, in
 * steps the game accepts. After every step the tree is connected to the class start, and the
 * points never go below zero: a step takes at most the unspent points plus what it gives up.
 *
 * Which step comes next is Path of Building's call: every step that is possible now is measured
 * (`score`), the best one is taken. The module itself computes no game number.
 */

/** One step of the plan: what is given up, what is taken, and the tree after it. */
export interface PlannedStep {
  readonly remove: readonly string[];
  readonly add: readonly string[];
  readonly tree: ReadonlySet<string>;
  readonly pointsLeft: number;
}

export interface StepPlan {
  readonly steps: readonly PlannedStep[];
  /** What the steps leave undone, and why; undefined when the goal tree is reached. */
  readonly remaining:
    | {
        readonly remove: readonly string[];
        readonly add: readonly string[];
        readonly reason: string;
      }
    | undefined;
}

export interface StepInput {
  graph: TreeGraph;
  /** Passives of the character's main tree (without the class start). */
  current: ReadonlySet<string>;
  /** Passives of the goal tree (without the class start). */
  goal: ReadonlySet<string>;
  /** Points the character has not spent. */
  unspent: number;
  maxSteps: number;
  /**
   * Scores trees with Path of Building, higher is better; `undefined` for a tree PoB could not
   * calculate (that candidate is skipped). Called with many trees at once so the engine can run
   * them side by side.
   */
  score: (trees: readonly ReadonlySet<string>[]) => Promise<readonly (number | undefined)[]>;
  signal?: AbortSignal;
  /** Called after every candidate batch with the number of trees measured so far. */
  onMeasured?: (measured: number) => void;
}

/** Connected components of `ids` (adjacent through `graph`), each sorted, in a stable order. */
export function components(graph: TreeGraph, ids: ReadonlySet<string>): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const first of [...ids].sort()) {
    if (seen.has(first)) continue;
    const part: string[] = [];
    const stack = [first];
    seen.add(first);
    while (stack.length > 0) {
      const at = stack.pop() as string;
      part.push(at);
      for (const next of graph.neighbors(at)) {
        if (ids.has(next) && !seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    out.push(part.sort());
  }
  return out;
}

/** The nodes of `tree` still connected to the class start when `without` is taken out. */
function reachable(graph: TreeGraph, tree: ReadonlySet<string>, without: ReadonlySet<string>) {
  const seen = new Set<string>([graph.start]);
  const stack = [graph.start];
  while (stack.length > 0) {
    const at = stack.pop() as string;
    for (const next of graph.neighbors(at)) {
      if (tree.has(next) && !without.has(next) && !seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return seen;
}

/**
 * The sets of `giveUp` passives that can be unallocated from `tree` on their own: a passive and
 * every passive that hangs on it (loses its way to the start without it). A set that would take
 * a passive the player keeps with it is not an option.
 */
export function removable(
  graph: TreeGraph,
  tree: ReadonlySet<string>,
  giveUp: ReadonlySet<string>,
): string[][] {
  const options = new Map<string, string[]>();
  for (const node of [...giveUp].sort()) {
    const left = reachable(graph, tree, new Set([node]));
    const gone = [...tree].filter((id) => !left.has(id)).sort();
    if (gone.every((id) => giveUp.has(id))) options.set(gone.join(","), gone);
  }
  return [...options.values()];
}

/** Of the sets that pay for a step, the ones that do not contain another paying set. */
function smallest(paying: readonly string[][]): string[][] {
  return paying.filter(
    (a) => !paying.some((b) => b !== a && b.length < a.length && b.every((id) => a.includes(id))),
  );
}

const key = (tree: ReadonlySet<string>): string => [...tree].sort().join(",");
const without = (tree: ReadonlySet<string>, ids: readonly string[]): Set<string> => {
  const next = new Set(tree);
  for (const id of ids) next.delete(id);
  return next;
};

interface Candidate {
  remove: string[];
  add: string[];
  tree: Set<string>;
  pointsLeft: number;
}

/** Every step possible from `tree` now: add a connected group of goal passives, give some up to pay. */
function candidatesFrom(
  graph: TreeGraph,
  tree: ReadonlySet<string>,
  goal: ReadonlySet<string>,
  free: number,
): Candidate[] {
  const toAdd = new Set([...goal].filter((id) => !tree.has(id)));
  const toGive = new Set([...tree].filter((id) => !goal.has(id)));
  const out: Candidate[] = [];
  if (toAdd.size === 0) {
    // Only passives the goal does not have are left: giving one up is a plain refund.
    for (const gone of removable(graph, tree, toGive)) {
      out.push({
        remove: gone,
        add: [],
        tree: without(tree, gone),
        pointsLeft: free + gone.length,
      });
    }
    return out;
  }
  const attached = new Set<string>([graph.start, ...tree]);
  for (const group of components(graph, toAdd)) {
    // Only a group that touches the tree can be taken now.
    if (!group.some((id) => graph.neighbors(id).some((n) => attached.has(n)))) continue;
    const grown = new Set([...tree, ...group]);
    const options = removable(graph, grown, toGive);
    const pay = (give: readonly string[]) => free + give.length - group.length;
    if (pay([]) >= 0) {
      out.push({ remove: [], add: group, tree: grown, pointsLeft: pay([]) });
      continue;
    }
    const paying = options.filter((gone) => pay(gone) >= 0);
    // When no single set pays for the group, two sets together may.
    if (paying.length === 0) {
      for (const [i, a] of options.entries()) {
        for (const b of options.slice(i + 1)) {
          if (a.some((id) => b.includes(id)) || b.some((id) => a.includes(id))) continue;
          if (pay([...a, ...b]) >= 0) paying.push([...a, ...b].sort());
        }
      }
    }
    for (const gone of smallest(paying)) {
      out.push({ remove: gone, add: group, tree: without(grown, gone), pointsLeft: pay(gone) });
    }
    if (paying.length === 0) {
      // The whole group is out of reach now: take the part of it the points cover, nearest to the
      // tree first, and the rest in a later step.
      out.push(...partialCandidates(graph, tree, group, toGive, free, attached));
    }
  }
  return out;
}

/** Part of a group that is too big to pay for in one step: its first passives from the tree on. */
function partialCandidates(
  graph: TreeGraph,
  tree: ReadonlySet<string>,
  group: readonly string[],
  toGive: ReadonlySet<string>,
  free: number,
  attached: ReadonlySet<string>,
): Candidate[] {
  const inGroup = new Set(group);
  const order: string[] = [];
  const seen = new Set<string>();
  const queue = group.filter((id) => graph.neighbors(id).some((n) => attached.has(n))).sort();
  for (const id of queue) seen.add(id);
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at] as string;
    order.push(id);
    for (const next of graph.neighbors(id)) {
      if (inGroup.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  const out: Candidate[] = [];
  for (const gone of [[], ...removable(graph, tree, toGive)]) {
    const take = Math.min(order.length - 1, free + gone.length);
    if (take < 1) continue;
    const add = order.slice(0, take);
    const next = without(new Set([...tree, ...add]), gone);
    if (reachable(graph, next, new Set()).size !== next.size + 1) continue;
    out.push({ remove: gone, add, tree: next, pointsLeft: free + gone.length - take });
  }
  return out;
}

/**
 * Plans the steps from `current` to `goal`. Every round measures the steps possible now and
 * takes the best-scoring one; the order of its passives is the one the game can allocate.
 */
export async function planRespec(input: StepInput): Promise<StepPlan> {
  let tree: ReadonlySet<string> = new Set(input.current);
  let free = input.unspent;
  const steps: PlannedStep[] = [];
  const cache = new Map<string, number | undefined>();
  let measured = 0;
  const finish = (reason: string | undefined): StepPlan => ({
    steps,
    remaining:
      reason === undefined
        ? undefined
        : {
            remove: [...tree].filter((id) => !input.goal.has(id)).sort(),
            add: [...input.goal].filter((id) => !tree.has(id)).sort(),
            reason,
          },
  });

  for (;;) {
    input.signal?.throwIfAborted();
    const behind =
      [...tree].some((id) => !input.goal.has(id)) || [...input.goal].some((id) => !tree.has(id));
    if (!behind) return finish(undefined);
    if (steps.length >= input.maxSteps) {
      return finish(
        `The plan stops after ${String(input.maxSteps)} steps; run it again from the build after them.`,
      );
    }
    const options = candidatesFrom(input.graph, tree, input.goal, free);
    if (options.length === 0) {
      const needs = [...input.goal].filter((id) => !tree.has(id)).length;
      return finish(
        needs > 0
          ? "No further step is possible with the points available: the rest of the goal tree needs more unspent points, or passives that cannot be given up without cutting the tree off from the class start."
          : "No further step keeps the tree connected to the class start.",
      );
    }
    const fresh = options.filter((o) => !cache.has(key(o.tree)));
    if (fresh.length > 0) {
      const scores = await input.score(fresh.map((o) => o.tree));
      if (scores.length !== fresh.length) {
        throw new Error("The scorer answered for another number of trees than it was asked for.");
      }
      fresh.forEach((o, i) => cache.set(key(o.tree), scores[i]));
      measured += fresh.length;
      input.onMeasured?.(measured);
    }
    const scored = options.flatMap((o) => {
      const s = cache.get(key(o.tree));
      return s === undefined ? [] : [{ o, s }];
    });
    if (scored.length === 0) {
      return finish("Path of Building could not calculate any of the next steps.");
    }
    // The best score wins; among equals the smaller step.
    scored.sort(
      (a, b) =>
        b.s - a.s || a.o.remove.length + a.o.add.length - (b.o.remove.length + b.o.add.length),
    );
    const best = (scored[0] as (typeof scored)[number]).o;
    steps.push({
      remove: best.remove,
      add: input.graph.allocationOrder(best.add),
      tree: best.tree,
      pointsLeft: best.pointsLeft,
    });
    tree = best.tree;
    free = best.pointsLeft;
  }
}
