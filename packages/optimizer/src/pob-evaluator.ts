import type {
  BuildHandle,
  CalcMethodName,
  CalcParams,
  CalcProfileId,
  CalcResult,
  CalcResultOf,
  ConfigOverrides,
  PassiveNodeId,
  PatchOp,
} from "@astrolabe/contracts";
import { OptimizerError } from "./errors.ts";
import type {
  EvalOutcome,
  EvaluateOptions,
  Metrics,
  NodePowerEntry,
  TreeEvaluator,
} from "./types.ts";

/**
 * Smallest difference (nodes allocated or removed) between the current build and a search's tree
 * for which a build of its own pays off: it costs a patch, an export and a load per worker (about
 * a second), each node left in the states costs one tree rebuild in PoB per state.
 */
export const DEFAULT_REBASE_MIN_NODES = 3;

interface BaseBuild {
  handle: BuildHandle;
  /** Main-tree allocation of this build (class start excluded). */
  nodes: ReadonlySet<string>;
}

function sameNodes(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function changedNodes(ops: readonly PatchOp[]): number {
  let n = 0;
  for (const op of ops) {
    if (op.op === "allocateNodes" || op.op === "deallocateNodes") n += op.nodeIds.length;
  }
  return n;
}

/** What the evaluator needs from the PoB worker pool (`CalcPool` from apps/calc fits). */
export interface CalcRequester {
  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>>;
}

export interface PobTreeEvaluatorOptions {
  pool: CalcRequester;
  /** Loaded build whose tree is `baseAllocated`; all candidates are patches of it. */
  handle: BuildHandle;
  profile: CalcProfileId;
  /** Main-tree allocation of the loaded build (class start excluded). */
  baseAllocated: readonly PassiveNodeId[];
  /** Weapon set for new allocations; PoB's default if absent. */
  weaponSet?: number;
  mainSkill?: string;
  /** The player's overrides of the calc profile; sent with every calculation. */
  overrides?: ConfigOverrides;
  /**
   * Smallest difference to the current build at which a search's tree gets a build of its own
   * (see `DEFAULT_REBASE_MIN_NODES`); "off" patches every state from the loaded build.
   */
  rebaseMinNodes?: number | "off";
  /**
   * The request for a tree's own build failed; the search goes on patching the current build.
   * (A build PoB makes differently than asked is not reported here: evaluate throws
   * `TreePatchDivergedError`.)
   */
  onRebaseFailed?: (error: unknown) => void;
}

function isUnknownMethod(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "unknown_method"
  );
}

/** PoB patched the tree differently than asked; the numbers would describe another state. */
export class TreePatchDivergedError extends Error {
  constructor(warnings: readonly string[]) {
    super(`PoB did not apply the tree patch as planned: ${warnings.join("; ")}`);
    this.name = "TreePatchDivergedError";
  }
}

/**
 * TreeEvaluator on the calc service: each state becomes allocate/deallocate
 * patches of the loaded build and runs through `calc.evalBatch`, which
 * returns the deltas against the build; absolute values are base + delta.
 * Loading is the expensive part of PoB, so nothing here reloads the build.
 */
