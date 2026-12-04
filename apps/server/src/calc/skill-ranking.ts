import { createHash, randomUUID } from "node:crypto";
import type { BuildState, CalcOutcome } from "@astrolabe/contracts/build";
import type { CalcResult } from "@astrolabe/contracts/calc";
import {
  SkillRankingClasses,
  SkillRankingView,
  type SkillRankingEntry,
  type SkillRankingJob,
  type SkillRankingRequest,
} from "@astrolabe/contracts/calc";
import type { CharacterClass, Gem } from "@astrolabe/contracts/catalog";
import type { CalcId, CalcProfileId, GemId } from "@astrolabe/contracts/common";
import { ForgeError, MAX_ERROR_MESSAGE_CHARS } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { CatalogPort } from "../ports/catalog.js";

/*
 * Skill ranking of a class (page Skill Ranking, no AI): every main skill of the data release
 * measured by PoB on the S3 skeleton without passives (`PobSkeleton.bareSkeleton`). A ranking
 * takes minutes (hundreds of skills, each with a placeholder weapon search), so it runs as a job
 * like the upgrade review. A finished ranking is kept per class (`RankingCache`, in the app the
 * database) and answered again while PoB, data release and settings stay the same; the page shows
 * when it was measured and can ask to measure again.
 */

/** What the ranking needs of the skeleton (see `PobSkeleton.bareSkeleton`). */
export interface BareSkeleton {
  bareSkeleton(input: {
    request: {
      preferences: { priorities: Record<string, never> };
      calcOverrides: Record<string, never>;
    };
    classId: string;
    mainSkillId: GemId;
  }): Promise<{ state: BuildState; outcome: CalcOutcome; calcProfile: CalcProfileId }>;
}

export interface SkillRankingSettings {
  /** Gem kinds of the release that make a main skill (stages.json skillRanking.gemKinds). */
  gemKinds: readonly string[];
  /** A ranked gem carries one of these tags (stages.json skillRanking.anyTags); absent = any. */
  anyTags?: readonly string[];
  /** PoB outputs listed per skill (stages.json skillRanking.stats). */
  stats: readonly string[];
  /** Character level of the skeleton (stages.json s3.level). */
  level: number;
  /** The calc profile the skeleton measures with (stages.json s3.calcProfiles[0]). */
  calcProfile: CalcProfileId;
  /** Skills measured at the same time. */
  concurrency: number;
}

export interface SkillRankingOptions {
  skeleton: BareSkeleton;
  getResult(calcId: CalcId): Promise<CalcResult | undefined>;
  catalog: CatalogPort;
  /** The PoB version every result must come from. */
  pobVersion: string;
  settings: SkillRankingSettings;
  logger: Logger;
  now?: () => Date;
}

export interface RankingRun {
  signal: AbortSignal;
  onProgress(done: number, total: number): void;
}

/**
 * Results the ranking's PobCalc keeps (`PobCalcOptions.maxResults`). Each skill's result is read
 * right after its calculation, so this only has to outlast the calculations running meanwhile; a
 * result that is gone all the same makes the skill a failed entry, never a wrong number.
 */
export const RANKING_KEPT_RESULTS = 256;

/** Finished jobs kept for `get`; older ones are forgotten (the page only asks for its newest). */
const KEPT_JOBS = 4;
/** Error code of a job that a ranking of another class replaced. */
export const RANKING_CANCELLED = "ranking_cancelled";

/** The reason of a failure with the reasons it carries (`cause`), e.g. PoB's own; cut to size. */
const messageOf = (cause: unknown): string => {
  const parts: string[] = [];
  let current: unknown = cause;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const text = (current as { message?: unknown }).message;
    if (typeof text === "string" && text.trim() !== "" && !parts.includes(text.trim())) {
      parts.push(text.trim());
    }
    current = (current as { cause?: unknown }).cause;
  }
  const message = parts.length === 0 ? "no reason given" : parts.join(": ");
  return message.slice(0, MAX_ERROR_MESSAGE_CHARS);
};

