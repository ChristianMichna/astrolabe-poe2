import { treeBackdropSource, treeIconSource } from "./tree-icons/source.js";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseOptimizerConfig } from "@astrolabe/optimizer";
import {
  createForgePipeline,
  DiscoveryConfig,
  StageConfig,
  type SynergyPort,
} from "@astrolabe/agents";
import { loadOrCreateAccessToken } from "./access-token.js";
import { CalcFake } from "./calc/calc-fake.js";
import { CalcNone, catalogOnlyReason, pobMismatch } from "./calc/calc-none.js";
import { ClassBaseBuilds, type BaseBuildSource } from "./calc/base-builds.js";
import { PersistedCalc } from "./calc/persisted-calc.js";
import { TreeEditor } from "./calc/tree-editor.js";
import { PobCalc, type CalcRequester } from "./calc/pob-calc.js";
import type { ItemTextRenderer } from "@astrolabe/calc-client";
import { createItemRenderer } from "./calc/item-text.js";
import { fakeItemPower, ItemPowerService } from "./calc/item-power.js";
import { PobSkeleton, type PobSkeletonOptions } from "./calc/skeleton.js";
import {
  RANKING_KEPT_RESULTS,
  rankingClasses,
  SkillRanker,
  SkillRankingJobs,
  storedRankings,
} from "./calc/skill-ranking.js";
import { importExampleGuides } from "./guides/example-guides.js";
import { reloadExampleGuides, type ExampleGuidesGithub } from "./guides/example-reload.js";
import {
  createCraft,
  createEconomy,
  type EconomySettings,
  type PriceSource,
} from "./tools/craft-economy.js";
import type { CalcPort } from "./ports/calc.js";
import type { CatalogPort } from "./ports/catalog.js";
import { loadCatalogRelease } from "./catalog/memory-catalog.js";
import { loadForgeConfig } from "./config/forge-config.js";
import { ForgeEngine } from "./engine/forge-engine.js";
import { createApp, LOOPBACK_HOST, type AppOptions } from "./http/app.js";
import { loadUpgradeReviewConfig } from "./review/upgrade-config.js";
import { checkItem } from "./review/item-check.js";
import { reviewUpgrades } from "./review/upgrades.js";
import { UpgradeReviewJobs } from "./review/upgrade-jobs.js";
import { RespecPlanJobs } from "./review/respec-jobs.js";
import { planRespecOnPob } from "./review/respec-plan.js";
import type { Logger } from "./logger.js";
import { createPocPipeline } from "./pipelines/poc-pipeline.js";
import { createGuideRevalidate } from "./tools/guide-revalidate.js";
import { createGuideRemeasure, type GuideRemeasureDeps } from "./tools/guide-remeasure.js";
import { GuideSweeper, type GuideSweepDeps } from "./tools/guide-sweep.js";
import { loadRemeasureSettings } from "./config/remeasure-config.js";
import { RunStore } from "./store/run-store.js";
import {
  POOL_SAMPLE_RETENTION_DAYS,
  TelemetryRecorder,
  type PoolTelemetrySink,
} from "./telemetry.js";
import { existsSync } from "node:fs";
import { DataReleaseId } from "@astrolabe/contracts/common";
import type { SynergyCandidateSource } from "./ports/synergy.js";
import { carryNotesForward, type CarryReport } from "./synergy/carry-notes.js";
import { loadMechanicsIndex } from "./synergy/mechanics-index.js";
import { AlternativesService } from "./alternatives/alternatives-service.js";
import { SynergyService } from "./synergy/synergy-service.js";
import { SynergyStore } from "./synergy/synergy-store.js";
import { parseAlternativesConfig, type AlternativesConfig } from "@astrolabe/alternatives";
import {
  createSynergyCandidateSource,
  parseSynergyConfig,
  SynergyLimitError,
} from "@astrolabe/synergy";
import { ForgeError } from "./engine/errors.js";
import { loadReleaseForRevalidation } from "./tools/revalidate.js";

/** The PoB worker pool as the server uses it (`CalcPool` from apps/calc fits). */
export type PobPool = CalcRequester & BaseBuildSource & { close(): Promise<void> };

/** The part of a stored guide the sweep reads before deciding whether a check is needed. */
/** The revision of a stored guide; a stored patch check of another revision is made again. */
const GuideRevision = z.object({ metadata: z.object({ revision: z.int().nonnegative() }) });
const BuiltWith = z.object({ metadata: z.object({ dataReleaseId: z.string() }) });
/** The part of a stored guide that says which Path of Building measured it. */
const MeasuredWith = z.object({
  metadata: z.object({ pobVersion: z.string(), revision: z.int().nonnegative() }),
});

/** Default local port; the .mcpb bridge uses the same default. */
export const DEFAULT_PORT = 47615;

