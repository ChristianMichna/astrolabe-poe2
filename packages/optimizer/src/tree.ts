import type { PassiveNodeId } from "@astrolabe/contracts";
import type { OptimizerConfig } from "./config.ts";
import { OptimizerError } from "./errors.ts";
import { Evaluations } from "./evaluations.ts";
import type { TreeGraph } from "./graph.ts";
import { objectiveMetrics, Scorer } from "./score.ts";
import { TreeSearch } from "./search.ts";
import type { Objective, StopReason, TreeEvaluator, TreeOptimizeResult } from "./types.ts";

export interface TreeOptimizeInput {
  graph: TreeGraph;
  /** Current main-tree allocation, class start and ascendancy nodes excluded. */
  allocated: readonly PassiveNodeId[];
  /** Points the main tree may use in total (allocated nodes count). */
  budget: number;
  objective: Objective;
  evaluator: TreeEvaluator;
  config: OptimizerConfig;
  /** Must be allocated in the result (paths to them are added first). */
  requiredNodeIds?: readonly PassiveNodeId[];
  /** Must not be allocated. */
  forbiddenNodeIds?: readonly PassiveNodeId[];
  /** Currently allocated nodes that may not be removed. */
  lockedNodeIds?: readonly PassiveNodeId[];
  /** Nodes to measure first (e.g. SkillProfile.relevantNodes). */
  priorityNodeIds?: readonly PassiveNodeId[];
  signal?: AbortSignal;
  /** Reports every answered batch with the number of evaluations used so far. */
  onProgress?: (evaluations: number) => void;
}

function requireKnown(graph: TreeGraph, ids: readonly string[], what: string): void {
  const unknown = ids.filter((id) => !graph.has(id));
  if (unknown.length > 0) {
    throw new OptimizerError(
      "invalid_input",
      `${what} not in the main tree: ${unknown.slice(0, 5).join(", ")}`,
    );
  }
}

/**
 * Finds the allocation within `budget` that maximizes the objective: greedy
 * growth by measured gain per point, then single-node swaps and branch exchanges. Every value is
 * measured by the evaluator; the result is feasible only if all floors hold.
 */
export async function optimizeTree(input: TreeOptimizeInput): Promise<TreeOptimizeResult> {
  try {
    return await optimizeTreeSearch(input);
  } finally {
    // what the evaluator built for this search is not needed anymore, also after a failure
    await input.evaluator.close?.();
  }
}

