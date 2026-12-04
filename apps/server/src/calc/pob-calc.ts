import { diffBuildState, PatchPlanError, type ItemTextRenderer } from "@astrolabe/calc-client";
import type { BuildState, CalcOutcome } from "@astrolabe/contracts/build";
import type {
  BuildFormat,
  BuildHandle,
  CalcMethodName,
  CalcParams,
  CalcResult,
  CalcResultOf,
  PobImportView,
} from "@astrolabe/contracts/calc";
import type { ConfigOverrides } from "@astrolabe/contracts/calc";
import type { CalcId, CalcProfileId } from "@astrolabe/contracts/common";
import type { Logger } from "../logger.js";
import type { CalcPort } from "../ports/calc.js";

/** What the adapter needs from the PoB worker pool (`CalcPool` from apps/calc fits). */
export interface CalcRequester {
  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>>;
}

/** A Path of Building build the worker can load, plus the BuildState it contains. */
export interface BaseBuild {
  format: BuildFormat;
  payload: string;
  /** The state `payload` describes; patches are computed from it to the wanted state. */
  state: BuildState;
}

/**
 * Where the starting build of a calculation comes from (a template per class,
 * or an import). Decided outside the adapter; see packages/calc-client README.
 */
export interface BaseBuildProvider {
  baseFor(state: BuildState): Promise<BaseBuild>;
}

export interface PobCalcOptions {
  pool: CalcRequester;
  bases: BaseBuildProvider;
  /** Needed once a state differs from its base in an item; catalog data lives with the caller. */
  renderItem?: ItemTextRenderer;
  logger: Logger;
  /**
   * Most results kept for `getResult`, oldest dropped first; absent = all (a run's results are
   * also stored by `PersistedCalc`). For callers that read each result right after calculating.
   */
  maxResults?: number;
}

/** What a calculation was made with; written into an exported build (see `exportCode`). */
export interface PobExportSettings {
  profile: CalcProfileId;
  overrides?: ConfigOverrides;
  mainSkill?: string;
}

/** Leaves out empty overrides and an absent main skill, which PoB treats as "as saved". */
function exportSettings(settings: PobExportSettings): PobExportSettings {
  const { profile, overrides, mainSkill } = settings;
  return {
    profile,
    ...(overrides === undefined || Object.keys(overrides).length === 0 ? {} : { overrides }),
    ...(mainSkill === undefined ? {} : { mainSkill }),
  };
}

/** Failures that hit every further request on the same build the same way (see `importCode`). */
const ENGINE_DOWN_CODES: ReadonlySet<string> = new Set(["timeout", "worker_crashed"]);
/** Notices PoB gives while loading a pasted build: how many and how long each may be in the answer. */
const MAX_IMPORT_NOTICES = 50;
const MAX_IMPORT_NOTICE_CHARS = 500;

/** The notices cut to a size the answer and the page can hold; the cut is marked, never silent. */
function capNotices(notices: readonly string[]): string[] {
  const cut = notices
    .slice(0, MAX_IMPORT_NOTICES)
    .map((n) =>
      n.length > MAX_IMPORT_NOTICE_CHARS ? `${n.slice(0, MAX_IMPORT_NOTICE_CHARS)} …` : n,
    );
  const more = notices.length - cut.length;
  return more > 0 ? [...cut, `${String(more)} more notices left out`] : cut;
}

/** PoB applied the patch only in part; a result would describe another build than asked for. */
class PatchDivergedError extends Error {
  readonly kind = "patch_diverged";
  constructor(warnings: readonly string[]) {
    super(`PoB did not apply the patch as planned: ${warnings.join("; ")}`);
  }
}

/**
 * CalcPort on the PoB worker pool: loads the base build, patches it to the
 * wanted state and reads `calc.stats` per profile. Every failure becomes a
 * `failed` outcome with its cause; there is no zero or stale value.
 */
export class PobCalc implements CalcPort {
  readonly engine = "pob" as const;
  private closed = false;
  private readonly results = new Map<CalcId, CalcResult>();
  private readonly baseHandles = new Map<string, Promise<BuildHandle>>();

  constructor(private readonly options: PobCalcOptions) {}

  async calculate(input: {
    state: BuildState;
    profiles: readonly CalcProfileId[];
    overrides?: ConfigOverrides;
  }): Promise<Record<CalcProfileId, CalcOutcome>> {
    if (this.closed) throw new Error("PobCalc is closed");
    const outcomes: Record<CalcProfileId, CalcOutcome> = {};
    // Only the player's overrides reach PoB; what the AI puts in `state.config` does not choose the enemy.
    const overrides = input.overrides ?? {};
    let prepared: { handle: BuildHandle; owned: boolean } | { error: CalcOutcome };
    try {
      prepared = await this.prepare(input.state);
    } catch (error) {
      prepared = { error: this.failure(error) };
    }
    try {
      for (const profile of input.profiles) {
        if ("error" in prepared) {
          outcomes[profile] = prepared.error;
          continue;
        }
        try {
          const result = await this.options.pool.request("calc.stats", {
            handle: prepared.handle,
            profile,
            ...(Object.keys(overrides).length === 0 ? {} : { overrides }),
          });
          this.keep(result);
          outcomes[profile] = { status: "ok", calcId: result.calcId };
        } catch (error) {
          outcomes[profile] = this.failure(error);
        }
      }
    } finally {
      if (!("error" in prepared) && prepared.owned) await this.release(prepared.handle);
    }
    return outcomes;
  }

  private keep(result: CalcResult): void {
    this.results.delete(result.calcId);
    this.results.set(result.calcId, result);
    const max = this.options.maxResults;
    if (max === undefined) return;
    for (const id of this.results.keys()) {
      if (this.results.size <= max) break;
      this.results.delete(id);
    }
  }