export interface StartOptions {
  port: number;
  /** SQLite file for runs and events. */
  databasePath: string;
  /** Directory of an unpacked data release (manifest.json + shards). */
  catalogDir: string;
  /** config/forge/forge.json */
  configPath: string;
  /** config/agents/stages.json (settings of the planning stages) */
  stagesConfigPath: string;
  /**
   * "fake" (calc-fake: fantasy values, only for logic tests) must be chosen
   * explicitly so such values never appear by accident. The real engine is
   * the PoB worker pool the caller starts (apps/calc `startCalcPool`); with it
   * the real pipeline "forge" is the default and S3 measures skeleton builds.
   */
  calc:
    | "fake"
    | "none"
    | { engine: "pob"; pool: PobPool; optimizerConfigPath: string; pobVersion: string };
  /** config/crafting/sim.json; enables the MCP tool craft_simulate. */
  craftConfigPath?: string;
  /** Market prices (poe.ninja); enables economy_price and crafting costs. Absent = no price tool. */
  economy?: EconomySettings;
  /**
   * config/calc/remeasure.json; with `releasesDir`, the sweep also re-measures guides measured with
   * another Path of Building version (F-19). Not used with calc-fake.
   */
  remeasureConfigPath?: string;
  /**
   * config/review/upgrades.json: settings of the build review's upgrade paths (F-18,
   * POST /api/pob/upgrades). Not used with calc-fake; without it the route says it is not configured.
   */
  reviewConfigPath?: string;
  /** Directory with unpacked data releases (one folder per release id); enables guide_revalidate. */
  releasesDir?: string;
  /** The PathOfBuilding-PoE2 folder (holds `src/`); its passive tree sheets give the node icons (`/api/tree/icons.*`). */
  pobRoot?: string;
  /** Folder of guide files (`GuideFile`) imported on start when the store lacks them (example guides). */
  exampleGuidesDir?: string;
  /** Lets the player reload the example guides from GitHub on request; absent = only from `exampleGuidesDir`. */
  exampleGuidesGithub?: ExampleGuidesGithub;
  /**
   * Synergy candidate generation (packages/synergy, ADR-0008). Without it synergy_lookup still
   * exists and answers that candidates cannot be generated.
   */
  synergySource?: SynergyCandidateSource;
  /**
   * config/synergy/candidates.json; enables candidate generation with packages/synergy. Give this
   * or `synergySource`, not both.
   */
  synergyConfigPath?: string;
  /**
   * config/synergy/discovery.json: thresholds of the S7 synergy scan (packages/agents). Without
   * it S7 records that no synergy library is loaded and measures nothing.
   */
  synergyDiscoveryConfigPath?: string;
  /**
   * config/alternatives/similarity.json: weights of the alternatives catalog (packages/alternatives,
   * F-27). Without it the alternatives_lookup tool does not exist.
   */
  alternativesConfigPath?: string;
  /**
   * Receives the PoB pool's `batch-timed` events for the run telemetry; the caller starts the pool
   * with an `onEvent` that passes them on, the server binds its recorder when it is up.
   */
  poolTelemetry?: PoolTelemetrySink;
  allowedOrigins: readonly string[];
  /** File with the per-installation access token (created if missing). */
  tokenFile: string;
  logger: Logger;
}

/**
 * Loads config and catalog, opens the store and listens on 127.0.0.1. The
 * server owns the PoB pool it is given: it closes it on shutdown and when
 * startup fails.
 */
export async function startServer(
  options: StartOptions,
): Promise<{ app: FastifyInstance; store: RunStore; url: string }> {
  try {
    return await startServerOwningPool(options);
  } catch (error) {
    if (typeof options.calc === "object") {
      try {
        await options.calc.pool.close();
      } catch (closeError) {
        options.logger.error("could not close the calc pool after a failed start", {
          error: closeError,
        });
      }
    }
    throw error;
  }
}

async function startServerOwningPool(
  options: StartOptions,
): Promise<{ app: FastifyInstance; store: RunStore; url: string }> {
  const config = await loadForgeConfig(options.configPath);
  const stages = await loadStageConfig(options.stagesConfigPath);
  // Checked before anything is written: a bad synergy config must not fail after notes moved.
  const synergySource = await synergySourceOf(options);
  const discovery = await discoveryOf(options);
  const alternativesConfig = await alternativesConfigOf(options);
  const catalog = await loadCatalogRelease(options.catalogDir);
  const accessToken = await loadOrCreateAccessToken(options.tokenFile);
  const store = new RunStore(options.databasePath, options.logger);
  let synergyStore: SynergyStore | undefined;
  try {
    synergyStore = new SynergyStore(options.databasePath);
    return await startWithStores(options, {
      config,
      stages,
      catalog,
      accessToken,
      store,
      synergyStore,
      synergySource,
      discovery,
      alternativesConfig,
    });
  } catch (error) {
    // Open SQLite handles would lock the database file on Windows (tests, updates).
    closeAll(options.logger, [() => synergyStore?.close(), () => store.close()]);
    throw error;
  }
}

