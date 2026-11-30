import { type OptimizerConfig } from "./config.ts";
import type { Evaluations } from "./evaluations.ts";
import type { TreeGraph } from "./graph.ts";
import type { Scorer } from "./score.ts";
import type { EvalSuccess, RefineStop, StopReason } from "./types.ts";

export interface SearchConstraints {
  /** Nodes that may never be allocated. */
  blocked: ReadonlySet<string>;
  /** Nodes that may not be removed. */
  locked: ReadonlySet<string>;
  /** Nodes valued first when nothing is measured yet. */
  priority: ReadonlySet<string>;
}

export interface Prior {
  /** Score gain of allocating the node with its path, as measured. */
  gain: number;
  cost: number;
}

interface Scored {
  score: number;
  outcome: EvalSuccess;
}

/** Greedy growth and swap refinement over a tree state; all values come from `Evaluations`. */
export class TreeSearch {
  /** Allocated main-tree nodes in allocation order (class start excluded). */
  order: string[];
  readonly priors = new Map<string, Prior>();
  /** Targets the engine could not calculate; not offered again. */
  private readonly failedTargets = new Set<string>();

  constructor(
    private readonly graph: TreeGraph,
    private readonly evals: Evaluations,
    private readonly scorer: Scorer,
    private readonly cfg: OptimizerConfig,
    private readonly constraints: SearchConstraints,
    initial: readonly string[],
  ) {
    this.order = [...initial];
  }

  get nodes(): ReadonlySet<string> {
    return new Set(this.order);
  }

  async score(state: readonly string[]): Promise<Scored | undefined> {
    const [outcome] = await this.evals.evaluate([state], state);
    if (!outcome?.ok) return undefined;
    return { score: this.scorer.score(outcome.metrics), outcome };
  }

  private sources(): Set<string> {
    return new Set([this.graph.start, ...this.order]);
  }

  private ratio(id: string): number | undefined {
    const prior = this.priors.get(id);
    return prior === undefined ? undefined : prior.gain / prior.cost;
  }

  /**
   * Allocates nodes until `budget` points are used. `eligible` limits which
   * nodes may be added (progression: only nodes of the target tree).
   */
  async grow(
    budget: number,
    options: {
      eligible?: ReadonlySet<string>;
      spendAll: boolean;
      /** Nodes not offered in this growth on top of the search's own blocked nodes. */
      blocked?: ReadonlySet<string>;
    },
  ): Promise<StopReason> {
    const blocked = new Set([...this.constraints.blocked, ...(options.blocked ?? [])]);
    if (options.eligible !== undefined) {
      for (const id of this.graph.ids()) if (!options.eligible.has(id)) blocked.add(id);
    }
    let current = await this.score(this.order);
    if (current === undefined) return this.failStop();
    while (this.order.length < budget) {
      const remaining = budget - this.order.length;
      const reached = this.graph.search(
        this.sources(),
        blocked,
        Math.min(remaining, this.cfg.maxPathCost),
      );
      if (reached.size === 0) {
        return options.eligible !== undefined && this.order.length >= options.eligible.size
          ? "target_complete"
          : "no_candidates";
      }
      const failedBefore = this.failedTargets.size;
      const targets = this.rank(reached);
      const paths = targets.map((t) => this.graph.pathTo(t, reached));
      const outcomes = await this.evals.evaluate(
        paths.map((p) => [...this.order, ...p]),
        this.order,
      );
      let best: { index: number; gain: number; ratio: number } | undefined;
      for (const [i, outcome] of outcomes.entries()) {
        if (!outcome) continue;
        if (!outcome.ok) {
          this.failedTargets.add(targets[i] as string);
          continue;
        }
        const gain = this.scorer.score(outcome.metrics) - current.score;
        const cost = (paths[i] as string[]).length;
        this.priors.set(targets[i] as string, { gain, cost });
        // Per point for gains; for losses the smaller loss counts, not the longer path.
        const ratio = gain > 0 ? gain / cost : gain;
        if (
          best === undefined ||
          ratio > best.ratio ||
          (ratio === best.ratio && cost < (paths[best.index] as string[]).length)
        ) {
          best = { index: i, gain, ratio };
        }
      }
      if (best === undefined && failedBefore < this.failedTargets.size) continue;
      if (best === undefined) {
        return this.evals.remaining <= 0 ? "evaluation_budget" : "no_candidates";
      }
      if (best.gain <= 0 && !options.spendAll) return "no_gain";
      this.order.push(...(paths[best.index] as string[]));
      current = await this.score(this.order);
      if (current === undefined) return this.failStop();
    }
    return "budget_spent";
  }

