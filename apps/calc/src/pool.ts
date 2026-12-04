import {
  CALC_PROTOCOL_VERSION,
  CalcErrorKind,
  CalcMethods,
  MAX_ITEM_TEXT_CHARS,
  parseCalcParams,
  parseCalcResult,
  type CalcMethodName,
  type CalcParams,
  type BuildHandle,
  type CalcResultOf,
  type CharacterClassId,
  type CalcId,
  type ConfigOverrides,
  type DataReleaseId,
  PassiveNodeId,
} from "@astrolabe/contracts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBuildCode, encodeBuildCode } from "./build-code.ts";
import type { PoolConfig } from "./config.ts";
import { computeDataHash } from "./data-hash.ts";
import { CalcServiceError } from "./errors.ts";
import { assertPobInstall, type PobInstall } from "./install.ts";
import type { CalcProfile } from "./profiles.ts";
import { PobWorker } from "./worker.ts";

export type PoolEvent =
  | { type: "worker-started"; slot: number; pid: number | undefined; ms: number }
  | { type: "worker-exited"; slot: number; pid: number | undefined; reason: string }
  | { type: "worker-start-failed"; slot: number; attempt: number; error: CalcServiceError }
  | { type: "worker-recycled"; slot: number; requests: number }
  | { type: "slot-disabled"; slot: number; error: CalcServiceError }
  | { type: "release-failed"; slot: number; handle: string; error: unknown }
  /** A fast-path chunk did not restore the tree exactly; its candidates were calculated the slow way. */
  | { type: "tree-drift"; candidates: number }
  /** A fast-path chunk failed (worker error or unreadable answer); calculated the slow way. */
  | { type: "tree-fallback"; candidates: number; reason: string }
  /** A build drifted or failed on the fast path too often; its tree candidates now take the slow path. */
  | { type: "tree-fast-disabled"; handle: string; failures: number }
  /** Timing of one `calc.evalBatch`, to see where a slow search spends its time. */
  | {
      type: "batch-timed";
      candidates: number;
      fast: number;
      slow: number;
      /** Time for the base calculation (includes loading the build into a worker). */
      baseMs: number;
      /** Time from the end of the base calculation to the last candidate. */
      candidatesMs: number;
      /** Time the fast chunks spent in `calc.evalTree` worker requests, summed over lanes. */
      chunkMs: number;
      /** Time spent calculating discarded fast chunks the slow way, summed over lanes. */
      fallbackMs: number;
      /** Time the fast chunks waited for a worker and for the build to be loaded into it. */
      waitMs: number;
      /** Worker CPU milliseconds in the fast chunks, per phase (compare with the wall time). */
      workerCpu: { loadMs: number; patchMs: number; calcMs: number; restoreMs: number };
      /** Fast-path patches whose nodes PoB allocated as one path instead of node by node. */
      pathsAtOnce: number;
      /** False when the batch failed as a whole (the numbers are then partial). */
      ok: boolean;
    };

/** Sums of one batch's fast-chunk timings (measurement only). */
interface ChunkTiming {
  chunkMs: number;
  fallbackMs: number;
  waitMs: number;
  workerCpu: { loadMs: number; patchMs: number; calcMs: number; restoreMs: number };
  pathsAtOnce: number;
}

const TemplateResult = z.object({ payload: z.string().min(1) });