async function startWithStores(
  options: StartOptions,
  ready: {
    config: Awaited<ReturnType<typeof loadForgeConfig>>;
    stages: StageConfig;
    catalog: Awaited<ReturnType<typeof loadCatalogRelease>>;
    accessToken: Awaited<ReturnType<typeof loadOrCreateAccessToken>>;
    store: RunStore;
    synergyStore: SynergyStore;
    synergySource: SynergyCandidateSource | undefined;
    discovery: SynergyPort["discovery"] | undefined;
    alternativesConfig: AlternativesConfig | undefined;
  },
): Promise<{ app: FastifyInstance; store: RunStore; url: string }> {
  const {
    config,
    stages,
    catalog,
    accessToken,
    store,
    synergyStore,
    synergySource,
    discovery,
    alternativesConfig,
  } = ready;
  const synergy = await startSynergy(options, catalog, synergyStore, store, stages, synergySource);
  const alternatives =
    alternativesConfig === undefined
      ? undefined
      : new AlternativesService({
          catalog,
          config: alternativesConfig,
          mechanics: () => synergy.mechanicsIndex(),
        });
  if (options.exampleGuidesDir !== undefined) {
    await importExampleGuides(options.exampleGuidesDir, store, options.logger, () => new Date());
  }
  let calc: CalcPort;
  let pobCalc: PobCalc | undefined;
  let skeleton: PobSkeleton | undefined;
  let itemPower: ItemPowerService | undefined;
  let review: { pool: PobPool; renderItem: ItemTextRenderer } | undefined;
  let treeEditorPool: PobPool | undefined;
  let skillRanking: AppOptions["skillRanking"];
  let rankingCalc: PobCalc | undefined;
  let skillRankingUnavailableReason: string | undefined;
  // Catalog-only mode: no engine, or the installed PoB does not fit the data release.
  let catalogOnly: string | undefined;
  if (options.calc === "none") {
    catalogOnly = catalogOnlyReason({
      pobVersion: undefined,
      releasePobVersion: catalog.release?.pobVersion,
    });
  } else if (
    options.calc !== "fake" &&
    pobMismatch(options.calc.pobVersion, catalog.release?.pobVersion)
  ) {
    catalogOnly = catalogOnlyReason({
      pobVersion: options.calc.pobVersion,
      releasePobVersion: catalog.release?.pobVersion,
    });
  }
  if (catalogOnly !== undefined) {
    options.logger.info(catalogOnly, { dataReleaseId: catalog.dataReleaseId });
    // Stored results of earlier runs stay readable; only new calculations are refused.
    calc = new PersistedCalc(new CalcNone(catalogOnly), store);
  } else if (options.calc === "fake") {
    options.logger.info("calc engine is calc-fake: values are not from Path of Building", {
      dataReleaseId: catalog.dataReleaseId,
    });
    calc = new PersistedCalc(new CalcFake({ dataReleaseId: catalog.dataReleaseId }), store);
    itemPower = fakeItemPower(catalog.dataReleaseId);
  } else {
    if (options.calc === "none") throw new Error("catalog-only mode always has a reason");
    const { pool, optimizerConfigPath } = options.calc;
    const renderItem = createItemRenderer(catalog);
    review = { pool, renderItem };
    treeEditorPool = pool;
    const pob = new PobCalc({
      pool,
      bases: new ClassBaseBuilds(pool),
      renderItem,
      logger: options.logger,
    });
    pobCalc = pob;
    calc = new PersistedCalc(pob, store);
    itemPower = new ItemPowerService({
      requester: pool,
      withBuild: (state, fn) => pob.withBuild(state, fn),
      renderItem,
    });
    const skeletonOptions: PobSkeletonOptions = {
      pob: pobCalc,
      pool,
      calc,
      catalog,
      optimizerConfig: await loadOptimizerConfig(optimizerConfigPath),
      settings: {
        ...stages.s3,
        maxGemLevel: stages.maxGemLevel,
        attributes: stages.attributes,
        ascendancyPoints: s3AscendancyPoints(stages, catalog, options.logger),
      },
      ...(stages.minion === undefined ? {} : { minion: stages.minion }),
      ...(stages.priorities === undefined ? {} : { priorities: stages.priorities }),
      ...(stages.s5 === undefined
        ? {}
        : {
            target: {
              calcProfiles: stages.s5.calcProfiles,
              objective: stages.s5.objective,
              unsupportedMods: stages.s5.unsupportedMods,
              unsupportedMaxRounds: stages.s5.unsupportedMaxRounds,
              ...(stages.s5.warmRefineRounds === undefined
                ? {}
                : { warmRefineRounds: stages.s5.warmRefineRounds }),
            },
          }),
      ...(stages.s6 === undefined
        ? {}
        : {
            progression: {
              calcProfiles: stages.s6.calcProfiles,
              objective: stages.s6.objective,
              ...(stages.s6.respec === undefined
                ? {}
                : {
                    respec: {
                      maxRespecs: stages.s6.respec.maxRespecs,
                      maxRefund: stages.s6.respec.maxRefund,
                      metric: stages.s6.respec.metric,
                    },
                  }),
            },
          }),
      logger: options.logger,
    };
    skeleton = new PobSkeleton(skeletonOptions);
    if (stages.skillRanking === undefined) {
      skillRankingUnavailableReason =
        "The skill ranking is not configured (stages.json skillRanking).";
    } else {
      // The ranking measures thousands of builds: its results stay out of the run database, and
      // its own PobCalc keeps only the newest (each skill's result is read right after it).
      const ownCalc = new PobCalc({
        pool,
        bases: new ClassBaseBuilds(pool),
        renderItem,
        logger: options.logger,
        maxResults: RANKING_KEPT_RESULTS,
      });
      rankingCalc = ownCalc;
      const ranker = new SkillRanker({
        skeleton: new PobSkeleton({ ...skeletonOptions, pob: ownCalc, calc: ownCalc }),
        getResult: (id) => ownCalc.getResult(id),
        catalog,
        pobVersion: options.calc.pobVersion,
        settings: {
          gemKinds: stages.skillRanking.gemKinds,
          ...(stages.skillRanking.anyTags === undefined
            ? {}
            : { anyTags: stages.skillRanking.anyTags }),
          stats: stages.skillRanking.stats,
          level: stages.s3.level,
          // stages.json requires at least one profile (min 1), as the skeleton assumes too.
          calcProfile: stages.s3.calcProfiles[0] as (typeof stages.s3.calcProfiles)[number],
          concurrency: stages.skillRanking.concurrency,
        },
        logger: options.logger,
      });
      skillRanking = {
        jobs: new SkillRankingJobs((r, run) => ranker.rank(r, run), options.logger, {
          validate: (r) => ranker.check(r),
          cache: storedRankings({
            store,
            pobVersion: options.calc.pobVersion,
            dataReleaseId: catalog.dataReleaseId,
            // Everything in the stage config that decides the skeleton's numbers.
            settingsKey: JSON.stringify([
              stages.skillRanking,
              stages.s3,
              stages.maxGemLevel,
              stages.attributes,
              stages.minion ?? null,
            ]),
            logger: options.logger,
          }),
        }),
        classes: () => rankingClasses(catalog),
      };
    }
  }
  // The profiles numbers of a run may come from: the PoC's and, with PoB, the stages'.
  const stageProfiles =
    pobCalc === undefined
      ? []
      : [
          ...stages.s3.calcProfiles,
          ...(stages.s5?.calcProfiles ?? []),
          ...(stages.s6?.calcProfiles ?? []),
          ...(stages.s7?.calcProfiles ?? []),
        ];
  // The extra endgame profiles of S7 are stored results too, but calc_evaluate does not compute them.
  const knownProfiles = [
    ...new Set([
      ...config.pipelines.poc.calcProfiles,
      ...stageProfiles,
      ...(pobCalc === undefined ? [] : (stages.s7?.extraCalcProfiles?.endgame ?? [])),
    ]),
  ];
  const economy =
    options.economy === undefined
      ? undefined
      : await createEconomy(options.economy, catalog, options.logger);
  const craft =
    options.craftConfigPath === undefined
      ? undefined
      : await createCraft(options.craftConfigPath, catalog, economy, options.logger);
  const synergyPort =
    discovery === undefined ? undefined : synergyPortOf(discovery, synergy, synergyStore);
  const telemetry = new TelemetryRecorder(store, options.logger);
  try {
    const cutoff = new Date(Date.now() - POOL_SAMPLE_RETENTION_DAYS * 86_400_000).toISOString();
    store.pruneTelemetry(cutoff);
  } catch (error) {
    // Old batches stay a little longer; the run is not affected.
    options.logger.warn("old pool telemetry could not be deleted", { error });
  }
  options.poolTelemetry?.bind(telemetry);
  const engine = new ForgeEngine({
    telemetry,
    ...(synergyPort === undefined ? {} : { synergy: synergyPort }),
    ...(catalogOnly === undefined ? {} : { catalogOnlyReason: catalogOnly }),
    store,
    catalog,
    calc,
    config,
    logger: options.logger,
    ...(skeleton === undefined ? {} : { skeleton, target: skeleton, progression: skeleton }),
    ...(craft === undefined ? {} : { craft: { simulate: craft } }),
    ...(itemPower === undefined ? {} : { itemPower }),
    ...(economy === undefined
      ? {}
      : {
          economy: {
            price: async (input) => {
              const answer = await economy.price(input);
              if (answer.freshness === "stale") {
                options.logger.error(
                  "prices come from an older price book because the refresh failed",
                  {
                    fetchedAt: answer.fetchedAt,
                    refreshError: answer.refreshError,
                  },
                );
              }
              return {
                league: answer.league,
                inCurrencyItemId: answer.inCurrencyItemId,
                freshness: answer.freshness,
                prices: answer.prices,
              };
            },
          },
        }),
    pipelines: [createPocPipeline(config.pipelines.poc), createForgePipeline(stages)],
    calcProfiles: knownProfiles,
  });
  const guideRevalidate =
    options.releasesDir === undefined
      ? undefined
      : createGuideRevalidate({
          findGuide: (id) => store.findGuide(id),
          releasesDir: options.releasesDir,
          // the release the server runs with counts as installed even outside the releases folder
          otherReleaseDirs: { [catalog.dataReleaseId]: options.catalogDir },
          now: () => new Date(),
          logger: options.logger,
        });
  // Which PoB guides should be measured with: the engine's, or in catalog-only mode the one the
  // data release needs (then the re-measurement is recorded as not possible). calc-fake has none.
  let remeasureTarget: { pobVersion: string; engine: GuideRemeasureDeps["engine"] } | undefined;
  if (catalogOnly !== undefined) {
    const wanted = catalog.release?.pobVersion;
    if (wanted !== undefined)
      remeasureTarget = { pobVersion: wanted, engine: { unavailable: catalogOnly } };
  } else if (typeof options.calc === "object") {
    remeasureTarget = { pobVersion: options.calc.pobVersion, engine: { calc } };
  }
  let remeasure: GuideSweepDeps["remeasure"];
  if (
    guideRevalidate !== undefined &&
    options.remeasureConfigPath !== undefined &&
    remeasureTarget !== undefined
  ) {
    const target = remeasureTarget;
    const settings = await loadRemeasureSettings(options.remeasureConfigPath);
    remeasure = {
      pobVersion: target.pobVersion,
      settingsVersion: settings.version,
      measuredWith: (id) => {
        const parsed = MeasuredWith.safeParse(store.findGuide(id));
        return parsed.success ? parsed.data.metadata : undefined;
      },
      run: createGuideRemeasure({
        findGuide: (id) => store.findGuide(id),
        engine: target.engine,
        pobVersion: target.pobVersion,
        settings,
        now: () => new Date(),
        logger: options.logger,
      }),
    };
  }
  const sweeper =
    guideRevalidate === undefined
      ? undefined
      : new GuideSweeper({
          listGuideIds: () => store.listGuideIds(),
          revalidate: guideRevalidate,
          builtWith: (id) => {
            const parsed = BuiltWith.safeParse(store.findGuide(id));
            return parsed.success ? parsed.data.metadata.dataReleaseId : undefined;
          },
          revisionOf: (id) => {
            const parsed = GuideRevision.safeParse(store.findGuide(id));
            return parsed.success ? parsed.data.metadata.revision : undefined;
          },
          save: (guideId, to, outcome, at, r) => store.savePatchCheck(guideId, to, outcome, at, r),
          remove: (guideId, to) => store.deletePatchCheck(guideId, to),
          list: (to) => store.listPatchChecks(to),
          currentReleaseId: catalog.dataReleaseId,
          ...(remeasure === undefined ? {} : { remeasure }),
          now: () => new Date(),
          logger: options.logger,
        });
  const reviewSetup = await upgradeReviewOf(options, review, catalog, economy);
  const appProfiles = stageProfiles.length > 0 ? stageProfiles : config.pipelines.poc.calcProfiles;
  const treeEditor =
    treeEditorPool === undefined || appProfiles.length === 0
      ? undefined
      : new TreeEditor({ pool: treeEditorPool, profiles: appProfiles, logger: options.logger });
  const app = createApp({
    assetsDir: options.catalogDir,
    ...reviewSetup,
    ...(pobCalc === undefined
      ? {}
      : {
          exportPobCode: pobCalc.exportCode.bind(pobCalc),
          importPobCode: pobCalc.importCode.bind(pobCalc),
        }),
    ...(treeEditor === undefined ? {} : { treeEditor: (r) => treeEditor.calc(r) }),
    ...(skillRanking === undefined ? {} : { skillRanking }),
    ...(skillRankingUnavailableReason === undefined ? {} : { skillRankingUnavailableReason }),
    ...(craft === undefined ? {} : { craft }),
    ...(economy === undefined
      ? {}
      : {
          economy: economy.price,
          economyLeague: () => economy.league(),
        }),
    ...(guideRevalidate === undefined ? {} : { guideRevalidate }),
    ...(sweeper === undefined ? {} : { guideSweep: sweeper }),
    ...(options.pobRoot === undefined
      ? {}
      : {
          treeIcons: treeIconSource(options.pobRoot),
          treeBackdrop: treeBackdropSource(options.pobRoot),
        }),
    synergy,
    ...(alternatives === undefined ? {} : { alternatives }),
    findGuide: (id) => store.findGuide(id),
    findRunByGuide: (id) => store.findRunByGuideId(id),
    listSnapshots: (runId) => store.listSnapshots(runId),
    listGuideIds: () => store.listGuideIds(),
    guideOrigin: (id) => store.guideOrigin(id),
    importGuide: (file, at) => store.importGuide(file, at),
    reloadExampleGuides: (request) =>
      reloadExampleGuides(request, {
        store,
        logger: options.logger,
        now: () => new Date(),
        installedDir: options.exampleGuidesDir,
        github: options.exampleGuidesGithub,
      }),
    guideNotes: {
      list: (id) => store.listGuideNotes(id),
      add: (id, note) => store.addGuideNote(id, note),
      remove: (id, noteId) => store.deleteGuideNote(id, noteId),
    },
    engine,
    catalog,
    calc,
    calcProfiles: appProfiles,
    waitLongPollSeconds: config.waitLongPollSeconds,
    logger: options.logger,
    port: options.port,
    allowedOrigins: options.allowedOrigins,
    defaultPipelineId: pobCalc === undefined ? "poc" : "forge",
    ...(catalogOnly === undefined ? {} : { catalogOnlyReason: catalogOnly }),
    accessToken,
  });
  app.addHook("onClose", async () => {
    engine.stopJobs();
    try {
      await sweeper?.stop();
      await treeEditor?.close();
      await pobCalc?.close();
      await rankingCalc?.close();
      if (typeof options.calc === "object") await options.calc.pool.close();
    } finally {
      closeAll(options.logger, [() => synergyStore.close(), () => store.close()]);
    }
  });
  // On failure the caller closes the stores (and startServer the pool).
  await app.listen({ host: LOOPBACK_HOST, port: options.port });
  // Jobs that were running when the app last stopped (restart, update) continue by themselves.
  // Not awaited: planning a run can take a moment, and the app must not wait for it to be usable.
  void engine.resumeInterruptedJobs().then(
    (resumed) => {
      if (resumed.length > 0) options.logger.info("resumed background jobs", { runs: resumed });
    },
    (error: unknown) => {
      options.logger.error("could not resume background jobs", { error });
    },
  );
  // Right after start: check the stored guides against the release the server runs with.
  if (sweeper !== undefined) {
    void sweeper.run().catch((error: unknown) => {
      options.logger.error("guide sweep crashed", { error });
    });
  }
  const url = `http://${LOOPBACK_HOST}:${options.port}`;
  options.logger.info("listening", { url, mcp: `${url}/mcp`, tokenFile: options.tokenFile });
  return { app, store, url };
}