/** The classes of the release, by name (GET /api/skill-ranking/classes). */
export function rankingClasses(catalog: CatalogPort): SkillRankingClasses {
  return SkillRankingClasses.parse({
    dataReleaseId: catalog.dataReleaseId,
    classes: catalog
      .list("characterClass")
      .map((e) => e.entity as CharacterClass)
      .map((c) => ({ id: c.id, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "en")),
  });
}

/** Ranks the skills of one class; one entry per gem, a skill PoB cannot measure is listed as failed. */
export class SkillRanker {
  constructor(private readonly options: SkillRankingOptions) {}

  /** Throws `invalid_request` for a class the release does not have. */
  check(request: SkillRankingRequest): void {
    if (this.options.catalog.get({ kind: "characterClass", id: request.classId }) === undefined) {
      throw new ForgeError("invalid_request", `The data release has no class ${request.classId}.`);
    }
  }

  /** The gems ranked: those of the configured kinds and tags, by name. */
  private gems(): Gem[] {
    const { gemKinds, anyTags } = this.options.settings;
    const kinds = new Set(gemKinds);
    const tags = anyTags === undefined ? undefined : new Set(anyTags);
    return this.options.catalog
      .list("gem")
      .map((e) => e.entity as Gem)
      .filter((g) => kinds.has(g.kind) && (tags === undefined || g.tags.some((t) => tags.has(t))))
      .sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id));
  }

  async rank(request: SkillRankingRequest, run: RankingRun): Promise<SkillRankingView> {
    this.check(request);
    const { settings } = this.options;
    const gems = this.gems();
    if (gems.length === 0) {
      // A config that fits no gem of this release: the setup's fault, not the player's request.
      throw new Error(
        `The data release has no gems of the kinds ${settings.gemKinds.join(", ")} with the configured tags.`,
      );
    }
    const entries = new Array<SkillRankingEntry | undefined>(gems.length);
    let next = 0;
    let done = 0;
    run.onProgress(0, gems.length);
    const worker = async (): Promise<void> => {
      while (next < gems.length) {
        run.signal.throwIfAborted();
        const index = next;
        next += 1;
        const gem = gems[index] as Gem;
        entries[index] = await this.measure(request, gem);
        done += 1;
        run.onProgress(done, gems.length);
      }
    };
    const workers = Array.from({ length: Math.min(settings.concurrency, gems.length) }, worker);
    await Promise.all(workers);
    run.signal.throwIfAborted();
    return {
      pobVersion: this.options.pobVersion,
      dataReleaseId: this.options.catalog.dataReleaseId,
      classId: request.classId,
      calcProfile: settings.calcProfile,
      measuredAt: (this.options.now?.() ?? new Date()).toISOString(),
      level: settings.level,
      stats: [...settings.stats],
      entries: entries.filter((e): e is SkillRankingEntry => e !== undefined),
    };
  }

  /** One skill on the skeleton; every failure becomes a failed entry with its reason. */
  private async measure(request: SkillRankingRequest, gem: Gem): Promise<SkillRankingEntry> {
    const head = { gemId: gem.id, name: gem.name, kind: gem.kind };
    try {
      return { ...head, outcome: await this.outcomeOf(request, gem) };
    } catch (cause) {
      this.options.logger.warn("skill ranking: skill not measured", {
        gemId: gem.id,
        error: cause,
      });
      return { ...head, outcome: { status: "failed", message: messageOf(cause) } };
    }
  }

  private async outcomeOf(
    request: SkillRankingRequest,
    gem: Gem,
  ): Promise<SkillRankingEntry["outcome"]> {
    const { skeleton, getResult, catalog, pobVersion, settings } = this.options;
    const failed = (message: string) => ({ status: "failed" as const, message });
    const { state, outcome, calcProfile } = await skeleton.bareSkeleton({
      request: { preferences: { priorities: {} }, calcOverrides: {} },
      classId: request.classId,
      mainSkillId: gem.id,
    });
    if (outcome.status === "failed") return failed(messageOf(outcome.error));
    const result = await getResult(outcome.calcId);
    if (result === undefined) return failed("Path of Building's result was not found.");
    if (
      calcProfile !== settings.calcProfile ||
      result.pobVersion !== pobVersion ||
      result.dataReleaseId !== catalog.dataReleaseId ||
      result.calcProfile !== settings.calcProfile
    ) {
      return failed(
        `Measured with PoB ${result.pobVersion}, data ${result.dataReleaseId}, profile ${result.calcProfile} instead of the ranking's.`,
      );
    }
    const main = state.skills.find((s) => s.role === "main" && s.gem.gemId === gem.id);
    if (main === undefined) return failed("The measured build does not have this skill.");
    const weapon = state.items.find((i) => i.item.kind === "crafted")?.item;
    const stats = Object.fromEntries(
      settings.stats.flatMap((s) => {
        const value = result.stats[s];
        return value === undefined ? [] : [[s, value] as const];
      }),
    );
    return {
      status: "ok",
      gemLevel: main.gem.level,
      ...(weapon?.kind === "crafted" ? { weaponBaseId: weapon.baseItemId } : {}),
      stats,
      source: {
        kind: "pob",
        pobVersion: result.pobVersion,
        dataReleaseId: result.dataReleaseId,
        calcProfile: result.calcProfile,
        calcId: result.calcId,
      },
    };
  }
}

export type RankingRunner = (
  request: SkillRankingRequest,
  run: RankingRun,
) => Promise<SkillRankingView>;

/** Where finished rankings are kept (per class); `undefined` from `load` = none kept. */
export interface RankingCache {
  load(classId: string): SkillRankingView | undefined;
  save(view: SkillRankingView): void;
}

/** Rankings kept in memory until the app restarts. */
export function memoryRankings(): RankingCache {
  const kept = new Map<string, SkillRankingView>();
  return { load: (classId) => kept.get(classId), save: (view) => kept.set(view.classId, view) };
}

/**
 * Rankings kept in the app's database under a key of class, PoB version, data release and
 * `settingsKey` (what else decides the numbers), so a restart does not measure again. A stored
 * ranking that no longer fits the contract is logged and measured again; a failed save is logged.
 */