/** Answer of the worker-internal `calc.evalTree` (not part of the contract). */
const EvalTreeResult = z.object({
  results: z.array(
    z.discriminatedUnion("ok", [
      z.object({ key: z.string(), ok: z.literal(true), stats: z.record(z.string(), z.number()) }),
      z.object({
        key: z.string(),
        ok: z.literal(false),
        error: z.object({ kind: CalcErrorKind, detail: z.string().optional() }),
      }),
    ]),
  ),
  /** The tree did not restore exactly after the chunk; the numbers must not be used. */
  drifted: z.boolean(),
  /** CPU milliseconds of the worker per phase (measurement only). */
  timing: z
    .object({
      loadMs: z.number(),
      patchMs: z.number(),
      calcMs: z.number(),
      restoreMs: z.number(),
      /** Patches whose nodes PoB allocated as one path (one tree rebuild instead of one per node). */
      pathsAtOnce: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

/** Answer of the worker-internal `item.candidates` (not part of the contract). */
const ItemCandidates = z.object({
  results: z.array(
    z.discriminatedUnion("ok", [
      z.object({
        key: z.string(),
        ok: z.literal(true),
        itemText: z.string().min(1).max(MAX_ITEM_TEXT_CHARS),
        unsupportedLines: z.array(z.string().min(1)),
      }),
      z.object({
        key: z.string(),
        ok: z.literal(false),
        error: z.object({ kind: CalcErrorKind, detail: z.string().optional() }),
      }),
    ]),
  ),
});

const ReachableNodes = z.object({
  nodes: z.array(
    z.object({
      nodeId: PassiveNodeId,
      pathCost: z.int().positive(),
      /** The unallocated nodes allocating `nodeId` brings in, the node itself last. */
      path: z.array(PassiveNodeId).min(1),
    }),
  ),
});

/** Validates a worker answer the pool uses internally; a bad answer is `calc_failed`. */
function workerResult<M extends CalcMethodName>(method: M, raw: unknown): CalcResultOf<M> {
  try {
    return parseCalcResult(method, raw);
  } catch (cause) {
    throw new CalcServiceError(
      "calc_failed",
      `Calc worker returned an invalid result for ${method}`,
      cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : undefined,
      { cause },
    );
  }
}

export interface CalcPoolOptions {
  install: PobInstall;
  profiles: ReadonlyMap<string, CalcProfile>;
  /** Published data release this PoB data belongs to; absent = local (`+r0`). */
  dataReleaseId?: DataReleaseId;
  size: number;
  config: Omit<PoolConfig, "size" | "maxWorkers" | "workerMemoryMb" | "$comment">;
  /** Diagnostics (worker restarts, recycling). */
  onEvent?: (event: PoolEvent) => void;
  /** Extra environment for worker processes (tests). */
  workerEnv?: Record<string, string>;
}

/** Methods this calc service version implements; the rest follow in later PRs. */
export const IMPLEMENTED_METHODS = [
  "meta.version",
  "build.load",
  "build.export",
  "build.release",
  "build.applyPatch",
  "calc.stats",
  "calc.evalBatch",
  "calc.nodePower",
  "calc.itemPower",
  "calc.treePower",
  "build.describeTree",
] as const satisfies readonly CalcMethodName[];

interface Slot {
  readonly index: number;
  worker: PobWorker | null;
  busy: boolean;
  requests: number;
  startFailures: number;
  disabled: boolean;
  /** Public handle -> worker-local handle. Cleared when the worker is replaced. */
  handles: Map<string, string>;
  /** Worker handles to release before the slot's next job. */
  toRelease: string[];
}

interface StoredBuild {
  readonly xml: string;
}

interface Waiter {
  readonly prefer: string | undefined;
  readonly resolve: (slot: Slot) => void;
  readonly reject: (err: CalcServiceError) => void;
}

/**
 * Supervisor for a pool of PoB workers. Serves the calc RPC contract:
 * validates params and results against `CalcMethods`, routes requests to
 * idle workers (preferring one that already has the build), restarts crashed
 * workers, kills workers that exceed the request timeout and recycles
 * workers after a configured number of requests.
 *
 * Build handles are pool-wide: the pool keeps the build XML and loads it
 * into whichever worker serves a request.
 */
export class CalcPool {
  private readonly slots: Slot[] = [];
  private readonly waiters: Waiter[] = [];
  private readonly builds = new Map<string, StoredBuild>();
  /**
   * Base calculation of `calc.evalBatch` per build, profile and overrides. A handle never changes,
   * so a search does not need to calculate (and, with several runs sharing the workers, reload)
   * its base again for every batch.
   */
  private readonly baseCache = new Map<string, Promise<CalcResultOf<"calc.stats">>>();
  /** Fast-path chunks that drifted or failed, per build handle. */
  private readonly fastFailures = new Map<string, number>();
  private nextHandle = 1;
  private closed = false;
  private readonly timers = new Set<NodeJS.Timeout>();
  private lastStartError: CalcServiceError | undefined;
  private metaInfo: CalcResultOf<"meta.version"> | undefined;

  private readonly opts: CalcPoolOptions;
  private readonly initDir: string;

  private constructor(opts: CalcPoolOptions, initDir: string) {
    this.opts = opts;
    this.initDir = initDir;
  }

  static async start(opts: CalcPoolOptions): Promise<CalcPool> {
    if (opts.size < 1) throw new Error("calc pool size must be at least 1");
    await assertPobInstall(opts.install);
    const dataHash = await computeDataHash(opts.install.srcDir);
    const initDir = await mkdtemp(join(tmpdir(), "astrolabe-calc-"));
    const profiles = Object.fromEntries(
      [...opts.profiles.values()].map((p) => [p.id, { hash: p.hash, config: p.config }]),
    );
    await writeFile(
      join(initDir, "init.json"),
      JSON.stringify({
        protocolVersion: CALC_PROTOCOL_VERSION,
        dataReleaseId: opts.dataReleaseId ?? null,
        dataHash,
        luaGc: opts.config.luaGc,
        profiles,
      }),
    );
    const pool = new CalcPool(opts, initDir);
    for (let i = 0; i < opts.size; i++) {
      pool.slots.push({
        index: i,
        worker: null,
        busy: false,
        requests: 0,
        startFailures: 0,
        disabled: false,
        handles: new Map(),
        toRelease: [],
      });
    }
    try {
      // The first start must succeed everywhere: a broken install should fail loudly.
      await Promise.all(pool.slots.map((s) => pool.spawnInto(s)));
    } catch (err) {
      await pool.close();
      throw err;
    }
    return pool;
  }

  get size(): number {
    return this.slots.length;
  }

  /** Version info of the running PoB (from the first worker). */
  get meta(): CalcResultOf<"meta.version"> {
    if (!this.metaInfo) throw new Error("calc pool has no meta (not started)");
    return this.metaInfo;
  }

  status(): { workers: number; ready: number; busy: number; queued: number; builds: number } {
    return {
      workers: this.slots.length,
      ready: this.slots.filter((s) => s.worker?.alive).length,
      busy: this.slots.filter((s) => s.busy).length,
      queued: this.waiters.length,
      builds: this.builds.size,
    };
  }

  /** Worker process ids (diagnostics and tests). */
  workerPids(): (number | undefined)[] {
    return this.slots.map((s) => s.worker?.pid);
  }

  /** Serves one calc RPC request. Params and result are validated against the contract. */
  async request<M extends CalcMethodName>(
    method: M,
    params: CalcParams<M>,
  ): Promise<CalcResultOf<M>> {
    if (this.closed) throw new CalcServiceError("worker_crashed", "Calc pool is closed");
    if (!(method in CalcMethods)) {
      throw new CalcServiceError("unknown_method", "Unknown calc method", String(method));
    }
    let p: CalcParams<CalcMethodName>;
    try {
      p = parseCalcParams(method, params);
    } catch (cause) {
      throw new CalcServiceError(
        "invalid_params",
        `Invalid params for ${method}`,
        cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : undefined,
        { cause },
      );
    }
    return workerResult(method, await this.dispatch(method, p));
  }

  private async dispatch(method: CalcMethodName, params: unknown): Promise<unknown> {
    switch (method) {
      case "meta.version":
        return this.meta;
      case "build.load":
        return this.load(params as CalcParams<"build.load">);
      case "build.export":
        return this.exportBuild(params as CalcParams<"build.export">);
      case "build.applyPatch":
        return this.applyPatch(params as CalcParams<"build.applyPatch">);
      case "build.release":
        return this.release(params as CalcParams<"build.release">);
      case "calc.stats": {
        const p = params as CalcParams<"calc.stats">;
        if (!this.opts.profiles.has(p.profile)) {
          throw new CalcServiceError("invalid_params", "Unknown calc profile", p.profile);
        }
        return this.withBuild(p.handle, (worker, wh) =>
          worker.call("calc.stats", { ...p, handle: wh }, this.opts.config.requestTimeoutMs),
        );
      }
      case "calc.validate": {
        const p = params as CalcParams<"calc.validate">;
        return this.withBuild(p.handle, (worker, wh) =>
          worker.call("calc.validate", { handle: wh }, this.opts.config.requestTimeoutMs),
        );
      }
      case "calc.treePower": {
        const p = params as CalcParams<"calc.treePower">;
        if (!this.opts.profiles.has(p.profile)) {
          throw new CalcServiceError("invalid_params", "Unknown calc profile", p.profile);
        }
        return this.withBuild(p.handle, (worker, wh) =>
          worker.call("calc.treePower", { ...p, handle: wh }, this.opts.config.requestTimeoutMs),
        );
      }
      case "build.describeTree": {
        const p = params as CalcParams<"build.describeTree">;
        return this.withBuild(p.handle, (worker, wh) =>
          worker.call("build.describeTree", { handle: wh }, this.opts.config.requestTimeoutMs),
        );
      }
      case "calc.evalBatch":
        return this.evalBatch(params as CalcParams<"calc.evalBatch">);
      case "calc.nodePower":
        return this.nodePower(params as CalcParams<"calc.nodePower">);
      case "calc.itemPower":
        return this.itemPower(params as CalcParams<"calc.itemPower">);
      default:
        throw new CalcServiceError(
          "unknown_method",
          "Method not implemented by this calc service yet",
          method,
        );
    }
  }

  private async load(p: CalcParams<"build.load">): Promise<unknown> {
    const xml = p.format === "code" ? decodeBuildCode(p.payload) : p.payload;
    const handle = `b${String(this.nextHandle++)}`;
    return this.withSlot(undefined, async (slot, worker) => {
      const raw = await worker.call(
        "build.load",
        { format: "xml", payload: xml },
        this.opts.config.requestTimeoutMs,
      );
      const res = workerResult("build.load", raw);
      this.builds.set(handle, { xml });
      slot.handles.set(handle, res.handle);
      return { handle, warnings: res.warnings };
    });
  }

  private async exportBuild(p: CalcParams<"build.export">): Promise<unknown> {
    // The profile, overrides and main skill go to the worker, which writes them into the build.
    const settings = {
      ...(p.profile === undefined ? {} : { profile: p.profile }),
      ...(p.overrides === undefined ? {} : { overrides: p.overrides }),
      ...(p.mainSkill === undefined ? {} : { mainSkill: p.mainSkill }),
    };
    const raw = await this.withBuild(p.handle, (worker, wh) =>
      worker.call(
        "build.export",
        { ...settings, handle: wh, format: "xml" },
        this.opts.config.requestTimeoutMs,
      ),
    );
    const res = workerResult("build.export", raw);
    return p.format === "code" ? { payload: encodeBuildCode(res.payload) } : res;
  }

  /**
   * Patches a copy of the build in a worker. The worker answers with its own
   * handle for the new state; the pool fetches that state's XML so the new
   * handle works on every worker, like a loaded build.
   */
  private async applyPatch(p: CalcParams<"build.applyPatch">): Promise<unknown> {
    const handle = `b${String(this.nextHandle++)}`;
    return this.withBuild(p.handle, async (worker, wh, slot) => {
      const timeout = this.opts.config.requestTimeoutMs;
      const res = workerResult(
        "build.applyPatch",
        await worker.call("build.applyPatch", { handle: wh, ops: p.ops }, timeout),
      );
      let exported;
      try {
        exported = workerResult(
          "build.export",
          await worker.call("build.export", { handle: res.handle, format: "xml" }, timeout),
        );
      } catch (error) {
        // The patched state is useless without its XML; do not keep it in the worker.
        await worker
          .call("build.release", { handle: res.handle }, timeout)
          .catch((releaseError: unknown) => {
            this.emit({
              type: "release-failed",
              slot: slot.index,
              handle: res.handle,
              error: releaseError,
            });
          });
        throw error;
      }
      this.builds.set(handle, { xml: exported.payload });
      slot.handles.set(handle, res.handle);
      return { handle, warnings: res.warnings };
    });
  }

  /**
   * Candidates against one base state. Each candidate is patched into its own
   * state and calculated like any build (so its calcId is a real calcId), on
   * whatever worker is free; only the requested metrics' deltas are returned.
   * A failing candidate is reported on its own and does not fail the batch.
   */
  private async evalBatch(p: CalcParams<"calc.evalBatch">): Promise<unknown> {
    const startedAt = Date.now();
    assertUniqueKeys(p.candidates.map((c) => c.key));
    // the base is calculated once per handle, profile and overrides (baseOf)
    const base = assertMetrics(await this.baseOf(p), p.metrics);
    const baseDoneAt = Date.now();
    const timing: ChunkTiming = {
      chunkMs: 0,
      fallbackMs: 0,
      waitMs: 0,
      workerCpu: { loadMs: 0, patchMs: 0, calcMs: 0, restoreMs: 0 },
      pathsAtOnce: 0,
    };
    let ok = false;
    const results = new Array<CalcResultOf<"calc.evalBatch">["results"][number]>(
      p.candidates.length,
    );
    // Tree-only candidates take the fast path (live tree change and restore); everything else
    // is patched into its own build state.
    const fast: number[] = [];
    const slow: number[] = [];
    const fastAllowed =
      this.opts.config.fastTreeEval &&
      (this.fastFailures.get(p.handle) ?? 0) < this.opts.config.fastTreeMaxFailures;
    for (const [i, candidate] of p.candidates.entries()) {
      const treeOnly = candidate.ops.every(
        (op) => op.op === "allocateNodes" || op.op === "deallocateNodes",
      );
      (fastAllowed && treeOnly ? fast : slow).push(i);
    }
    const chunkSize = this.opts.config.fastTreeChunk;
    const jobs: (() => Promise<void>)[] = [];
    for (let at = 0; at < fast.length; at += chunkSize) {
      const chunk = fast.slice(at, at + chunkSize);
      jobs.push(async () => {
        const done = await this.evalTreeChunk(p, base, chunk, timing);
        for (const [index, result] of done) {
          results[index] = result;
        }
      });
    }
    for (const i of slow) {
      jobs.push(async () => {
        const candidate = p.candidates[i];
        if (candidate) results[i] = await this.evalCandidate(p, base, candidate);
      });
    }
    let next = 0;
    let aborted = false;
    const lanes = Array.from({ length: Math.min(this.slots.length, jobs.length) }, async () => {
      for (let i = next++; i < jobs.length && !aborted; i = next++) {
        // a closed pool fails the batch as a whole, like any request on it
        if (this.closed) throw new CalcServiceError("worker_crashed", "Calc pool is closed");
        try {
          await (jobs[i] as () => Promise<void>)();
        } catch (error) {
          // an unexpected error ends the batch; other lanes take no new candidates
          aborted = true;
          throw error;
        }
      }
    });
    try {
      await Promise.all(lanes);
      ok = true;
    } finally {
      this.emit({
        type: "batch-timed",
        candidates: p.candidates.length,
        fast: fast.length,
        slow: slow.length,
        baseMs: baseDoneAt - startedAt,
        candidatesMs: Date.now() - baseDoneAt,
        chunkMs: timing.chunkMs,
        fallbackMs: timing.fallbackMs,
        waitMs: timing.waitMs,
        workerCpu: timing.workerCpu,
        pathsAtOnce: timing.pathsAtOnce,
        ok,
      });
    }
    return { base, results };
  }

  /**
   * What each reachable passive adds to the build: the node is allocated with
   * PoB's own shortest path (so `pathCost` is what PoB would allocate) and
   * calculated like an evalBatch candidate. A passive PoB cannot calculate
   * fails the request; there is no stand-in entry.
   */
  private async nodePower(p: CalcParams<"calc.nodePower">): Promise<unknown> {
    const reachable = await this.reachableNodes(p.handle);
    const ids = p.candidates ?? [...reachable.keys()];
    const unique = new Set<string>();
    for (const id of ids) {
      if (unique.has(id)) {
        throw new CalcServiceError("invalid_params", "Passive listed twice", id);
      }
      unique.add(id);
      if (!reachable.has(id)) {
        throw new CalcServiceError(
          "invalid_params",
          "Passive is allocated, unknown or cannot be connected to the tree",
          id,
        );
      }
    }
    if (ids.length === 0) return { base: await this.baseStats(p), results: [] };
    const batch = await this.request("calc.evalBatch", {
      handle: p.handle,
      profile: p.profile,
      ...overridesOf(p),
      metrics: p.metrics,
      // The whole path is asked for: allocating the node alone makes PoB add its path, which the
      // worker's patch check rejects as passives the patch did not name.
      candidates: ids.map((id) => ({
        key: id,
        ops: [{ op: "allocateNodes" as const, nodeIds: reachable.get(id)?.path ?? [id] }],
      })),
    });
    const results = batch.results.map((r, i) => {
      const nodeId = ids[i];
      const pathCost = nodeId === undefined ? undefined : reachable.get(nodeId)?.cost;
      if (nodeId === undefined || pathCost === undefined || r.key !== nodeId) {
        throw new CalcServiceError(
          "calc_failed",
          "Batch result does not match the passive list",
          r.key,
        );
      }
      if (!r.ok) {
        throw new CalcServiceError(
          r.error.kind,
          "Path of Building could not calculate this passive",
          `${nodeId}: ${r.error.detail ?? ""}`,
        );
      }
      return { nodeId, calcId: r.calcId, deltas: r.deltas, pathCost };
    });
    return { base: batch.base, results };
  }

  /**
   * What a mod line or a whole item is worth in one slot. The worker turns each candidate into the
   * item it puts into the slot (`item.candidates`: PoB's item parser, slot check, the added mod
   * line must be one line PoB calculates); every such item is then calculated like an evalBatch
   * candidate (`setItem` into a temporary state). A candidate that fails at either step is
   * reported on its own; no failure becomes a zero delta.
   */
  private async itemPower(p: CalcParams<"calc.itemPower">): Promise<unknown> {
    assertUniqueKeys(p.candidates.map((c) => c.key));
    const raw = await this.withBuild(p.handle, (worker, wh) =>
      worker.call(
        "item.candidates",
        { handle: wh, slot: p.slot, candidates: p.candidates },
        this.opts.config.requestTimeoutMs,
      ),
    );
    const parsed = ItemCandidates.safeParse(raw);
    if (!parsed.success) {
      throw new CalcServiceError("calc_failed", "Invalid answer to item.candidates", undefined, {
        cause: parsed.error,
      });
    }
    const items = parsed.data.results;
    if (
      items.length !== p.candidates.length ||
      items.some((r, i) => r.key !== p.candidates[i]?.key)
    ) {
      throw new CalcServiceError(
        "calc_failed",
        "Answer to item.candidates does not match the candidates",
      );
    }
    const toCalc = items.flatMap((r) =>
      r.ok
        ? [{ key: r.key, ops: [{ op: "setItem" as const, slot: p.slot, itemText: r.itemText }] }]
        : [],
    );
    if (toCalc.length === 0) return { base: await this.baseStats(p), results: items };
    const batch = await this.request("calc.evalBatch", {
      handle: p.handle,
      profile: p.profile,
      ...overridesOf(p),
      metrics: p.metrics,
      candidates: toCalc,
    });
    const calculated = new Map(batch.results.map((r) => [r.key, r]));
    const results = items.map((item): CalcResultOf<"calc.itemPower">["results"][number] => {
      if (!item.ok) return item;
      const r = calculated.get(item.key);
      if (r === undefined) {
        throw new CalcServiceError("calc_failed", "Batch result missing for a candidate", item.key);
      }
      if (!r.ok) return r;
      return {
        key: item.key,
        ok: true,
        calcId: r.calcId,
        deltas: r.deltas,
        itemText: item.itemText,
        unsupportedLines: item.unsupportedLines,
      };
    });
    return { base: batch.base, results };
  }

  /** The base calculation of a batch; every requested metric must be in it. */
  private async baseStats(p: {
    handle: BuildHandle;
    profile: CalcParams<"calc.stats">["profile"];
    overrides?: ConfigOverrides | undefined;
    metrics: readonly string[];
  }): Promise<CalcResultOf<"calc.stats">> {
    const base = await this.request("calc.stats", {
      handle: p.handle,
      profile: p.profile,
      ...overridesOf(p),
    });
    return assertMetrics(base, p.metrics);
  }

  /**
   * A fresh build of one class made by Path of Building itself (empty tree, no
   * items), to be loaded with `build.load` as the starting point for
   * `diffBuildState`. Not part of the calc contract.
   */
  async baseBuild(classId: CharacterClassId): Promise<{ format: "xml"; payload: string }> {
    if (this.closed) throw new CalcServiceError("worker_crashed", "Calc pool is closed");
    const raw = await this.withSlot(undefined, (_slot, worker) =>
      worker.call("build.template", { classId }, this.opts.config.requestTimeoutMs),
    );
    const parsed = TemplateResult.safeParse(raw);
    if (!parsed.success) {
      throw new CalcServiceError("calc_failed", "Invalid answer to build.template", undefined, {
        cause: parsed.error,
      });
    }
    return { format: "xml", payload: parsed.data.payload };
  }

  /** Passives PoB can connect to the build's tree, with their path cost. */
  private async reachableNodes(
    handle: BuildHandle,
  ): Promise<Map<PassiveNodeId, { cost: number; path: PassiveNodeId[] }>> {
    const raw = await this.withBuild(handle, (worker, wh) =>
      worker.call("tree.reachable", { handle: wh }, this.opts.config.requestTimeoutMs),
    );
    const parsed = ReachableNodes.safeParse(raw);
    if (!parsed.success) {
      throw new CalcServiceError("calc_failed", "Invalid answer to tree.reachable", undefined, {
        cause: parsed.error,
      });
    }
    return new Map(parsed.data.nodes.map((n) => [n.nodeId, { cost: n.pathCost, path: n.path }]));
  }

  /** The base of an evalBatch, calculated once per handle, profile and overrides. */
  private baseOf(p: CalcParams<"calc.evalBatch">): Promise<CalcResultOf<"calc.stats">> {
    const key = `${p.handle}\n${p.profile}\n${JSON.stringify(p.overrides ?? null)}`;
    const cached = this.baseCache.get(key);
    if (cached !== undefined) return cached;
    const fresh = this.request("calc.stats", {
      handle: p.handle,
      profile: p.profile,
      ...overridesOf(p),
    });
    this.baseCache.set(key, fresh);
    // a failed calculation is not remembered: the next batch tries again
    fresh.catch(() => {
      if (this.baseCache.get(key) === fresh) this.baseCache.delete(key);
    });
    return fresh;
  }

  /**
   * Values a chunk of tree-only candidates in one worker request (`calc.evalTree`). The deltas come
   * from the same PoB output as `calc.stats`; the candidate's calcId is derived from the base's
   * calcId and its ops (identification only, see the contract note on candidate calcIds).
   */
  private async evalTreeChunk(
    p: CalcParams<"calc.evalBatch">,
    base: CalcResultOf<"calc.stats">,
    indexes: readonly number[],
    timing: ChunkTiming,
  ): Promise<[number, CalcResultOf<"calc.evalBatch">["results"][number]][]> {
    const chosen = indexes.map((i) => p.candidates[i] as (typeof p.candidates)[number]);
    const slowWay = async (): Promise<
      [number, CalcResultOf<"calc.evalBatch">["results"][number]][]
    > => {
      const slowStart = Date.now();
      try {
        return await Promise.all(
          indexes.map(
            async (i): Promise<[number, CalcResultOf<"calc.evalBatch">["results"][number]]> => [
              i,
              await this.evalCandidate(p, base, p.candidates[i] as (typeof p.candidates)[number]),
            ],
          ),
        );
      } finally {
        timing.fallbackMs += Date.now() - slowStart;
      }
    };
    const workerStart = Date.now();
    let parsed: ReturnType<typeof EvalTreeResult.safeParse>;
    try {
      const raw = await this.withBuild(p.handle, (worker, wh) => {
        timing.waitMs += Date.now() - workerStart;
        return worker.call(
          "calc.evalTree",
          {
            handle: wh,
            profile: p.profile,
            ...overridesOf(p),
            metrics: p.metrics,
            candidates: chosen,
          },
          // each candidate gets the time of a request of its own
          this.opts.config.requestTimeoutMs * chosen.length,
        );
      });
      timing.chunkMs += Date.now() - workerStart;
      parsed = EvalTreeResult.safeParse(raw);
      if (parsed.success && parsed.data.timing !== undefined) {
        for (const phase of ["loadMs", "patchMs", "calcMs", "restoreMs"] as const) {
          timing.workerCpu[phase] += parsed.data.timing[phase];
        }
        timing.pathsAtOnce += parsed.data.timing.pathsAtOnce ?? 0;
      }
    } catch (error) {
      timing.chunkMs += Date.now() - workerStart;
      // One failing chunk must not fail the batch, like a failing candidate on the slow path.
      if (this.closed || !(error instanceof CalcServiceError)) throw error;
      this.emit({ type: "tree-fallback", candidates: chosen.length, reason: error.message });
      this.noteFastFailure(p.handle);
      return slowWay();
    }
    if (!parsed.success || parsed.data.results.length !== chosen.length) {
      this.emit({
        type: "tree-fallback",
        candidates: chosen.length,
        reason: parsed.success ? "wrong number of results" : parsed.error.message,
      });
      this.noteFastFailure(p.handle);
      return slowWay();
    }
    if (parsed.data.drifted) {
      // The worker reloaded the build. Nothing from this chunk is used: calculate it the slow way.
      this.emit({ type: "tree-drift", candidates: chosen.length });
      this.noteFastFailure(p.handle);
      return slowWay();
    }
    return parsed.data.results.map(
      (result, k): [number, CalcResultOf<"calc.evalBatch">["results"][number]] => {
        const candidate = chosen[k] as (typeof chosen)[number];
        const index = indexes[k] as number;
        if (!result.ok) {
          return [index, { key: candidate.key, ok: false, error: result.error }];
        }
        const deltas: Record<string, number> = {};
        for (const metric of p.metrics) {
          const value = result.stats[metric];
          const before = base.stats[metric];
          if (value === undefined || before === undefined) {
            // no stand-in value: a metric PoB did not report is a failed candidate
            return [
              index,
              {
                key: candidate.key,
                ok: false,
                error: {
                  kind: "calc_failed",
                  detail: `Metric missing in the candidate: ${metric}`,
                },
              },
            ];
          }
          deltas[metric] = value - before;
        }
        const id = createHash("sha256")
          .update(`${base.calcId}\n${JSON.stringify(candidate.ops)}`)
          .digest("hex")
          .slice(0, 40);
        return [index, { key: candidate.key, ok: true, calcId: `calc-${id}` as CalcId, deltas }];
      },
    );
  }

  /** Counts a thrown-away fast chunk; past the limit the build stays on the slow path. */
  private noteFastFailure(handle: string): void {
    // a build released while its batch ran must not get an entry back
    if (!this.builds.has(handle)) return;
    const failures = (this.fastFailures.get(handle) ?? 0) + 1;
    this.fastFailures.set(handle, failures);
    if (failures === this.opts.config.fastTreeMaxFailures) {
      this.emit({ type: "tree-fast-disabled", handle, failures });
    }
  }

  private async evalCandidate(
    p: CalcParams<"calc.evalBatch">,
    base: CalcResultOf<"calc.stats">,
    candidate: CalcParams<"calc.evalBatch">["candidates"][number],
  ): Promise<CalcResultOf<"calc.evalBatch">["results"][number]> {
    let handle: BuildHandle | undefined;
    try {
      const patched = await this.request("build.applyPatch", {
        handle: p.handle,
        ops: candidate.ops,
      });
      handle = patched.handle;
      if (patched.warnings.length > 0) {
        // numbers of another state than the asked one are no answer (same rule as the fast path)
        throw new CalcServiceError(
          "calc_failed",
          "Path of Building did not apply the patch as planned",
          patched.warnings.join("; "),
        );
      }
      const result = await this.request("calc.stats", {
        handle,
        profile: p.profile,
        ...overridesOf(p),
      });
      const deltas: Record<string, number> = {};
      for (const metric of p.metrics) {
        const value = result.stats[metric];
        const before = base.stats[metric];
        if (!Object.hasOwn(result.stats, metric) || value === undefined || before === undefined) {
          // no stand-in value: a metric PoB did not report is a failed candidate
          throw new CalcServiceError("calc_failed", "Metric missing in the candidate", metric);
        }
        deltas[metric] = value - before;
      }
      return { key: candidate.key, ok: true, calcId: result.calcId, deltas };
    } catch (error) {
      if (!(error instanceof CalcServiceError)) throw error;
      return {
        key: candidate.key,
        ok: false,
        error: { kind: error.kind, detail: error.detail ?? error.message },
      };
    } finally {
      const created = handle;
      if (created !== undefined) {
        await this.request("build.release", { handle: created }).catch((error: unknown) => {
          // after close the pool is gone anyway; anything else is reported
          if (!this.closed) {
            this.emit({ type: "release-failed", slot: -1, handle: created, error });
          }
        });
      }
    }
  }

  private release(p: CalcParams<"build.release">): unknown {
    for (const key of this.baseCache.keys()) {
      if (key.startsWith(`${p.handle}\n`)) this.baseCache.delete(key);
    }
    this.fastFailures.delete(p.handle);
    if (!this.builds.delete(p.handle)) {
      throw new CalcServiceError("unknown_handle", "Unknown build handle", p.handle);
    }
    for (const slot of this.slots) {
      const wh = slot.handles.get(p.handle);
      if (wh !== undefined) {
        slot.handles.delete(p.handle);
        slot.toRelease.push(wh);
      }
    }
    return {};
  }

  /** Runs fn on a worker that has the build loaded (loading it there first if needed). */
  private withBuild(
    handle: BuildHandle,
    fn: (worker: PobWorker, workerHandle: string, slot: Slot) => Promise<unknown>,
  ): Promise<unknown> {
    const stored = this.builds.get(handle);
    if (!stored) throw new CalcServiceError("unknown_handle", "Unknown build handle", handle);
    return this.withSlot(handle, async (slot, worker) => {
      let wh = slot.handles.get(handle);
      if (wh === undefined) {
        const raw = await worker.call(
          "build.load",
          { format: "xml", payload: stored.xml },
          this.opts.config.requestTimeoutMs,
        );
        wh = workerResult("build.load", raw).handle;
        if (!this.builds.has(handle)) {
          // Released while it was loading: free it in the worker, too.
          slot.toRelease.push(wh);
          throw new CalcServiceError("unknown_handle", "Build was released", handle);
        }
        slot.handles.set(handle, wh);
      }
      return fn(worker, wh, slot);
    });
  }

  private async withSlot<T>(
    prefer: string | undefined,
    fn: (slot: Slot, worker: PobWorker) => Promise<T>,
  ): Promise<T> {
    const slot = await this.acquire(prefer);
    try {
      const worker = slot.worker;
      if (!worker?.alive) {
        throw new CalcServiceError("worker_crashed", "Calc worker stopped before the request");
      }
      await this.flushReleases(slot, worker);
      return await fn(slot, worker);
    } finally {
      this.releaseSlot(slot);
    }
  }

  private async flushReleases(slot: Slot, worker: PobWorker): Promise<void> {
    for (const wh of slot.toRelease.splice(0)) {
      try {
        await worker.call("build.release", { handle: wh }, this.opts.config.requestTimeoutMs);
      } catch (error) {
        // The build is gone from the pool either way; a worker that lost it
        // already is fine, anything else is reported.
        this.emit({ type: "release-failed", slot: slot.index, handle: wh, error });
        if (!worker.alive) throw error;
      }
    }
  }

  private ready(slot: Slot): boolean {
    return !slot.busy && !slot.disabled && slot.worker !== null && slot.worker.alive;
  }

  private acquire(prefer: string | undefined): Promise<Slot> {
    if (this.closed) {
      return Promise.reject(new CalcServiceError("worker_crashed", "Calc pool is closed"));
    }
    const slot = this.pickIdle(prefer);
    if (slot) {
      slot.busy = true;
      return Promise.resolve(slot);
    }
    if (this.slots.every((s) => s.disabled)) {
      return Promise.reject(this.noWorkersError());
    }
    return new Promise((resolve, reject) => this.waiters.push({ prefer, resolve, reject }));
  }

  private pickIdle(prefer: string | undefined): Slot | undefined {
    const idle = this.slots.filter((s) => this.ready(s));
    return (prefer !== undefined ? idle.find((s) => s.handles.has(prefer)) : undefined) ?? idle[0];
  }

  private releaseSlot(slot: Slot): void {
    slot.busy = false;
    // A crashed worker's slot was reset already; its replacement starts at 0.
    if (slot.worker?.alive) slot.requests++;
    if (slot.worker?.alive && slot.requests >= this.opts.config.recycleAfterRequests) {
      this.emit({ type: "worker-recycled", slot: slot.index, requests: slot.requests });
      const old = slot.worker;
      this.resetSlot(slot);
      void old.stop().finally(() => this.respawn(slot));
      return;
    }
    this.serveWaiters();
  }

  private serveWaiters(): void {
    // Oldest waiter first; it gets the idle worker that already has its build, if any.
    for (let waiter = this.waiters[0]; waiter; waiter = this.waiters[0]) {
      const slot = this.pickIdle(waiter.prefer);
      if (!slot) return;
      this.waiters.shift();
      slot.busy = true;
      waiter.resolve(slot);
    }
  }

  private resetSlot(slot: Slot): void {
    slot.worker = null;
    slot.requests = 0;
    slot.handles = new Map();
    slot.toRelease = [];
  }

  private async spawnInto(slot: Slot): Promise<void> {
    const started = Date.now();
    const worker = await PobWorker.start({
      install: this.opts.install,
      initPath: join(this.initDir, "init.json"),
      startTimeoutMs: this.opts.config.startTimeoutMs,
      stopGraceMs: this.opts.config.stopGraceMs,
      ...(this.opts.workerEnv ? { env: this.opts.workerEnv } : {}),
    });
    if (this.closed) {
      await worker.stop();
      return;
    }
    const known = this.metaInfo;
    const meta = worker.meta;
    if (
      known &&
      meta &&
      (meta.pobVersion !== known.pobVersion ||
        meta.dataHash !== known.dataHash ||
        meta.dataReleaseId !== known.dataReleaseId)
    ) {
      // E.g. the PoB install was replaced on disk: one pool serves one version.
      await worker.stop();
      throw new CalcServiceError(
        "protocol_mismatch",
        "New calc worker runs another PoB version or data than the pool",
        `${meta.pobVersion}/${meta.dataReleaseId} instead of ${known.pobVersion}/${known.dataReleaseId}`,
      );
    }
    this.metaInfo ??= meta;
    slot.worker = worker;
    slot.startFailures = 0;
    this.emit({
      type: "worker-started",
      slot: slot.index,
      pid: worker.pid,
      ms: Date.now() - started,
    });
    worker.onExit((reason) => this.onWorkerExit(slot, worker, reason));
    this.serveWaiters();
  }

  private onWorkerExit(slot: Slot, worker: PobWorker, reason: string): void {
    this.emit({ type: "worker-exited", slot: slot.index, pid: worker.pid, reason });
    if (slot.worker !== worker || this.closed) return; // recycled or shutting down
    this.resetSlot(slot);
    this.respawn(slot);
  }

  /** Starts a new worker in the slot, with backoff; gives the slot up after maxStartFailures. */
  private respawn(slot: Slot): void {
    if (this.closed) return;
    this.spawnInto(slot).catch((err: unknown) => {
      if (this.closed) return;
      const error =
        err instanceof CalcServiceError
          ? err
          : new CalcServiceError("worker_crashed", "Calc worker failed to start", undefined, {
              cause: err,
            });
      slot.startFailures++;
      this.lastStartError = error;
      this.emit({
        type: "worker-start-failed",
        slot: slot.index,
        attempt: slot.startFailures,
        error,
      });
      if (slot.startFailures >= this.opts.config.maxStartFailures) {
        slot.disabled = true;
        this.emit({ type: "slot-disabled", slot: slot.index, error });
        if (this.slots.every((s) => s.disabled)) {
          for (const w of this.waiters.splice(0)) w.reject(this.noWorkersError());
        }
        return;
      }
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.respawn(slot);
      }, this.opts.config.restartBackoffMs * slot.startFailures);
      this.timers.add(timer);
    });
  }

  private noWorkersError(): CalcServiceError {
    return new CalcServiceError(
      "worker_crashed",
      "No calc worker could be started",
      this.lastStartError?.message,
      { cause: this.lastStartError },
    );
  }

  private emit(event: PoolEvent): void {
    if (this.opts.onEvent) {
      this.opts.onEvent(event);
    } else if (event.type === "release-failed" || event.type === "slot-disabled") {
      // Without a listener these would go unnoticed.
      console.warn(`[calc] ${event.type} in slot ${String(event.slot)}`, event);
    }
  }

  /** Stops all workers, rejects queued requests and removes temporary files. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const w of this.waiters.splice(0)) {
      w.reject(new CalcServiceError("worker_crashed", "Calc pool is closed"));
    }
    await Promise.all(this.slots.map((s) => s.worker?.stop()));
    await rm(this.initDir, { recursive: true, force: true });
  }
}

/** Every requested metric must be in the base calculation; otherwise the request is invalid. */
function assertMetrics(
  base: CalcResultOf<"calc.stats">,
  metrics: readonly string[],
): CalcResultOf<"calc.stats"> {
  const missing = metrics.filter((m) => !Object.hasOwn(base.stats, m));
  if (missing.length > 0) {
    throw new CalcServiceError(
      "invalid_params",
      "Metrics missing in the base calculation",
      missing.join(", "),
    );
  }
  return base;
}

function assertUniqueKeys(keys: readonly string[]): void {
  const dup = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  if (dup.length > 0) {
    throw new CalcServiceError("invalid_params", "Candidate keys must be unique", dup.join(", "));
  }
}

/** Passes the optional overrides on without an `undefined` key (exactOptionalPropertyTypes). */
function overridesOf(p: { overrides?: ConfigOverrides | undefined }): {
  overrides?: ConfigOverrides;
} {
  return p.overrides === undefined ? {} : { overrides: p.overrides };
}