/**
 * Loads the mechanics index of the release and carries research notes of earlier releases over
 * (stale where the catalog diff touches them). An unusable index does not stop the server, it
 * is the tool's visible state; notes that could not be carried stay where they are, and the
 * service's status says so. Only an unreadable manifest (already read for the catalog) throws.
 */
async function startSynergy(
  options: StartOptions,
  catalog: Awaited<ReturnType<typeof loadCatalogRelease>>,
  synergyStore: SynergyStore,
  runs: RunStore,
  stages: StageConfig,
  source: SynergyCandidateSource | undefined,
): Promise<SynergyService> {
  const index = await loadMechanicsIndex(options.catalogDir, catalog);
  if (index.status === "unavailable") {
    const context = {
      dataReleaseId: catalog.dataReleaseId,
      reason: index.reason,
      message: index.message,
    };
    if (index.reason === "missing")
      options.logger.info("synergy lookup has no mechanics index", context);
    else options.logger.error("synergy lookup has no usable mechanics index", context);
  }
  const { releasesDir } = options;
  let carry: CarryReport | { failed: string };
  try {
    carry = await carryNotesForward({
      store: synergyStore,
      catalog,
      current: await loadReleaseForRevalidation(options.catalogDir),
      loadRelease: async (id) => {
        if (releasesDir === undefined) return undefined;
        const dir = join(releasesDir, DataReleaseId.parse(id));
        if (!existsSync(join(dir, "manifest.json"))) return undefined;
        return loadReleaseForRevalidation(dir);
      },
      logger: options.logger,
    });
  } catch (error) {
    options.logger.error("synergy notes of earlier data releases could not be carried over", {
      dataReleaseId: catalog.dataReleaseId,
      error,
    });
    carry = { failed: error instanceof Error ? error.message : String(error) };
  }
  const hosts = stages.s9?.research?.hostAllowlist;
  return new SynergyService({
    catalog,
    index,
    store: synergyStore,
    carry,
    ...(hosts === undefined ? {} : { researchHosts: hosts }),
    ...(source === undefined ? {} : { source }),
    loadRun: async (runId) => {
      const run = runs.load(runId);
      if (run === undefined) throw new ForgeError("unknown_run", `No run with id ${runId}.`);
      return run;
    },
  });
}