export function storedRankings(options: {
  store: {
    loadSkillRanking(key: string): unknown;
    saveSkillRanking(key: string, view: unknown, at: string): void;
  };
  pobVersion: string;
  dataReleaseId: string;
  settingsKey: string;
  logger: Logger;
}): RankingCache {
  const { store, logger } = options;
  const keyOf = (classId: string) =>
    createHash("sha256")
      .update(
        JSON.stringify([classId, options.pobVersion, options.dataReleaseId, options.settingsKey]),
      )
      .digest("hex");
  return {
    load: (classId) => {
      try {
        const stored = store.loadSkillRanking(keyOf(classId));
        if (stored === undefined) return undefined;
        const view = SkillRankingView.safeParse(stored);
        if (view.success) return view.data;
        logger.error("a stored skill ranking is unreadable and is measured again", {
          classId,
          error: view.error,
        });
      } catch (error) {
        logger.error("a stored skill ranking could not be read and is measured again", {
          classId,
          error,
        });
      }
      return undefined;
    },
    save: (view) => {
      try {
        store.saveSkillRanking(keyOf(view.classId), view, view.measuredAt);
      } catch (error) {
        // The ranking is shown all the same; only the next start measures again.
        logger.error("a skill ranking could not be stored", { classId: view.classId, error });
      }
    },
  };
}

/**
 * Rankings as jobs: `start` answers at once, `get` tells the state. A ranking of the class that
 * already runs is not started twice; one of another class cancels it (the page shows one class).
 * A kept ranking is answered at once, unless the request asks to measure again.
 */
export class SkillRankingJobs {
  private readonly jobs = new Map<string, SkillRankingJob>();
  private running: { id: string; key: string; controller: AbortController } | undefined;
  private readonly cache: RankingCache;
  private readonly newId: () => string;
  private readonly validate: (request: SkillRankingRequest) => void;

  constructor(
    private readonly runner: RankingRunner,
    private readonly logger: Logger,
    options: {
      cache?: RankingCache;
      /** Refuses a request before anything is cancelled (e.g. an unknown class); throws. */
      validate?: (request: SkillRankingRequest) => void;
      newId?: () => string;
    } = {},
  ) {
    this.cache = options.cache ?? memoryRankings();
    this.validate = options.validate ?? (() => undefined);
    this.newId = options.newId ?? (() => `ranking-${randomUUID()}`);
  }

  start(request: SkillRankingRequest): SkillRankingJob {
    this.validate(request);
    const key = request.classId;
    const known = request.remeasure === true ? undefined : this.cache.load(key);
    if (known !== undefined) {
      const job: SkillRankingJob = { jobId: this.newId(), status: "done", view: known };
      this.set(job);
      return job;
    }
    if (this.running?.key === key) {
      const current = this.jobs.get(this.running.id);
      if (current !== undefined) return current;
    }
    this.running?.controller.abort(new Error("A ranking of another class replaced this one."));
    const id = this.newId();
    const controller = new AbortController();
    this.running = { id, key, controller };
    const job: SkillRankingJob = { jobId: id, status: "running", done: 0, total: 0 };
    this.set(job);
    this.runner(request, {
      signal: controller.signal,
      onProgress: (done, total) => {
        if (!controller.signal.aborted) this.set({ jobId: id, status: "running", done, total });
      },
    }).then(
      (view) => {
        const checked = SkillRankingView.safeParse(view);
        if (!checked.success) {
          this.logger.error("skill ranking answer invalid", { jobId: id, error: checked.error });
          this.finish({
            jobId: id,
            status: "failed",
            error: {
              code: "stored_data_invalid",
              message: "The skill ranking returned an unexpected answer.",
            },
          });
          return;
        }
        this.cache.save(checked.data);
        this.finish({ jobId: id, status: "done", view: checked.data });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) {
          this.finish({
            jobId: id,
            status: "failed",
            error: {
              code: RANKING_CANCELLED,
              message: "A ranking of another class replaced this one.",
            },
          });
          return;
        }
        this.logger.error("skill ranking failed", { jobId: id, error: cause });
        this.finish({
          jobId: id,
          status: "failed",
          error:
            cause instanceof ForgeError
              ? { code: cause.code, message: messageOf(cause) }
              : {
                  code: "calc_unavailable",
                  message: `Path of Building could not rank the skills: ${messageOf(cause)}`,
                },
        });
      },
    );
    return job;
  }

  get(jobId: string): SkillRankingJob | undefined {
    return this.jobs.get(jobId);
  }

  private finish(job: SkillRankingJob): void {
    if (this.running?.id === job.jobId) this.running = undefined;
    this.set(job);
  }

  private set(job: SkillRankingJob): void {
    this.jobs.delete(job.jobId);
    this.jobs.set(job.jobId, job);
    for (const id of this.jobs.keys()) {
      if (this.jobs.size <= KEPT_JOBS) break;
      if (id !== this.running?.id) this.jobs.delete(id);
    }
  }
}