  private failStop(): "evaluation_budget" | "evaluation_failed" {
    return this.evals.remaining <= 0 ? "evaluation_budget" : "evaluation_failed";
  }

  /** Orders targets: some unmeasured ones (priority first, nearest first), the rest by measured value per point. */
  private rank(reached: ReadonlyMap<string, { distance: number }>): string[] {
    const unknown: string[] = [];
    const known: string[] = [];
    for (const id of reached.keys()) {
      if (this.failedTargets.has(id)) continue;
      (this.priors.has(id) ? known : unknown).push(id);
    }
    const dist = (id: string): number => reached.get(id)?.distance ?? 0;
    unknown.sort(
      (a, b) =>
        Number(this.constraints.priority.has(b)) - Number(this.constraints.priority.has(a)) ||
        dist(a) - dist(b) ||
        a.localeCompare(b),
    );
    known.sort(
      (a, b) =>
        (this.ratio(b) as number) - (this.ratio(a) as number) ||
        dist(a) - dist(b) ||
        a.localeCompare(b),
    );
    const slots = this.cfg.candidatesPerRound;
    let exploring = Math.min(unknown.length, Math.ceil(slots * this.cfg.explorationShare));
    if (known.length < slots - exploring)
      exploring = Math.min(unknown.length, slots - known.length);
    return [...unknown.slice(0, exploring), ...known.slice(0, slots - exploring)];
  }

  /** Single-node swaps (remove a leaf, add a neighbor) while the score improves. */
  async refine(): Promise<RefineStop> {
    let current = await this.score(this.order);
    if (current === undefined) return this.failStop();
    for (let round = 0; round < this.cfg.maxRefineRounds; round++) {
      const state = this.nodes;
      const leaves = this.order
        .filter((id) => !this.constraints.locked.has(id))
        .filter((id) => {
          const rest = new Set(state);
          rest.delete(id);
          return this.graph.isConnected(rest);
        })
        .sort(
          (a, b) =>
            (this.ratio(a) ?? Number.NEGATIVE_INFINITY) -
              (this.ratio(b) ?? Number.NEGATIVE_INFINITY) || a.localeCompare(b),
        );
      const reached = this.graph.search(this.sources(), this.constraints.blocked, 1);
      const adds = this.rank(reached).slice(0, this.cfg.swapAddsPerLeaf);
      const swaps: { remove: string; add: string; state: string[] }[] = [];
      for (const remove of leaves) {
        for (const add of adds) {
          const kept = this.order.filter((id) => id !== remove).concat(add);
          if (!this.graph.isConnected(new Set(kept))) continue;
          // Removing a node can leave a later one without a neighbor before it; PoB would then
          // allocate a path of its own to that node (a bigger tree than planned).
          const next = this.graph.allocationOrder(kept);
          swaps.push({ remove, add, state: next });
          if (swaps.length >= this.cfg.maxSwapCandidates) break;
        }
        if (swaps.length >= this.cfg.maxSwapCandidates) break;
      }
      if (swaps.length === 0) return "converged";
      const outcomes = await this.evals.evaluate(
        swaps.map((s) => s.state),
        this.order,
      );
      let best: { index: number; score: number } | undefined;
      for (const [i, outcome] of outcomes.entries()) {
        if (!outcome?.ok) continue;
        const score = this.scorer.score(outcome.metrics);
        if (score > current.score + this.cfg.minImprovement && (!best || score > best.score)) {
          best = { index: i, score };
        }
      }
      if (best === undefined) return this.evals.truncated ? "evaluation_budget" : "converged";
      this.order = (swaps[best.index] as { state: string[] }).state;
      current = await this.score(this.order);
      if (current === undefined) return this.failStop();
    }
    return "max_rounds";
  }