/**
 * The candidate source: given directly (tests) or built from the synergy config. A filter that
 * matches more candidates than the config allows is the caller's to narrow (`invalid_request`);
 * every other failure stays an internal error.
 */
async function synergySourceOf(options: StartOptions): Promise<SynergyCandidateSource | undefined> {
  if (options.synergySource !== undefined && options.synergyConfigPath !== undefined) {
    throw new Error("Give synergySource or synergyConfigPath, not both");
  }
  if (options.synergyConfigPath === undefined) return options.synergySource;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(options.synergyConfigPath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read synergy config ${options.synergyConfigPath}`, { cause: error });
  }
  let config: ReturnType<typeof parseSynergyConfig>;
  try {
    config = parseSynergyConfig(raw);
  } catch (error) {
    throw new Error(`Invalid synergy config ${options.synergyConfigPath}`, { cause: error });
  }
  return limitAsRequestError(createSynergyCandidateSource(config));
}

/** Longest config path a verdict may name (contract `decidedBy.config`). */
const MAX_CONFIG_NAME = 200; // SynergyMeasurement.decidedBy.config in packages/contracts
/** Folder the discovery config is named under in verdicts, wherever the app keeps it. */
const DISCOVERY_CONFIG_DIR = "config/synergy";

/**
 * Thresholds of the S7 synergy scan; absent without a path. Read before anything is written, so a
 * broken file fails the start with its cause.
 */
async function discoveryOf(options: StartOptions): Promise<SynergyPort["discovery"] | undefined> {
  const path = options.synergyDiscoveryConfigPath;
  if (path === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read synergy discovery config ${path}`, { cause: error });
  }
  const config = DiscoveryConfig.safeParse(raw);
  if (!config.success) {
    throw new Error(`Invalid synergy discovery config ${path}`, { cause: config.error });
  }
  return {
    config: config.data,
    configPath: discoveryConfigName(path),
  };
}