  async getResult(calcId: CalcId): Promise<CalcResult | undefined> {
    return this.results.get(calcId);
  }

  /**
   * Runs `fn` with a PoB handle of exactly `state` (base build plus patch) and
   * releases it afterwards. For work that needs many calculations on one
   * build, e.g. the tree optimizer.
   */
  async withBuild<T>(state: BuildState, fn: (handle: BuildHandle) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("PobCalc is closed");
    const prepared = await this.prepare(state);
    try {
      return await fn(prepared.handle);
    } finally {
      if (prepared.owned) await this.release(prepared.handle);
    }
  }

  /**
   * The Path of Building build code of exactly `state`, encoded like PoB's own export.
   * With `settings` (the profile and overrides of a result) PoB writes them into the
   * build's Config tab, so the code opens in PoB with that result's numbers; `calcId` is
   * then what PoB calculates for the same build and settings now, to compare with the stored
   * result: `result` (PoB version, game data, profile, main skill and the stats) and its `calcId`.
   * Compare `result`, not `calcId`: the id also hashes PoB's saved XML, whose element and
   * attribute order depends on the worker process, so the same build gets another id each time
   * PoB starts.
   */
  async exportCode(
    state: BuildState,
    settings?: PobExportSettings,
  ): Promise<{ code: string; calcId?: CalcId; result?: CalcResult }> {
    return this.withBuild(state, async (handle) => {
      const exported = await this.options.pool.request("build.export", {
        handle,
        format: "code",
        ...(settings === undefined ? {} : exportSettings(settings)),
      });
      if (settings === undefined) return { code: exported.payload };
      const now = await this.options.pool.request("calc.stats", {
        handle,
        ...exportSettings(settings),
      });
      return { code: exported.payload, calcId: now.calcId, result: now };
    });
  }

  /**
   * A build the player pasted as Path of Building code (F-06): loaded as PoB reads it and
   * calculated for each profile. A code PoB cannot load throws (`build_load_failed` with PoB's
   * reason); a profile PoB cannot calculate is listed as failed, never as zeros.
   */
  async importCode(code: string, profiles: readonly CalcProfileId[]): Promise<PobImportView> {
    if (this.closed) throw new Error("PobCalc is closed");
    const meta = await this.options.pool.request("meta.version", {});
    const loaded = await this.options.pool.request("build.load", { format: "code", payload: code });
    try {
      const calculated: PobImportView["profiles"] = [];
      // A crash or timeout would meet every profile the same way and cost a wait each: the
      // profiles after it are listed as failed for the same reason, without asking again.
      let engineDown: { code: string; message: string } | undefined;
      for (const profile of profiles) {
        if (engineDown !== undefined) {
          calculated.push({ profile, outcome: { status: "failed", error: engineDown } });
          continue;
        }
        try {
          const result = await this.options.pool.request("calc.stats", {
            handle: loaded.handle,
            profile,
          });
          calculated.push({ profile, outcome: { status: "ok", result } });
        } catch (error) {
          const outcome = this.failure(error);
          if (outcome.status === "failed") {
            calculated.push({ profile, outcome });
            if (ENGINE_DOWN_CODES.has(outcome.error.code)) engineDown = outcome.error;
          }
        }
      }
      return {
        pobVersion: meta.pobVersion,
        dataReleaseId: meta.dataReleaseId,
        loadWarnings: capNotices(loaded.warnings),
        profiles: calculated,
      };
    } finally {
      await this.release(loaded.handle);
    }
  }

  /** Frees the cached base handles; call when the server shuts down. */
  async close(): Promise<void> {
    this.closed = true;
    const handles = await Promise.allSettled([...this.baseHandles.values()]);
    this.baseHandles.clear();
    for (const h of handles) if (h.status === "fulfilled") await this.release(h.value);
  }

  private async prepare(state: BuildState): Promise<{ handle: BuildHandle; owned: boolean }> {
    const base = await this.options.bases.baseFor(state);
    const baseHandle = await this.loadBase(base);
    const ops = diffBuildState(base.state, state, {
      ...(this.options.renderItem === undefined ? {} : { renderItem: this.options.renderItem }),
    });
    if (ops.length === 0) return { handle: baseHandle, owned: false };
    const patched = await this.options.pool.request("build.applyPatch", {
      handle: baseHandle,
      ops,
    });
    if (patched.warnings.length > 0) {
      // PoB dropped or changed something: the calculated build is not the wanted one.
      await this.release(patched.handle);
      throw new PatchDivergedError(patched.warnings);
    }
    return { handle: patched.handle, owned: true };
  }

  private loadBase(base: BaseBuild): Promise<BuildHandle> {
    const key = `${base.format}:${base.payload}`;
    let handle = this.baseHandles.get(key);
    if (handle === undefined) {
      handle = this.options.pool
        .request("build.load", { format: base.format, payload: base.payload })
        .then((loaded) => loaded.handle);
      this.baseHandles.set(key, handle);
      // A failed load must not stay cached.
      handle.catch(() => this.baseHandles.delete(key));
    }
    return handle;
  }

  private async release(handle: BuildHandle): Promise<void> {
    try {
      await this.options.pool.request("build.release", { handle });
    } catch (error) {
      this.options.logger.error("could not release a PoB build handle", { error });
    }
  }

  private failure(error: unknown): CalcOutcome {
    const message = error instanceof Error ? error.message : String(error);
    const kind = (error as { kind?: unknown } | null)?.kind;
    const code =
      error instanceof PatchPlanError
        ? "patch_plan"
        : typeof kind === "string" && kind.length > 0
          ? kind
          : "calc_failed";
    this.options.logger.error("calculation failed", { code, error });
    return { status: "failed", error: { code, message: message || "Calculation failed" } };
  }
}