  /**
   * Branch exchange: frees the points of a whole branch and spends them anew by greedy growth.
   * Single-node swaps cannot move a path of several nodes to another part of the tree; this
   * step can. Each round measures the removal of every removable branch (up to `maxPathCost`
   * nodes ending in a leaf), regrows the cheapest ones per freed point with the branch's own
   * nodes blocked, and keeps the first regrown tree that scores higher. Every value is measured.
   */
  async exchange(budget: number, spendAll: boolean): Promise<ExchangeResult> {
    let exchanged = 0;
    const cfg = this.cfg.exchange;
    if (cfg === undefined || cfg.maxRounds === 0) return { stoppedBy: "off", exchanged };
    let current = await this.score(this.order);
    if (current === undefined) return { stoppedBy: this.failStop(), exchanged };
    for (let round = 0; round < cfg.maxRounds; round++) {
      // lowest measured value per point first, so a cut at maxBranches drops the valuable ones
      const branches = this.branches()
        .sort(
          (a, b) =>
            (this.ratio(a[0] as string) ?? Number.POSITIVE_INFINITY) -
              (this.ratio(b[0] as string) ?? Number.POSITIVE_INFINITY) ||
            a.length - b.length ||
            a.join("|").localeCompare(b.join("|")),
        )
        .slice(0, cfg.maxBranches);
      if (branches.length === 0) return { stoppedBy: "converged", exchanged };
      const rests = branches.map((b) => {
        const drop = new Set(b);
        // in a loop a later node can hang on a removed one; keep an order PoB can allocate
        return this.graph.allocationOrder(this.order.filter((id) => !drop.has(id)));
      });
      const removals = await this.evals.evaluate(rests, this.order);
      const ranked: { branch: string[]; rest: string[]; lossPerPoint: number }[] = [];
      for (const [i, outcome] of removals.entries()) {
        if (!outcome?.ok) continue;
        const branch = branches[i] as string[];
        const loss = current.score - this.scorer.score(outcome.metrics);
        ranked.push({ branch, rest: rests[i] as string[], lossPerPoint: loss / branch.length });
      }
      ranked.sort(
        (a, b) =>
          a.lossPerPoint - b.lossPerPoint ||
          a.branch.length - b.branch.length ||
          a.branch.join("|").localeCompare(b.branch.join("|")),
      );
      let improved = false;
      for (const { branch, rest } of ranked.slice(0, cfg.regrowsPerRound)) {
        const saved = this.order;
        // A discarded attempt keeps its measured priors: they only rank later candidates (they
        // are never final numbers), and on the endgame golden build they lead to more kept
        // exchanges. Targets that failed in the reduced tree may work in the kept one.
        const savedFailed = new Set(this.failedTargets);
        this.order = rest;
        const grown = await this.grow(budget, { spendAll, blocked: new Set(branch) });
        const next = await this.score(this.order);
        // with spendAll the exchange may not leave points unspent (a regrowth cut short by the
        // evaluation budget or without candidates is not a valid tree of the same size)
        const complete = !spendAll || grown === "budget_spent" || this.order.length >= saved.length;
        if (
          complete &&
          next !== undefined &&
          next.score > current.score + this.cfg.minImprovement
        ) {
          current = next;
          exchanged++;
          improved = true;
          break;
        }
        this.order = saved;
        this.failedTargets.clear();
        for (const k of savedFailed) this.failedTargets.add(k);
      }
      if (!improved) {
        return {
          stoppedBy:
            this.evals.truncated || this.evals.remaining <= 0 ? "evaluation_budget" : "converged",
          exchanged,
        };
      }
    }
    return { stoppedBy: "max_rounds", exchanged };
  }

  /**
   * Removable branches of the current tree: a leaf and up to `maxPathCost - 1` of the nodes
   * leading to it, as long as the rest stays connected and no locked node is taken. Shorter
   * prefixes of a branch are branches too. Deterministic order (by leaf, then length).
   */
  private branches(): string[][] {
    const allocated = new Set(this.order);
    const out: string[][] = [];
    const seen = new Set<string>();
    for (const leaf of [...this.order].sort()) {
      const branch: string[] = [];
      let at: string | undefined = leaf;
      while (at !== undefined && branch.length < this.cfg.maxPathCost) {
        if (this.constraints.locked.has(at) || at === this.graph.start) break;
        branch.push(at);
        const rest = new Set(allocated);
        for (const id of branch) rest.delete(id);
        if (!this.graph.isConnected(rest)) break;
        const key = [...branch].sort().join("|");
        if (!seen.has(key)) {
          seen.add(key);
          out.push([...branch]);
        }
        // the branch grows toward the start only through a node with a single other neighbor
        const inBranch = new Set(branch);
        const next: string[] = this.graph
          .neighbors(at)
          .filter((n) => (allocated.has(n) || n === this.graph.start) && !inBranch.has(n));
        if (next.length !== 1) break;
        const parent = next[0] as string;
        const parentOthers = this.graph
          .neighbors(parent)
          .filter((n) => (allocated.has(n) || n === this.graph.start) && !inBranch.has(n));
        if (parentOthers.length !== 1) break;
        at = parent;
      }
    }
    return out;
  }
}

export interface ExchangeResult {
  /** "off": no exchange config or zero rounds. */
  stoppedBy: RefineStop | "off";
  /** Branch exchanges kept (each raised the score). */
  exchanged: number;
}