/** The alternatives config; absent without a path. Read before anything is written. */
async function alternativesConfigOf(
  options: StartOptions,
): Promise<AlternativesConfig | undefined> {
  const path = options.alternativesConfigPath;
  if (path === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read alternatives config ${path}`, { cause: error });
  }
  try {
    return parseAlternativesConfig(raw);
  } catch (error) {
    throw new Error(`Invalid alternatives config ${path}`, { cause: error });
  }
}

/**
 * The name verdicts give the config: its file under config/synergy, never the install path
 * (which holds the user's folder names and differs per machine).
 */
export function discoveryConfigName(path: string): string {
  const name = `${DISCOVERY_CONFIG_DIR}/${basename(path)}`;
  if (name.length > MAX_CONFIG_NAME) {
    throw new Error(
      `Synergy discovery config name ${name} is longer than ${MAX_CONFIG_NAME} characters`,
    );
  }
  return name;
}

/** The synergy port of the S7 scan: candidates from the lookup service, measurements into the store. */
export function synergyPortOf(
  discovery: SynergyPort["discovery"],
  service: SynergyService,
  store: SynergyStore,
): SynergyPort {
  return {
    discovery,
    // A throw of the service (candidates outside the contract) becomes a rejection.
    candidates: (build) => Promise.resolve().then(() => service.candidatesFor(build)),
    record: (runId, measurements) =>
      Promise.resolve().then(() => store.replaceMeasurements(runId, measurements)),
  };
}

/** Maps the source's "too many matches" to an answer Claude can act on. */
export function limitAsRequestError(source: SynergyCandidateSource): SynergyCandidateSource {
  return {
    candidates: (input) => {
      try {
        return source.candidates(input);
      } catch (error) {
        if (error instanceof SynergyLimitError) {
          throw new ForgeError(
            "invalid_request",
            `${error.message}: add refs, keys or relations, or a runId`,
            { cause: error },
          );
        }
        throw error;
      }
    },
  };
}

/** Runs every close step even if one throws; failures are logged, not swallowed silently. */
function closeAll(logger: Logger, steps: readonly (() => void)[]): void {
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      logger.error("could not close a database connection", { error });
    }
  }
}

async function loadStageConfig(path: string): Promise<StageConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read stage config ${path}`, { cause: error });
  }
  // The quality rubric is a file of its own next to the stage config; it is read into the config.
  const s9 = (
    raw as {
      s9?: {
        rubricFile?: unknown;
        rubric?: unknown;
        guideSpecFile?: unknown;
        guideSpec?: unknown;
        researchFile?: unknown;
        research?: unknown;
      };
    } | null
  )?.s9;
  if (s9 !== undefined && typeof s9.rubricFile === "string") {
    const rubricPath = join(dirname(path), s9.rubricFile);
    try {
      s9.rubric = JSON.parse(await readFile(rubricPath, "utf8"));
    } catch (error) {
      throw new Error(`Cannot read guide rubric ${rubricPath}`, { cause: error });
    }
  }
  // The guide specification is a file of its own too; it is handed to Claude per task.
  if (s9 !== undefined && typeof s9.guideSpecFile === "string") {
    const specPath = join(dirname(path), s9.guideSpecFile);
    try {
      s9.guideSpec = JSON.parse(await readFile(specPath, "utf8"));
    } catch (error) {
      throw new Error(`Cannot read guide specification ${specPath}`, { cause: error });
    }
  }
  // The research settings are a file of their own too.
  if (s9 !== undefined && typeof s9.researchFile === "string") {
    const researchPath = join(dirname(path), s9.researchFile);
    try {
      s9.research = JSON.parse(await readFile(researchPath, "utf8"));
    } catch (error) {
      throw new Error(`Cannot read research settings ${researchPath}`, { cause: error });
    }
  }
  // The target build sliders are a file of their own too (the web form reads the same file).
  const top = raw as { prioritiesFile?: unknown; priorities?: unknown } | null;
  if (top !== null && typeof top.prioritiesFile === "string") {
    const prioritiesPath = join(dirname(path), top.prioritiesFile);
    try {
      top.priorities = JSON.parse(await readFile(prioritiesPath, "utf8"));
    } catch (error) {
      throw new Error(`Cannot read priority sliders ${prioritiesPath}`, { cause: error });
    }
  }
  const parsed = StageConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid stage config ${path}: ${parsed.error.message}`);
  }
  return parsed.data;
}

async function loadOptimizerConfig(path: string): Promise<ReturnType<typeof parseOptimizerConfig>> {
  try {
    return parseOptimizerConfig(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    throw new Error(`Cannot read optimizer config ${path}`, { cause: error });
  }
}

/**
 * Ascendancy points of the S3 skeletons: `s3.ascendancyPoints`, else the release's. Without either
 * the skeletons take no ascendancy nodes, which the log says (candidates of one class then measure
 * alike).
 */
export function s3AscendancyPoints(
  stages: StageConfig,
  catalog: Pick<CatalogPort, "release">,
  logger: Logger,
): number | undefined {
  const points = stages.s3.ascendancyPoints ?? catalog.release?.passivePoints?.ascendancy?.points;
  if (points === undefined) {
    logger.warn(
      "S3 skeletons take no ascendancy nodes: neither stages.json s3.ascendancyPoints nor the data release gives ascendancy points",
    );
  }
  return points;
}

/**
 * The build review's upgrade paths (F-18) when PoB runs and config/review/upgrades.json is given;
 * otherwise the reason the route gives.
 */
async function upgradeReviewOf(
  options: StartOptions,
  review: { pool: PobPool; renderItem: ItemTextRenderer } | undefined,
  catalog: CatalogPort,
  economy: PriceSource | undefined,
): Promise<
  Pick<AppOptions, "upgradeReviews" | "respecPlans" | "checkPobItem" | "reviewUnavailableReason">
> {
  if (review === undefined) return {};
  if (options.reviewConfigPath === undefined) {
    return { reviewUnavailableReason: "Upgrade paths are not configured (no review config)." };
  }
  const config = await loadUpgradeReviewConfig(options.reviewConfigPath);
  const deps = {
    calc: review.pool,
    catalog,
    renderItem: review.renderItem,
    price: economy?.price,
    config,
    logger: options.logger,
  };
  return {
    upgradeReviews: new UpgradeReviewJobs(
      (code, run) => reviewUpgrades(deps, code, run),
      options.logger,
    ),
    respecPlans: new RespecPlanJobs(
      (request, run) =>
        planRespecOnPob(
          { calc: review.pool, catalog, config, logger: options.logger },
          request,
          run,
        ),
      options.logger,
    ),
    checkPobItem: (code, itemText) => checkItem(deps, code, itemText),
  };
}