async function optimizeTreeSearch(input: TreeOptimizeInput): Promise<TreeOptimizeResult> {
  const { graph, config, objective, evaluator } = input;
  const allocated = input.allocated.map(String);
  const required = (input.requiredNodeIds ?? []).map(String);
  const forbidden = new Set((input.forbiddenNodeIds ?? []).map(String));
  const locked = new Set((input.lockedNodeIds ?? []).map(String));

  if (!Number.isInteger(input.budget) || input.budget < 0) {
    throw new OptimizerError("invalid_input", "budget must be a non-negative integer");
  }
  if (new Set(allocated).size !== allocated.length) {
    throw new OptimizerError("invalid_input", "allocated contains duplicate nodes");
  }
  requireKnown(graph, allocated, "Allocated nodes");
  requireKnown(graph, required, "Required nodes");
  if (required.includes(graph.start) || locked.has(graph.start)) {
    throw new OptimizerError("invalid_input", "The class start node is implicit");
  }
  if (allocated.includes(graph.start)) {
    throw new OptimizerError(
      "invalid_input",
      "The class start node is implicit, do not allocate it",
    );
  }
  if (!graph.isConnected(new Set(allocated))) {
    throw new OptimizerError("invalid_input", "The allocation is not connected to the class start");
  }
  if (allocated.length > input.budget) {
    throw new OptimizerError("infeasible", "More nodes allocated than the budget allows");
  }
  for (const id of [...allocated, ...required]) {
    if (forbidden.has(id)) throw new OptimizerError("invalid_input", `Node ${id} is forbidden`);
  }
  for (const id of locked) {
    if (!allocated.includes(id)) {
      throw new OptimizerError("invalid_input", `Locked node ${id} is not allocated`);
    }
  }

  const metrics = objectiveMetrics(objective);
  if (metrics.length === 0) {
    throw new OptimizerError("invalid_input", "The objective has no weights or floors");
  }
  const evals = new Evaluations(
    evaluator,
    metrics,
    config.maxEvaluations,
    input.signal,
    input.onProgress,
  );

  const [baseOutcome] = await evals.evaluate([allocated], allocated);
  if (!baseOutcome?.ok) {
    throw new OptimizerError(
      "base_failed",
      `The starting state could not be calculated: ${baseOutcome?.error.kind ?? "no evaluation budget"}`,
    );
  }
  const baseMetrics = baseOutcome.metrics;
  const scorer = new Scorer(objective, baseMetrics, config.floorPenalty);

  const lockedAll = new Set([...locked, ...required]);
  const search = new TreeSearch(
    graph,
    evals,
    scorer,
    config,
    {
      blocked: forbidden,
      locked: lockedAll,
      priority: new Set((input.priorityNodeIds ?? []).map(String)),
    },
    allocated,
  );

  // Required nodes first: their paths are part of the plan before anything is optimized.
  for (const id of required) {
    if (search.nodes.has(id)) continue;
    const reached = graph.search(new Set([graph.start, ...search.order]), forbidden, graph.size);
    if (!reached.has(id)) {
      throw new OptimizerError("infeasible", `Required node ${id} cannot be reached`);
    }
    const path = graph.pathTo(id, reached);
    search.order.push(...path);
    for (const node of path) lockedAll.add(node);
  }
  if (search.order.length > input.budget) {
    throw new OptimizerError("infeasible", "The required nodes need more points than the budget");
  }

  let priorSource: TreeOptimizeResult["priorSource"] = "exploration";
  const nodePowerFn = evaluator.nodePower?.bind(evaluator);
  // The engine rejects a candidate that is allocated, listed twice or cannot be connected, so the
  // priority list is reduced to nodes that can still be added. An absent list asks for the full
  // sweep (about half an hour); a list that ends up empty (or was empty) measures nothing in
  // advance and the search explores instead. It never turns into a sweep.
  let candidates: PassiveNodeId[] | undefined;
  if (input.priorityNodeIds !== undefined) {
    const reachable = graph.search(new Set([graph.start, ...search.order]), forbidden, graph.size);
    const taken = new Set(search.order);
    const seen = new Set<string>();
    candidates = [];
    for (const nodeId of input.priorityNodeIds) {
      const key = String(nodeId);
      if (seen.has(key)) continue;
      seen.add(key);
      if (taken.has(key) || forbidden.has(key) || !reachable.has(key)) continue;
      candidates.push(nodeId);
    }
  }
  if (nodePowerFn !== undefined && candidates?.length !== 0) {
    let power;
    try {
      power = await nodePowerFn(search.order as PassiveNodeId[], candidates, metrics);
    } catch (cause) {
      throw new OptimizerError("evaluator_failed", "Node power measurement failed", { cause });
    }
    if (power !== undefined) {
      for (const entry of power) {
        if (forbidden.has(entry.nodeId) || entry.pathCost <= 0) continue;
        // An entry without a weighted metric says nothing; never read it as zero gain.
        if (Object.keys(objective.weights).some((m) => !Number.isFinite(entry.deltas[m]))) continue;
        search.priors.set(entry.nodeId, {
          gain: scorer.deltaScore(entry.deltas),
          cost: entry.pathCost,
        });
      }
    }
  }

  if (search.priors.size > 0) priorSource = "nodePower";
  const stoppedBy: StopReason = await search.grow(input.budget, {
    spendAll: config.spendAllPoints,
  });
  let refineStoppedBy = await search.refine();
  const exchange = await search.exchange(input.budget, config.spendAllPoints);
  // an exchange moves whole branches; single swaps can find more on the new tree
  if (exchange.exchanged > 0) refineStoppedBy = await search.refine();

  const scored = await search.score(search.order);
  if (scored === undefined) {
    throw new OptimizerError("evaluator_failed", "The final state could not be calculated");
  }
  let final = scored;
  let confirmed = false;
  if (evaluator.confirm !== undefined) {
    let outcome;
    try {
      outcome = await evaluator.confirm(search.order as PassiveNodeId[], metrics);
    } catch (cause) {
      throw new OptimizerError("evaluator_failed", "Confirming the result failed", { cause });
    }
    if (!outcome.ok) {
      throw new OptimizerError(
        "evaluator_failed",
        `The result could not be confirmed: ${outcome.error.kind}`,
      );
    }
    final = { score: scorer.score(outcome.metrics), outcome };
    confirmed = true;
  }
  const initial = new Set(allocated);
  const kept = new Set(search.order);
  const violations = scorer.violations(final.outcome.metrics);
  return {
    allocated: search.order as PassiveNodeId[],
    added: search.order.filter((id) => !initial.has(id)) as PassiveNodeId[],
    removed: allocated.filter((id) => !kept.has(id)) as PassiveNodeId[],
    budget: input.budget,
    unspent: input.budget - search.order.length,
    baseMetrics,
    metrics: final.outcome.metrics,
    calcId: final.outcome.calcId,
    score: final.score,
    violations,
    feasible: violations.length === 0,
    stoppedBy,
    refineStoppedBy,
    exchangeStoppedBy: exchange.stoppedBy,
    exchanged: exchange.exchanged,
    truncated: evals.truncated,
    confirmed,
    priorSource,
    evaluations: evals.evaluations,
    failedEvaluations: evals.failures,
    failedEvaluationCount: evals.failedCount,
  };
}