export function createPobTreeEvaluator(options: PobTreeEvaluatorOptions): TreeEvaluator & {
  /** Applies the state (also used as `confirm` by the optimizer), checks PoB took it as given and returns the full result for `calcRef`s. */
  confirmResult(allocated: readonly PassiveNodeId[]): Promise<CalcResult>;
} {
  const { pool, handle, profile } = options;
  const overrides =
    options.overrides === undefined || Object.keys(options.overrides).length === 0
      ? {}
      : { overrides: options.overrides };
  const baseSet = new Set<string>(options.baseAllocated);
  const rebaseMinNodes =
    options.rebaseMinNodes === "off"
      ? Number.POSITIVE_INFINITY
      : (options.rebaseMinNodes ?? DEFAULT_REBASE_MIN_NODES);
  /** The loaded build and, while a search runs, the intermediate build its states are patches of. */
  const original: BaseBuild = { handle, nodes: baseSet };
  let current: BaseBuild = original;
  let rebaseOff = false;
  const baseStats = new Map<BuildHandle, Promise<CalcResult>>();

  const getBase = (target: BuildHandle): Promise<CalcResult> => {
    let stats = baseStats.get(target);
    if (stats === undefined) {
      stats = pool.request("calc.stats", {
        handle: target,
        profile,
        ...overrides,
        ...(options.mainSkill === undefined ? {} : { mainSkill: options.mainSkill }),
      });
      baseStats.set(target, stats);
    }
    return stats;
  };

  function opsFor(from: ReadonlySet<string>, state: readonly string[]): PatchOp[] {
    const wanted = new Set(state);
    const remove = [...from].filter((id) => !wanted.has(id));
    const add = state.filter((id) => !from.has(id));
    // Allocate first: PoB's DeallocNode also drops what hangs only on a removed node, judged by
    // the tree at that moment. After the new nodes are in, a node the state keeps always has
    // another way to the start, so only the removed nodes go.
    const ops: PatchOp[] = [];
    if (add.length > 0) {
      ops.push({
        op: "allocateNodes",
        nodeIds: add as PassiveNodeId[],
        ...(options.weaponSet === undefined ? {} : { weaponSet: options.weaponSet }),
      });
    }
    if (remove.length > 0) {
      ops.push({ op: "deallocateNodes", nodeIds: remove as PassiveNodeId[] });
    }
    return ops;
  }

  function pick(stats: Metrics, metrics: readonly string[]): Metrics | undefined {
    const out: Record<string, number> = {};
    for (const m of metrics) {
      const v = stats[m];
      if (v === undefined) return undefined;
      out[m] = v;
    }
    return out;
  }

  /**
   * The build the next states are patched from. With a `base` hint that differs enough from the
   * current one, the hint becomes a build of its own (`build.applyPatch` of the current one), so
   * each state is a patch of a few nodes instead of the whole tree: PoB rebuilds its tree paths
   * once per allocated node, which made big trees slow. The numbers stay PoB's either way.
   */
  async function baseFor(hint: readonly string[] | undefined): Promise<BaseBuild> {
    if (hint === undefined || rebaseOff) return current;
    const wanted = new Set(hint);
    if (sameNodes(current.nodes, wanted)) return current;
    if (sameNodes(original.nodes, wanted)) {
      await dropDerived();
      return current;
    }
    const ops = opsFor(current.nodes, hint);
    if (changedNodes(ops) < rebaseMinNodes) return current;
    let patched;
    try {
      patched = await pool.request("build.applyPatch", { handle: current.handle, ops });
    } catch (error) {
      // The request failed, PoB built nothing: the states are patches of the current build from
      // here on (slower, same numbers; every state's own patch is checked by the worker).
      rebaseOff = true;
      options.onRebaseFailed?.(error);
      return current;
    }
    if (patched.warnings.length > 0) {
      // PoB built another tree than the search's: no state may be measured on top of it, and the
      // states themselves would diverge the same way. That is an error, not a slower path.
      await release(patched.handle);
      throw new TreePatchDivergedError(patched.warnings);
    }
    await dropDerived();
    current = { handle: patched.handle, nodes: wanted };
    return current;
  }

  async function close(): Promise<void> {
    rebaseOff = false;
    await dropDerived();
  }

  async function dropDerived(): Promise<void> {
    if (current === original) return;
    const derived = current.handle;
    current = original;
    baseStats.delete(derived);
    await release(derived);
  }

  async function evaluate(
    states: readonly (readonly PassiveNodeId[])[],
    metrics: readonly string[],
    evalOptions?: EvaluateOptions,
  ): Promise<EvalOutcome[]> {
    const from = await baseFor(evalOptions?.base);
    const outcomes: EvalOutcome[] = new Array<EvalOutcome>(states.length);
    const candidates: { key: string; ops: PatchOp[] }[] = [];
    let base: CalcResult | undefined;
    for (const [i, state] of states.entries()) {
      const ops = opsFor(from.nodes, state);
      if (ops.length === 0) {
        base ??= await getBase(from.handle);
        const m = pick(base.stats, metrics);
        outcomes[i] = m
          ? { ok: true, metrics: m, calcId: base.calcId }
          : { ok: false, error: { kind: "missing_metric", detail: "Base result lacks a metric" } };
      } else {
        candidates.push({ key: String(i), ops });
      }
    }
    if (candidates.length > 0) {
      const batch = await pool.request("calc.evalBatch", {
        handle: from.handle,
        profile,
        ...overrides,
        metrics: [...metrics],
        candidates,
      });
      for (const result of batch.results) {
        const i = Number(result.key);
        if (!result.ok) {
          outcomes[i] = {
            ok: false,
            error: {
              kind: result.error.kind,
              ...(result.error.detail === undefined ? {} : { detail: result.error.detail }),
            },
          };
          continue;
        }
        const absolute: Record<string, number> = {};
        let complete = true;
        for (const m of metrics) {
          const baseValue = batch.base.stats[m];
          const delta = result.deltas[m];
          if (baseValue === undefined || delta === undefined) {
            complete = false;
            break;
          }
          absolute[m] = baseValue + delta;
        }
        outcomes[i] = complete
          ? { ok: true, metrics: absolute, calcId: result.calcId }
          : { ok: false, error: { kind: "missing_metric", detail: "Batch result lacks a metric" } };
      }
    }
    for (const [i, outcome] of outcomes.entries()) {
      if (outcome === undefined) {
        throw new OptimizerError(
          "evaluator_failed",
          `Calc service returned no result for state ${i}`,
        );
      }
    }
    return outcomes;
  }

  /** Release must not hide the original error; a leaked temp handle is reported on stderr. */
  async function release(target: BuildHandle): Promise<void> {
    try {
      await pool.request("build.release", { handle: target });
    } catch (error) {
      console.error(`Could not release temporary build handle ${target}`, error);
    }
  }

  async function nodePower(
    base: readonly PassiveNodeId[],
    candidates: readonly PassiveNodeId[] | undefined,
    metrics: readonly string[],
  ): Promise<NodePowerEntry[] | undefined> {
    let target = handle;
    let temporary = false;
    try {
      const ops = opsFor(baseSet, base);
      if (ops.length > 0) {
        const patched = await pool.request("build.applyPatch", { handle, ops });
        target = patched.handle;
        temporary = true;
        if (patched.warnings.length > 0) throw new TreePatchDivergedError(patched.warnings);
      }
      const result = await pool.request("calc.nodePower", {
        handle: target,
        profile,
        ...overrides,
        metrics: [...metrics],
        ...(candidates === undefined ? {} : { candidates: [...candidates] }),
      });
      return result.results.map((r) => ({
        nodeId: r.nodeId,
        deltas: r.deltas,
        pathCost: r.pathCost,
      }));
    } catch (error) {
      if (isUnknownMethod(error)) return undefined;
      throw error;
    } finally {
      if (temporary) await release(target);
    }
  }

  async function confirmResult(allocated: readonly PassiveNodeId[]): Promise<CalcResult> {
    const ops = opsFor(baseSet, allocated);
    let target = handle;
    let temporary = false;
    try {
      if (ops.length > 0) {
        const patched = await pool.request("build.applyPatch", { handle, ops });
        target = patched.handle;
        temporary = true;
        if (patched.warnings.length > 0) throw new TreePatchDivergedError(patched.warnings);
      }
      return await pool.request("calc.stats", {
        handle: target,
        profile,
        ...overrides,
        ...(options.mainSkill === undefined ? {} : { mainSkill: options.mainSkill }),
      });
    } finally {
      if (temporary) await release(target);
    }
  }

  async function confirmOutcome(
    allocated: readonly PassiveNodeId[],
    metrics: readonly string[],
  ): Promise<EvalOutcome> {
    const full = await confirmResult(allocated);
    const m = pick(full.stats, metrics);
    return m
      ? { ok: true, metrics: m, calcId: full.calcId }
      : { ok: false, error: { kind: "missing_metric", detail: "Confirmed result lacks a metric" } };
  }

  return { evaluate, close, nodePower, confirm: confirmOutcome, confirmResult };
}
