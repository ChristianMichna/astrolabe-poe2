import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { JsonValue } from "@astrolabe/contracts/common";
import {
  BuildRequest,
  type BuildState,
  TargetBuild,
  CandidateComparisonView,
  type ProgressionStage,
} from "@astrolabe/contracts/build";
import { EconomyTools } from "@astrolabe/contracts/economy";
import {
  CalcResult,
  POB_IMPORT_MAX_CODE_CHARS,
  PobImportRequest,
  PobImportView,
  PobItemCheckRequest,
  PobItemCheckView,
  PobUpgradeJobId,
  RespecPlanJobId,
  RespecPlanRequest,
  PobUpgradeRequest,
  TreeEditorRequest,
  TreeEditorView,
} from "@astrolabe/contracts/calc";
import { CalcId, CalcProfileId, EntityKind } from "@astrolabe/contracts/common";
import type { RunEvent } from "@astrolabe/contracts/events";
import { summarizeRunTiming } from "../engine/run-timing.js";
import type { UpgradeReviewJobs } from "../review/upgrade-jobs.js";
import type { RespecPlanJobs } from "../review/respec-jobs.js";
import { renderRunTelemetry } from "../telemetry-text.js";
import { browseAlternatives } from "../alternatives/alternatives-browse.js";
import { UserIntervention } from "@astrolabe/contracts/forge";
import {
  AlternativesBrowseEntry,
  AlternativesBrowseParams,
  AlternativesBrowseQuery,
  CatalogBrowseEntry,
  CatalogBrowseList,
  CatalogBrowseQuery,
  GuideCommentRequest,
  type GuideCommentsView,
  ExampleGuidesReloadRequest,
  GuideRestoreRequest,
  GuideEditRequest,
  type GuideEditView,
  type ExampleGuidesReloadView,
  GUIDE_FILE_FORMAT,
  GuideFile,
  type GuideListItem,
  GuideListView,
  collectCalcIds,
  GuideView,
  PassiveTreeData,
  TreeBackdrop,
  TreeIconAtlas,
  PublishedGuide,
} from "@astrolabe/contracts/guide";
import { guideToBuildFile, guideToMarkdown } from "@astrolabe/exporters";
import { content as guideContent } from "../guides/example-guides.js";
import { REVISE_PIPELINE_ID } from "@astrolabe/agents";
import { buildCommentsView, buildNotesView, buildVersionsView } from "../guides/comments.js";
import type { GuideNote } from "../store/run-store.js";
import type { RunRecord } from "../engine/run-record.js";
import { CatalogBrowser } from "../guides/catalog-browse.js";
import { buildGuideView, carryOverOf } from "../guides/guide-view.js";
import { editGuide, patchRunResult } from "../guides/guide-edit.js";
import {
  pobAscendancyNames,
  withCatalogBackdrop,
  withCatalogIds,
} from "../tree-icons/catalog-ids.js";
import type { BuiltIconAtlas } from "../tree-icons/atlas.js";
import type { BuiltBackdrop } from "../tree-icons/backdrop.js";
import type { TreeBackdropSource, TreeIconSource } from "../tree-icons/source.js";
import { buildCandidateView } from "../runs/candidate-view.js";
import { buildPassiveTreeData } from "../guides/tree-data.js";
import { arrangeGuideList } from "../guides/guide-list.js";
import { buildFileResolvers } from "../export/build-file-resolvers.js";
import { markdownFileName, markdownResolvers } from "../export/markdown-resolvers.js";
import type { PobExportSettings } from "../calc/pob-calc.js";
import type { GuideSweeper } from "../tools/guide-sweep.js";
import { ForgeError, MAX_ERROR_MESSAGE_CHARS, storedDataError } from "../engine/errors.js";
import type { ForgeEngine } from "../engine/forge-engine.js";
import type { Logger } from "../logger.js";
import {
  createForgeMcpServer,
  parseStringifiedArguments,
  type ForgeMcpDeps,
} from "../mcp/forge-mcp.js";

/** The only interface the server ever binds to (ADR-0004). */
export const LOOPBACK_HOST = "127.0.0.1";

/** Max body size; submissions are small structured payloads. */
const BODY_LIMIT_BYTES = 1_000_000;
/** Largest guide file the import accepts (guides with their results are a few MB). */
const GUIDE_FILE_LIMIT_BYTES = 32_000_000;
const SSE_KEEPALIVE_MS = 15_000;
/** Open live-event streams over all runs; the app window needs one or two. */
const MAX_SSE_STREAMS = 16;
/** Routes that answer without the access token (no run data). */
const PUBLIC_ROUTES = new Set(["/api/health"]);

export interface AppOptions extends ForgeMcpDeps {
  engine: ForgeEngine;
  logger: Logger;
  /** Port the server listens on; Host headers must name it (DNS rebinding guard). */
  port: number;
  /** Browser origins allowed to call the API (the app's own window). Requests without Origin pass. */
  allowedOrigins: readonly string[];
  /** Data release directory; its `assets/items` images are served at /api/release-assets. */
  assetsDir?: string;
  /** Default pipeline for new runs. */
  defaultPipelineId: string;
  /** League the market prices and trade links use (the economy's current league); absent without an economy. */
  economyLeague?: () => Promise<string>;
  /** Set in catalog-only mode (no matching engine); shown by /api/health and the app window. */
  catalogOnlyReason?: string;
  /** Version of the Path of Building the real engine runs; absent without it (fake or no engine). */
  pobVersion?: string;
  /** Automatic revalidation of stored guides (F-19); absent without a releases directory. */
  guideSweep?: GuideSweeper;
  /** Node icons for the passive tree (`/api/tree/icons.json` and `.png`); absent = the routes answer 404. */
  treeIcons?: TreeIconSource;
  /** What is drawn behind and between the tree's nodes (`/api/tree/backdrop*`); absent = 404. */
  treeBackdrop?: TreeBackdropSource;
  /** The stored guide with this id (see `RunStore.findGuide`), unvalidated; enables the guide and `.build` routes. */
  findGuide?: (guideId: string) => unknown;
  /**
   * Path of Building build code of a stage's build state (`PobCalc.exportCode`), with the
   * profile, overrides and main skill of the result the guide shows written into it;
   * absent without PoB (calc-fake, catalog-only), then the PoB code route says so.
   */
  exportPobCode?: (
    state: BuildState,
    settings?: PobExportSettings,
  ) => Promise<{ code: string; calcId?: CalcId; result?: CalcResult }>;
  /**
   * Loads a pasted Path of Building code and calculates it for the given profiles
   * (`PobCalc.importCode`); absent without PoB, then the import route says so.
   */
  importPobCode?: (code: string, profiles: readonly CalcProfileId[]) => Promise<PobImportView>;
  /**
   * Upgrade reviews of pasted Path of Building codes as jobs (F-18); absent without PoB or without
   * config/review/upgrades.json, then the routes say so.
   */
  upgradeReviews?: UpgradeReviewJobs;
  /**
   * Respec plans (a pasted character moved to a guide stage's tree) as jobs (F-18); absent
   * without PoB or without the review config, then the routes say so.
   */
  respecPlans?: RespecPlanJobs;
  /**
   * One item copied in the game against a pasted build (F-29): PoB measures the item in each slot
   * it fits; absent without PoB or without the review config, then the route says so.
   */
  checkPobItem?: (code: string, itemText: string) => Promise<PobItemCheckView>;
  /**
   * The free tree editor (F-06): a pasted build with another tree, calculated by PoB, with PoB's
   * power report; absent without PoB, then the route says so.
   */
  treeEditor?: (request: TreeEditorRequest) => Promise<TreeEditorView>;
  /** Why `upgradeReviews` is absent although PoB runs (e.g. no review config). */
  reviewUnavailableReason?: string;
  /** The run that made a guide (see `RunStore.findRunByGuideId`); enables the comment routes. */
  findRunByGuide?: (guideId: string) => RunRecord | undefined;
  /** What replaced each kept revision of a run (see `RunStore.listSnapshots`); enables the version list. */
  listSnapshots?: (runId: string) => Map<number, string>;
  /** The guide as its file or example has it (see `RunStore.findFileGuide`); enables "put the original back". */
  findFileGuide?: (guideId: string) => unknown;
  /** Local notes on guides from a file (see `RunStore.listGuideNotes`); enables notes on examples and imports. */
  guideNotes?: {
    list(guideId: string): GuideNote[];
    add(guideId: string, note: GuideNote): void;
    remove(guideId: string, noteId: string): boolean;
  };
  /** Puts the example guides back from the installation or GitHub (POST /api/guides/examples/reload); absent = route says so. */
  reloadExampleGuides?: (request: ExampleGuidesReloadRequest) => Promise<ExampleGuidesReloadView>;
  /** Ids of all stored guides, newest first (see `RunStore.listGuideIds`). */
  listGuideIds?: () => string[];
  /** Where a stored guide comes from (see `RunStore.guideOrigin`); needed to list guides. */
  guideOrigin?: (guideId: string) => GuideListItem["origin"];
  /** Stores an imported guide file (see `RunStore.importGuide`); enables the import route. */
  importGuide?: (file: GuideFile, importedAt: string) => void;
  /**
   * Per-installation secret. Every request except /api/health must send
   * `Authorization: Bearer <token>`, so other local processes and web pages
   * cannot drive the server. The app window and the .mcpb bridge read it
   * from the token file; Claude Code gets it via `claude mcp add --header`.
   */
  accessToken: string;
}

const CreateRunBody = z.object({
  request: BuildRequest,
  pipelineId: z.string().min(1).optional(),
});
const RunParams = z.object({ runId: z.string().min(1) });
/** One file name inside assets/items: no path separators, `..` or other suffixes. */
const ItemImageParams = z.object({ file: z.string().regex(/^[\w-]+\.png$/) });
/** `?revision=n`: the guide as it stood before the comments that made it a later revision. */
const GuideViewQuery = z.object({ revision: z.coerce.number().int().min(0).optional() });

/** A pasted code is text of at most `POB_IMPORT_MAX_CODE_CHARS` characters (plus the JSON frame). */
const POB_IMPORT_BODY_LIMIT_BYTES = POB_IMPORT_MAX_CODE_CHARS * 4 + 1024;
const UpgradeJobParams = z.object({ jobId: PobUpgradeJobId });
const RespecJobParams = z.object({ jobId: RespecPlanJobId });
const GuideParams = z.object({ guideId: z.string().min(1).max(200) });
const CatalogBrowseParams = z.object({ kind: EntityKind, id: z.string().min(1).max(512) });
const GuideCommentParams = GuideParams.extend({ commentId: z.string().min(1).max(64) });
const StageParams = GuideParams.extend({ stageKey: z.string().min(1).max(200) });
/** `?profile=`: the calc profile whose numbers the guide shows for the stage; absent = build as saved. */
const PobCodeQuery = z.object({ profile: CalcProfileId.optional() });
/** Name inside the exported `.build` file and stem of the Markdown file name. */
const EXPORT_NAME_MAX_CHARS = 80;

/** Local API + MCP endpoint. Never listens on anything but 127.0.0.1. */
export function createApp(options: AppOptions): FastifyInstance {
  // forceCloseConnections: event streams and long polls end when the app quits instead of holding it.
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT_BYTES, forceCloseConnections: true });
  const { engine, logger } = options;
  /** The run behind a guide, if it has one (a guide from a file has none until it is first changed). */
  const existingRun = (guideId: string): RunRecord | undefined => options.findRunByGuide?.(guideId);
  /**
   * The run to comment on or edit a guide in. A guide from a file (an example or an import) gets a
   * run of its own the first time, so the player's own Claude can change it like any guide; the
   * file copy stays as the original. Undefined when the guide is unknown or not readable.
   */
  const commentRun = (guideId: string): RunRecord | undefined => {
    const run = existingRun(guideId);
    if (run !== undefined) return run;
    const stored = options.findGuide?.(guideId);
    if (stored === undefined) return undefined;
    const guide = PublishedGuide.safeParse(stored);
    if (!guide.success) {
      logger.error("a stored guide cannot be opened for changes", {
        guideId,
        error: guide.error,
      });
      return undefined;
    }
    return engine.adoptGuide(guide.data);
  };
  const expectedToken = digest(options.accessToken);
  const tokenMatches = (header: string | undefined) =>
    header?.startsWith("Bearer ") === true &&
    timingSafeEqual(digest(header.slice("Bearer ".length)), expectedToken);
  let openStreams = 0;
  const allowedHosts = new Set([`${LOOPBACK_HOST}:${options.port}`, `localhost:${options.port}`]);

  // DNS-rebinding and cross-site guard: a web page may not drive the local server.
  app.addHook("onRequest", async (request, reply) => {
    const host = request.headers.host;
    if (host === undefined || !allowedHosts.has(host)) {
      return reply.code(403).send({ error: { code: "forbidden_host", message: "Forbidden host" } });
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !options.allowedOrigins.includes(origin)) {
      return reply
        .code(403)
        .send({ error: { code: "forbidden_origin", message: "Forbidden origin" } });
    }
    if (!PUBLIC_ROUTES.has(request.url) && !tokenMatches(request.headers.authorization)) {
      return reply.code(401).send({
        error: {
          code: "unauthorized",
          message:
            "Missing or wrong Astrolabe access token. Reconnect Claude from the Astrolabe app.",
        },
      });
    }
    return undefined;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ForgeError) {
      if (error.code === "stored_data_invalid") {
        // the server's own data is broken: log it with its cause, the caller gets code and reason
        logger.error("stored data invalid", { error });
        return reply.code(500).send({ error: { code: error.code, message: error.message } });
      }
      const status =
        error.code === "unknown_run" ? 404 : error.code === "invalid_request" ? 400 : 409;
      return reply.code(status).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof z.ZodError) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: z.prettifyError(error).slice(0, MAX_ERROR_MESSAGE_CHARS),
        },
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: "bad_request", message: "Bad request" } });
    }
    logger.error("request failed", { error });
    return reply.code(500).send({ error: { code: "internal", message: "Internal error" } });
  });

  app.get("/api/health", async () => ({
    ok: true,
    calcEngine: engine.calcEngine,
    dataReleaseId: options.catalog.dataReleaseId,
    ...(options.pobVersion === undefined ? {} : { pobVersion: options.pobVersion }),
    ...(options.synergy === undefined ? {} : { synergy: options.synergy.status() }),
    ...(options.catalogOnlyReason === undefined
      ? {}
      : { catalogOnly: true, catalogOnlyReason: options.catalogOnlyReason }),
  }));

  const catalogBrowser = new CatalogBrowser(options.catalog, (entry, unresolved) =>
    logger.warn("catalog entry shown without unreadable references", { entry, unresolved }),
  );

  app.get("/api/catalog/search", async (request) =>
    CatalogBrowseList.parse(catalogBrowser.search(CatalogBrowseQuery.parse(request.query))),
  );

  app.get("/api/catalog/:kind/:id", async (request) => {
    const { kind, id } = CatalogBrowseParams.parse(request.params);
    let entry: CatalogBrowseEntry | undefined;
    try {
      entry = catalogBrowser.entry(kind, id);
    } catch (error) {
      throw storedDataError(`The catalog entry ${kind} ${id} cannot be shown.`, error);
    }
    if (entry === undefined) {
      throw new ForgeError(
        "unknown_run",
        `The catalog of ${options.catalog.dataReleaseId} has no ${kind} ${id} with a card.`,
      );
    }
    return CatalogBrowseEntry.parse(entry);
  });

  // The alternatives page (F-27): what can take the place of a unique, gem or base, readable.
  app.get("/api/alternatives/:kind/:id", async (request) => {
    const ref = AlternativesBrowseParams.parse(request.params);
    const query = AlternativesBrowseQuery.parse(request.query);
    const service = options.alternatives;
    if (service === undefined) {
      throw new ForgeError(
        "alternatives_unavailable",
        "The alternatives catalog is not set up in this app version.",
      );
    }
    return AlternativesBrowseEntry.parse(
      browseAlternatives(
        {
          catalog: options.catalog,
          service,
          browser: catalogBrowser,
          currentVariantName: service.currentVariantName,
        },
        ref,
        query,
      ),
    );
  });

  app.get("/api/guides/patch-status", async () => {
    if (options.guideSweep === undefined) {
      return {
        enabled: false,
        releaseId: options.catalog.dataReleaseId,
        running: false,
        guides: [],
      };
    }
    return options.guideSweep.view();
  });

  app.post("/api/guides/patch-status/refresh", async (_request, reply) => {
    const sweep = options.guideSweep;
    if (sweep === undefined) {
      throw new ForgeError("invalid_request", "Checking stored guides needs a releases directory.");
    }
    void sweep.run({ force: true }).catch((error: unknown) => {
      logger.error("guide sweep crashed", { error });
    });
    return reply.code(202).send(sweep.view());
  });

  app.get("/api/guides", async () => {
    if (
      options.listGuideIds === undefined ||
      options.findGuide === undefined ||
      options.guideOrigin === undefined
    ) {
      throw new ForgeError("invalid_request", "Listing guides needs the run store.");
    }
    const find = options.findGuide;
    const originOf = options.guideOrigin;
    // The same stored checks that carry a guide over in its view decide it for the list.
    const checks = new Map(
      (options.guideSweep?.view().guides ?? []).map((c) => [c.guideId, c.outcome]),
    );
    const guides = options.listGuideIds().map((guideId): GuideListView["guides"][number] => {
      try {
        const guide = PublishedGuide.safeParse(find(guideId));
        if (!guide.success) throw new Error("not a valid guide", { cause: guide.error });
        const { summary, metadata } = guide.data;
        const ascendancyName = options.catalog.get({
          kind: "ascendancy",
          id: summary.ascendancyId,
        })?.name;
        const mainSkillName = options.catalog.get({ kind: "gem", id: summary.mainSkillId })?.name;
        const current = metadata.dataReleaseId === options.catalog.dataReleaseId;
        const carriedOver = carryOverOf(
          guide.data,
          options.catalog.dataReleaseId,
          checks.get(guideId),
        );
        return {
          guideId,
          dataReleaseId: metadata.dataReleaseId,
          generatedAt: metadata.generatedAt,
          ascendancyId: summary.ascendancyId,
          ...(ascendancyName === undefined ? {} : { ascendancyName }),
          mainSkillId: summary.mainSkillId,
          ...(mainSkillName === undefined ? {} : { mainSkillName }),
          current,
          ...(carriedOver === undefined ? {} : { carriedOver }),
          origin: originOf(guideId),
          mode: { hardcore: guide.data.request.mode.hardcore, ssf: guide.data.request.mode.ssf },
        };
      } catch (error) {
        logger.error("stored guide cannot be read", { guideId, error });
        return { guideId, error: "The stored guide cannot be read." };
      }
    });
    // One guide per build, the rest archived (never deleted): see `arrangeGuideList`.
    return GuideListView.parse(arrangeGuideList(guides));
  });

  app.get("/api/guides/:guideId", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    if (options.findGuide === undefined) {
      throw new ForgeError("invalid_request", "Reading guides needs the run store.");
    }
    const stored = options.findGuide(guideId);
    if (stored === undefined) throw new ForgeError("unknown_run", `No stored guide ${guideId}.`);
    const guide = PublishedGuide.safeParse(stored);
    if (!guide.success) {
      throw storedDataError(`Stored guide ${guideId} is not a valid guide.`, guide.error);
    }
    return guide.data;
  });

  // The catalog of a release does not change while the server runs, so the checked answer is kept.
  let treeData: PassiveTreeData | undefined;
  app.get("/api/tree", () => {
    treeData ??= PassiveTreeData.parse(buildPassiveTreeData(options.catalog));
    return treeData;
  });

  // The icons are an extra: when they cannot be built the window keeps drawing the tree without
  // them, so this says why (and logs the cause) instead of failing as an internal error.
  let iconIndex: TreeIconAtlas | undefined;
  const withIconAtlas = async (
    reply: FastifyReply,
    send: (atlas: { png: BuiltIconAtlas["png"]; index: TreeIconAtlas }) => unknown,
  ): Promise<unknown> => {
    if (options.treeIcons === undefined) {
      return reply.code(404).send({
        error: {
          code: "no_icons",
          message: "This server has no Path of Building folder for node icons.",
        },
      });
    }
    try {
      const built = await options.treeIcons();
      if (iconIndex === undefined && built.missingFrames.length > 0) {
        // the nodes are still drawn, with their icon and without a frame
        logger.warn("tree frames missing from the sheets", { frames: built.missingFrames });
      }
      iconIndex ??= TreeIconAtlas.parse(withCatalogIds(built.index, options.catalog));
      return send({ png: built.png, index: iconIndex });
    } catch (error) {
      logger.error("tree icons failed", { error });
      return reply.code(503).send({
        error: { code: "icons_unavailable", message: "The passive tree icons could not be built." },
      });
    }
  };
  app.get("/api/tree/icons.json", (_request, reply) =>
    withIconAtlas(reply, (atlas) => atlas.index),
  );
  app.get("/api/tree/icons.png", (_request, reply) =>
    withIconAtlas(reply, (atlas) =>
      reply.type("image/png").header("cache-control", "private, max-age=3600").send(atlas.png),
    ),
  );

  // The backdrop is an extra like the icons: a failure says why and the tree is drawn without it.
  let backdropIndex: TreeBackdrop | undefined;
  let ascendancyNames: Map<string, string> | undefined;
  const noBackdrop = (reply: FastifyReply) =>
    reply.code(404).send({
      error: {
        code: "no_backdrop",
        message: "This server has no Path of Building folder for the tree backdrop.",
      },
    });
  const backdropFailed = (reply: FastifyReply, error: unknown, what: string) => {
    logger.error("tree backdrop failed", { error, what });
    return reply.code(503).send({
      error: { code: "backdrop_unavailable", message: `The ${what} could not be built.` },
    });
  };
  const withBackdrop = async (
    reply: FastifyReply,
    send: (built: BuiltBackdrop, index: TreeBackdrop, source: TreeBackdropSource) => unknown,
  ): Promise<unknown> => {
    const source = options.treeBackdrop;
    if (source === undefined) return noBackdrop(reply);
    let built: BuiltBackdrop;
    try {
      built = await source.backdrop();
      if (backdropIndex === undefined && built.index.missing.length > 0) {
        // what is missing is not drawn; the rest is
        logger.warn("tree backdrop pictures missing", { pictures: built.index.missing });
      }
      if (backdropIndex === undefined) {
        const { backdrop, unmatched } = withCatalogBackdrop(built, options.catalog);
        if (unmatched.nodes.length > 0 || unmatched.ascendancies.length > 0) {
          // PoB knows them, the catalog of the running release does not: they are not drawn
          logger.warn("tree backdrop entries without a catalog entity", { ...unmatched });
        }
        backdropIndex = TreeBackdrop.parse(backdrop);
      }
    } catch (error) {
      return backdropFailed(reply, error, "passive tree backdrop");
    }
    return send(built, backdropIndex, source);
  };
  const picture = (reply: FastifyReply, png: Buffer) =>
    reply.type("image/png").header("cache-control", "private, max-age=3600").send(png);
  app.get("/api/tree/backdrop.json", (_request, reply) =>
    withBackdrop(reply, (_built, index) => index),
  );
  app.get("/api/tree/backdrop.png", (_request, reply) =>
    withBackdrop(reply, (built) => picture(reply, built.png)),
  );
  /** `<name>.png` of a picture route, or undefined. */
  const pngName = (params: unknown, key: string): string | undefined => {
    const value = (params as Record<string, unknown> | undefined)?.[key];
    return typeof value === "string" && value.endsWith(".png") ? value.slice(0, -4) : undefined;
  };
  const notFound = (reply: FastifyReply, code: string, message: string) =>
    reply.code(404).send({ error: { code, message } });
  app.get("/api/tree/backdrop/connector/:look/:state", (request, reply) =>
    withBackdrop(reply, async (built, _index, source) => {
      const { look } = z.object({ look: z.string() }).parse(request.params);
      const state = pngName(request.params, "state");
      // looked up in the list the backdrop built, never used as a path
      const files = Object.hasOwn(built.connectorFiles, look)
        ? built.connectorFiles[look]
        : undefined;
      const file =
        files !== undefined && state !== undefined && Object.hasOwn(files, state)
          ? files[state as keyof typeof files]
          : undefined;
      if (file === undefined) {
        return notFound(reply, "no_connector", "The tree has no such connector picture.");
      }
      try {
        return picture(reply, await source.connector(file));
      } catch (error) {
        return backdropFailed(reply, error, "connector picture");
      }
    }),
  );
  app.get("/api/tree/backdrop/ascendancy/:portrait", (request, reply) =>
    withBackdrop(reply, async (built, _index, source) => {
      const id = pngName(request.params, "portrait");
      ascendancyNames ??= pobAscendancyNames(built, options.catalog);
      // looked up by catalog id, never used as a path
      const name = id === undefined ? undefined : ascendancyNames.get(id);
      const image =
        name !== undefined && Object.hasOwn(built.portraits, name)
          ? built.portraits[name]
          : undefined;
      if (image === undefined) {
        return notFound(reply, "no_portrait", "The tree has no portrait for this ascendancy.");
      }
      try {
        return picture(reply, await source.portrait(image));
      } catch (error) {
        return backdropFailed(reply, error, "ascendancy portrait");
      }
    }),
  );

  /** Notes the player saved on a guide from a file before Claude could change it stay listed as notes. */
  const withOldNotes = (guideId: string, view: GuideCommentsView): GuideCommentsView => {
    const notes = options.guideNotes?.list(guideId) ?? [];
    if (notes.length === 0) return view;
    const old = buildNotesView(guideId, undefined, notes).comments;
    return { ...view, comments: [...view.comments, ...old] };
  };

  /** The comment view of a guide: a run's comments (a guide from a file gets a run when first opened here). */
  const commentsViewOf = (guideId: string): GuideCommentsView => {
    const run = commentRun(guideId);
    if (run !== undefined) return withOldNotes(guideId, buildCommentsView(guideId, run));
    const guide = options.findGuide?.(guideId);
    if (guide === undefined || options.guideNotes === undefined) {
      throw new ForgeError("unknown_run", `No stored guide ${guideId}.`);
    }
    return buildNotesView(guideId, guide, options.guideNotes.list(guideId));
  };

  // Registered before the `:guideId` routes: "examples" is not a guide id.
  app.post("/api/guides/examples/reload", async (request) => {
    const body = ExampleGuidesReloadRequest.parse(request.body);
    if (options.reloadExampleGuides === undefined) {
      throw new ForgeError("invalid_request", "This server cannot reload example guides.");
    }
    return options.reloadExampleGuides(body);
  });

  app.get("/api/guides/:guideId/comments", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    return commentsViewOf(guideId);
  });

  app.post("/api/guides/:guideId/comments", async (request, reply) => {
    const { guideId } = GuideParams.parse(request.params);
    const body = GuideCommentRequest.parse(request.body);
    const run = commentRun(guideId);
    if (run === undefined) {
      // A guide from a file: the comment is a note that stays on this computer.
      const view = commentsViewOf(guideId);
      // An element comment names its own section (the app picks the nearest part of the guide);
      // a note is only kept on this computer, so any valid key is fine there.
      if (body.anchor === undefined && !view.sections.some((s) => s.key === body.section)) {
        throw new ForgeError("invalid_request", `The guide has no section ${body.section}.`);
      }
      options.guideNotes?.add(guideId, {
        noteId: randomUUID(),
        section: body.section,
        text: body.text,
        ...(body.anchor === undefined ? {} : { anchor: body.anchor }),
        createdAt: new Date().toISOString(),
      });
      return reply.code(201).send(commentsViewOf(guideId));
    }
    await engine.intervene(run.runId, {
      kind: "comment",
      commentId: randomUUID(),
      section: body.section,
      text: body.text,
      ...(body.anchor === undefined ? {} : { anchor: body.anchor }),
    });
    // The run has a new open task; the app shows its session code for Claude.
    return reply.code(201).send(commentsViewOf(guideId));
  });

  /** The version list of a guide, with the file copy a guide from a file can go back to. */
  const versionsViewOf = (guideId: string, run: RunRecord | undefined) => {
    let original: { generatedAt?: string; differs: boolean } | undefined;
    if (run !== undefined && run.pipelineId === REVISE_PIPELINE_ID) {
      const file = PublishedGuide.safeParse(options.findFileGuide?.(guideId));
      if (file.success) {
        const shown = run.results["S11.guide"]?.value ?? run.revisions.at(-1);
        original = {
          generatedAt: file.data.metadata.generatedAt,
          // Open work (a comment) counts as different: the guide is not the file's yet.
          differs: run.phase !== "done" || guideContent(shown) !== guideContent(file.data),
        };
      }
    }
    return buildVersionsView(
      guideId,
      run,
      run === undefined ? new Map() : (options.listSnapshots?.(run.runId) ?? new Map()),
      original,
    );
  };

  /** The versions of a guide a run made (empty for a guide from a file), newest first. */
  app.get("/api/guides/:guideId/versions", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    const run = existingRun(guideId);
    if (run === undefined && options.findGuide?.(guideId) === undefined) {
      throw new ForgeError("unknown_run", `No stored guide ${guideId}.`);
    }
    return versionsViewOf(guideId, run);
  });

  /** Puts an earlier version back; the guide shown now is kept as a version of its own. */
  app.post("/api/guides/:guideId/versions/restore", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    const body = GuideRestoreRequest.parse(request.body);
    const run = existingRun(guideId);
    if (run === undefined) {
      throw new ForgeError(
        "invalid_request",
        "This guide has no earlier versions yet: it is unchanged since it was added.",
      );
    }
    await engine.restoreRevision(run.runId, body.revision);
    return versionsViewOf(guideId, existingRun(guideId) ?? run);
  });

  /**
   * Puts the guide of the file or example back (in every phase, an open comment is dropped): what
   * shipped with the app, whatever the versions of this installation are. The guide shown now stays
   * as a version of its own.
   */
  app.post("/api/guides/:guideId/versions/original", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    const run = existingRun(guideId);
    const file = PublishedGuide.safeParse(options.findFileGuide?.(guideId));
    if (run === undefined || run.pipelineId !== REVISE_PIPELINE_ID || !file.success) {
      throw new ForgeError(
        "invalid_request",
        "This guide has no example or file copy to go back to: it is unchanged, or Claude made it here.",
      );
    }
    await engine.resetToFileGuide(run.runId, file.data, "Example guide put back from the file");
    return versionsViewOf(guideId, existingRun(guideId) ?? run);
  });

  /**
   * Edits a guide by hand (F-17): gems or gear slots are swapped, Path of Building calculates the
   * changed builds again, and the guide is saved as the next revision. No Claude run is involved.
   */
  app.post("/api/guides/:guideId/edits", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    const body = GuideEditRequest.parse(request.body);
    const run = commentRun(guideId);
    if (run === undefined) {
      throw new ForgeError(
        "invalid_request",
        "Only a guide made in this app can be edited; a guide from a file has no versions to keep.",
      );
    }
    if (options.calc.engine !== "pob") {
      throw new ForgeError(
        "calc_unavailable",
        "Editing a guide needs Path of Building to calculate the change, and it is not running.",
      );
    }
    if (run.phase !== "done") {
      throw new ForgeError(
        "invalid_request",
        "A guide can be edited when it is finished, not while Claude works on a comment.",
      );
    }
    const stored = PublishedGuide.safeParse(run.results["S11.guide"]?.value);
    if (!stored.success) {
      throw storedDataError(
        `The stored guide ${guideId} does not match the contract.`,
        stored.error,
      );
    }
    if (run.revisions.length !== body.expectedRevision) {
      throw new ForgeError(
        "invalid_request",
        "The guide changed while you edited it. Open the newest version and edit again.",
      );
    }
    const targetResult = TargetBuild.safeParse(run.results["S5.target"]?.value);
    const outcome = await editGuide(
      {
        calc: options.calc,
        catalog: options.catalog,
        ...(options.economy === undefined ? {} : { price: options.economy }),
        now: () => new Date(),
      },
      stored.data,
      body.edits,
      targetResult.success ? targetResult.data.state : undefined,
    );
    await engine.applyHandEdit(run.runId, {
      expectedRevision: body.expectedRevision,
      replacedBy: `Edited by hand: ${outcome.applied.join("; ").slice(0, 300)}`,
      guide: JSON.parse(JSON.stringify(outcome.guide)) as JsonValue,
      patch: (key, value) =>
        patchRunResult(key, value, outcome.guide, outcome.targetSkills) as JsonValue,
    });
    const after = commentRun(guideId) ?? run;
    const view: GuideEditView = {
      guideId,
      revision: after.revisions.length,
      applied: outcome.applied,
      measured: outcome.measured,
      notes: outcome.notes,
    };
    return view;
  });

  /** Removes a comment: a local note, or a comment of the guide's run in any state. */
  app.delete("/api/guides/:guideId/comments/:commentId", async (request) => {
    const { guideId, commentId } = GuideCommentParams.parse(request.params);
    const run = existingRun(guideId);
    const removedFromRun =
      run === undefined ? false : await engine.removeComment(run.runId, commentId);
    const removedNote = options.guideNotes?.remove(guideId, commentId) ?? false;
    if (!removedFromRun && !removedNote) {
      throw new ForgeError("invalid_request", `Guide ${guideId} has no comment ${commentId}.`);
    }
    return commentsViewOf(guideId);
  });

  // Inventory images of the data release (ADR-0007). Only `assets/items/<name>.png` is served.
  app.get("/api/release-assets/assets/items/:file", async (request, reply) => {
    const { file } = ItemImageParams.parse(request.params);
    const missing = (message: string) =>
      reply.code(404).send({ error: { code: "not_found", message } });
    if (options.assetsDir === undefined) return missing("This server has no data release images.");
    let bytes: Buffer;
    try {
      bytes = await readFile(join(options.assetsDir, "assets", "items", file));
    } catch (cause) {
      // an absent image is the normal "no art for this item"; anything else is a fault
      if ((cause as { code?: string }).code === "ENOENT") return missing(`No item image ${file}.`);
      throw new Error(`cannot read item image ${file}`, { cause });
    }
    return reply
      .header("content-type", "image/png")
      .header("cache-control", "private, max-age=86400")
      .send(bytes);
  });

  app.get("/api/guides/:guideId/view", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    if (options.findGuide === undefined) {
      throw new ForgeError("invalid_request", "Reading guides needs the run store.");
    }
    const { revision } = GuideViewQuery.parse(request.query);
    // An earlier revision (before a comment was worked off) comes from the run that made the guide.
    const stored =
      revision === undefined
        ? options.findGuide(guideId)
        : existingRun(guideId)?.revisions[revision];
    if (stored === undefined) {
      throw new ForgeError(
        "unknown_run",
        revision === undefined
          ? `No stored guide ${guideId}.`
          : `Guide ${guideId} has no revision ${String(revision)}.`,
      );
    }
    const guide = PublishedGuide.safeParse(stored);
    if (!guide.success) {
      throw storedDataError(`Stored guide ${guideId} is not a valid guide.`, guide.error);
    }
    // A guide of an older release is shown with the running catalog when its patch check allows it.
    const patchCheck = options.guideSweep
      ?.view()
      .guides.find((g) => g.guideId === guideId)?.outcome;
    return GuideView.parse(
      await buildGuideView(guide.data, options.catalog, options.calc, patchCheck),
    );
  });

  /**
   * The profile, overrides and main skill of a stage's stored result for `profile`, so the
   * exported code opens in PoB with the numbers the guide shows. No result, a failed one or
   * one that is no longer stored is an error, never an export with other settings.
   */
  const stageCalcSettings = async (
    stage: ProgressionStage,
    profile: CalcProfileId,
    guideId: string,
  ): Promise<{ settings: PobExportSettings; calcId: CalcId; result: CalcResult }> => {
    const outcome = stage.calcs[profile];
    if (outcome === undefined) {
      throw new ForgeError(
        "unknown_run",
        `Stage ${stage.label} of guide ${guideId} has no result for the calc profile ${profile}.`,
      );
    }
    if (outcome.status === "failed") {
      throw new ForgeError(
        "calc_unavailable",
        `The calculation of stage ${stage.label} with the calc profile ${profile} failed: ${outcome.error.message}`,
      );
    }
    const result = await options.calc.getResult(outcome.calcId);
    if (result === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        `The result ${outcome.calcId} of stage ${stage.label} is not stored on this computer.`,
      );
    }
    if (result.calcProfile !== profile) {
      throw new ForgeError(
        "calc_unavailable",
        `The stored result of stage ${stage.label} was calculated with ${result.calcProfile}, not ${profile}.`,
      );
    }
    // No main skill: stages are calculated with the build's own selection, which the export keeps;
    // a label shared by two skill groups would make an explicit one ambiguous. The calcId check covers it.
    return {
      settings: {
        profile: result.calcProfile,
        ...(result.overrides === undefined ? {} : { overrides: result.overrides }),
      },
      calcId: outcome.calcId,
      result,
    };
  };

  /** A stored guide for an export: it must be valid and built with the loaded data release. */
  const guideForExport = (guideId: string, what: string): PublishedGuide => {
    if (options.findGuide === undefined) {
      throw new ForgeError("invalid_request", `The ${what} export needs the run store.`);
    }
    const stored = options.findGuide(guideId);
    if (stored === undefined) throw new ForgeError("unknown_run", `No stored guide ${guideId}.`);
    const guide = PublishedGuide.safeParse(stored);
    if (!guide.success) {
      throw storedDataError(`Stored guide ${guideId} is not a valid guide.`, guide.error);
    }
    const { dataReleaseId } = guide.data.metadata;
    if (dataReleaseId !== options.catalog.dataReleaseId) {
      throw new ForgeError(
        "invalid_request",
        `The guide was built with ${dataReleaseId}, the loaded release is ${options.catalog.dataReleaseId}; revalidate it first.`,
      );
    }
    return guide.data;
  };

  /** Name of an exported guide: its ascendancy and main skill as the release names them, else its id. */
  const exportName = (guide: PublishedGuide, guideId: string): string => {
    const { ascendancyId, mainSkillId } = guide.summary;
    const parts = [
      options.catalog.get({ kind: "ascendancy", id: ascendancyId })?.name,
      options.catalog.get({ kind: "gem", id: mainSkillId })?.name,
    ].filter((part): part is string => part !== undefined);
    return (parts.length > 0 ? parts.join(" ") : guideId).slice(0, EXPORT_NAME_MAX_CHARS);
  };

  app.get("/api/guides/:guideId/build-file", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    const guide = guideForExport(guideId, ".build");
    const name = exportName(guide, guideId);
    // Outside the try: a failing resolver setup is a server error, not damaged stored data.
    const resolvers = buildFileResolvers(options.catalog);
    try {
      return guideToBuildFile(guide, resolvers, name);
    } catch (cause) {
      // the exporter only refuses what the stored guide itself gets wrong (stage order, no stage)
      throw storedDataError(
        `Guide ${guideId} cannot be exported: ${cause instanceof Error ? cause.message : "unknown error"}`,
        cause,
      );
    }
  });

  // The guide as Markdown: names from the release, numbers from the stored PoB results.
  app.get("/api/guides/:guideId/markdown", async (request, reply) => {
    const { guideId } = GuideParams.parse(request.params);
    const guide = guideForExport(guideId, "Markdown");
    const resolvers = await markdownResolvers(guide, options.catalog, options.calc);
    let markdown: string;
    try {
      markdown = guideToMarkdown(guide, resolvers);
    } catch (cause) {
      // Unresolved references: a stored result or a release entity the guide names is missing or
      // damaged. The exporter's message already says "cannot be exported".
      throw storedDataError(
        `Guide ${guideId}: ${cause instanceof Error ? cause.message : "unknown error"}`,
        cause,
      );
    }
    return reply
      .header("content-type", "text/markdown; charset=utf-8")
      .header(
        "content-disposition",
        `attachment; filename="${markdownFileName(exportName(guide, guideId))}"`,
      )
      .send(markdown);
  });

  // A build the player pasted as Path of Building code, calculated for the app's calc profiles.
  app.post("/api/pob/import", { bodyLimit: POB_IMPORT_BODY_LIMIT_BYTES }, async (request) => {
    const { code } = PobImportRequest.parse(request.body);
    if (options.importPobCode === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.catalogOnlyReason ?? "Importing a build needs the Path of Building engine.",
      );
    }
    if (options.calcProfiles.length === 0) {
      throw new ForgeError("calc_unavailable", "No calc profile is configured to calculate with.");
    }
    let imported: PobImportView;
    try {
      imported = await options.importPobCode(code, options.calcProfiles);
    } catch (cause) {
      const reason = (cause instanceof Error ? cause.message : "unknown reason").slice(
        0,
        MAX_ERROR_MESSAGE_CHARS,
      );
      if ((cause as { kind?: unknown } | null)?.kind === "build_load_failed") {
        // The player's code, not the server: say what PoB said.
        throw new ForgeError(
          "invalid_request",
          `Path of Building could not load this build: ${reason}`,
          { cause },
        );
      }
      logger.error("PoB import failed", { error: cause });
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building could not calculate this build: ${reason}`,
        { cause },
      );
    }
    const checked = PobImportView.safeParse(imported);
    if (!checked.success) {
      // The engine's answer does not fit the contract: the server's problem, not the player's code.
      throw storedDataError(
        "The calculation of the pasted build returned an unexpected answer.",
        checked.error,
      );
    }
    return checked.data;
  });

  // Upgrade paths of a pasted build (F-18): starts a review job; PoB measures for minutes.
  app.post(
    "/api/pob/upgrades",
    { bodyLimit: POB_IMPORT_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const { code } = PobUpgradeRequest.parse(request.body);
      if (options.upgradeReviews === undefined) {
        throw new ForgeError(
          "calc_unavailable",
          options.importPobCode === undefined
            ? (options.catalogOnlyReason ?? "Upgrade paths need the Path of Building engine.")
            : (options.reviewUnavailableReason ?? "Upgrade paths are not configured."),
        );
      }
      return reply.code(202).send(options.upgradeReviews.start(code));
    },
  );

  // Respec plan of a pasted character to a guide stage's tree (F-18): starts a job; PoB measures for minutes.
  app.post(
    "/api/respec-plan",
    { bodyLimit: POB_IMPORT_BODY_LIMIT_BYTES * 2 },
    async (request, reply) => {
      const body = RespecPlanRequest.parse(request.body);
      if (options.respecPlans === undefined) {
        throw new ForgeError(
          "calc_unavailable",
          options.importPobCode === undefined
            ? (options.catalogOnlyReason ?? "The respec plan needs the Path of Building engine.")
            : (options.reviewUnavailableReason ?? "The respec plan is not configured."),
        );
      }
      return reply.code(202).send(options.respecPlans.start(body));
    },
  );

  // The state of a respec plan: running with progress, done with the view, or failed.
  app.get("/api/respec-plan/:jobId", async (request, reply) => {
    const { jobId } = RespecJobParams.parse(request.params);
    if (options.respecPlans === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.reviewUnavailableReason ?? "The respec plan is not available in this app.",
      );
    }
    const job = options.respecPlans.get(jobId);
    if (job === undefined) {
      return reply.code(404).send({
        error: {
          code: "not_found",
          message: "This plan is unknown or too old. Plan the respec again.",
        },
      });
    }
    return job;
  });

  // One item copied in the game against a pasted build (F-29): a few PoB calculations, so it answers directly.
  app.post("/api/pob/item-check", { bodyLimit: POB_IMPORT_BODY_LIMIT_BYTES }, async (request) => {
    const { code, itemText } = PobItemCheckRequest.parse(request.body);
    if (options.checkPobItem === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.importPobCode === undefined
          ? (options.catalogOnlyReason ?? "Checking an item needs the Path of Building engine.")
          : (options.reviewUnavailableReason ?? "Checking an item is not configured."),
      );
    }
    return PobItemCheckView.parse(await options.checkPobItem(code, itemText));
  });

  // The free tree editor (F-06): stats of a pasted build with another tree, and PoB's power report.
  app.post("/api/tree-editor/calc", { bodyLimit: POB_IMPORT_BODY_LIMIT_BYTES }, async (request) => {
    const body = TreeEditorRequest.parse(request.body);
    if (options.treeEditor === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.catalogOnlyReason ?? "The tree editor needs the Path of Building engine.",
      );
    }
    let view: TreeEditorView;
    try {
      view = await options.treeEditor(body);
    } catch (cause) {
      const kind = (cause as { kind?: unknown } | null)?.kind;
      const message = (cause instanceof Error ? cause.message : "unknown reason").slice(
        0,
        MAX_ERROR_MESSAGE_CHARS,
      );
      if (kind === "invalid_request" || kind === "invalid_tree") {
        throw new ForgeError("invalid_request", message, { cause });
      }
      logger.error("tree editor failed", { error: cause });
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building could not calculate this tree: ${message}`,
        { cause },
      );
    }
    const checked = TreeEditorView.safeParse(view);
    if (!checked.success) {
      throw storedDataError("The tree calculation returned an unexpected answer.", checked.error);
    }
    return checked.data;
  });

  // Market prices of catalog items (F-14), for the guide's gear cards: the same answer as the
  // economy.price tool. Without an economy (switched off in the app) the route says so.
  app.post("/api/economy/price", async (request) => {
    const input = EconomyTools["economy.price"].input.parse(request.body);
    if (options.economy === undefined) {
      throw new ForgeError("economy_failed", "Market prices are switched off in this app.");
    }
    return EconomyTools["economy.price"].output.parse(await options.economy(input));
  });

  // League of the trade links on the guide's gear cards: the same one the prices are for.
  app.get("/api/economy/league", async () => {
    if (options.economyLeague === undefined) {
      throw new ForgeError("economy_failed", "Market prices are switched off in this app.");
    }
    return { league: await options.economyLeague() };
  });

  // The state of an upgrade review: running with progress, done with the view, or failed.
  app.get("/api/pob/upgrades/:jobId", async (request, reply) => {
    const { jobId } = UpgradeJobParams.parse(request.params);
    if (options.upgradeReviews === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.reviewUnavailableReason ?? "Upgrade paths are not available in this app.",
      );
    }
    const job = options.upgradeReviews.get(jobId);
    if (job === undefined) {
      return reply.code(404).send({
        error: {
          code: "not_found",
          message: "This review is unknown or too old. Start the review again.",
        },
      });
    }
    return job;
  });

  // The stage's build as Path of Building code: the exact build its numbers were calculated on.
  app.get("/api/guides/:guideId/stages/:stageKey/pob-code", async (request) => {
    const { guideId, stageKey } = StageParams.parse(request.params);
    const guide = guideForExport(guideId, "Path of Building code");
    const stage = guide.progression.stages.find((s) => s.key === stageKey);
    if (stage === undefined) {
      throw new ForgeError("unknown_run", `Guide ${guideId} has no stage ${stageKey}.`);
    }
    if (options.exportPobCode === undefined) {
      throw new ForgeError(
        "calc_unavailable",
        options.catalogOnlyReason ?? "Path of Building codes need the Path of Building engine.",
      );
    }
    const { profile } = PobCodeQuery.parse(request.query);
    const shown =
      profile === undefined ? undefined : await stageCalcSettings(stage, profile, guideId);
    const settings = shown?.settings;
    let exported: { code: string; calcId?: CalcId; result?: CalcResult };
    try {
      exported = await options.exportPobCode(stage.state, settings);
    } catch (cause) {
      logger.error("PoB code export failed", { guideId, stageKey, error: cause });
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building could not export stage ${stage.label}: ${cause instanceof Error ? cause.message : "unknown error"}`,
        { cause },
      );
    }
    // The code must open with the guide's numbers: PoB must calculate the same result now. The
    // results are compared, not their ids: an id also hashes PoB's saved XML, whose order differs
    // from one PoB start to the next, so ids of the same build never match across restarts.
    if (shown !== undefined) {
      const difference =
        exported.result === undefined
          ? "no result"
          : differenceFromStored(shown.result, exported.result);
      if (difference !== undefined) {
        logger.error("PoB code would not show the guide's numbers", {
          guideId,
          stageKey,
          stored: shown.calcId,
          now: exported.calcId,
          difference,
          pobVersion: guide.metadata.pobVersion,
        });
        throw new ForgeError(
          "calc_unavailable",
          `Path of Building now calculates stage ${stage.label} differently from the guide (the calc profile, the game data or Path of Building changed). Revalidate the guide to get a matching code.`,
        );
      }
    }
    const code = exported.code;
    return {
      guideId,
      stageKey,
      label: stage.label,
      pobVersion: guide.metadata.pobVersion,
      ...(settings === undefined ? {} : { calcProfile: settings.profile }),
      code,
    };
  });

  // A guide file is large (the guide and its stored PoB results), so this route takes more than the default.
  app.post("/api/guides/import", { bodyLimit: GUIDE_FILE_LIMIT_BYTES }, async (request, reply) => {
    if (options.importGuide === undefined) {
      throw new ForgeError("invalid_request", "Importing guides needs the run store.");
    }
    const parsed = GuideFile.safeParse(request.body);
    if (!parsed.success) {
      throw new ForgeError("invalid_request", "This is not a valid Astrolabe guide file.", {
        cause: parsed.error,
      });
    }
    options.importGuide(parsed.data, new Date().toISOString());
    reply.code(201);
    return { guideId: parsed.data.guide.metadata.guideId };
  });

  app.get("/api/guides/:guideId/file", async (request) => {
    const { guideId } = GuideParams.parse(request.params);
    if (options.findGuide === undefined) {
      throw new ForgeError("invalid_request", "Exporting guides needs the run store.");
    }
    const stored = options.findGuide(guideId);
    if (stored === undefined) throw new ForgeError("unknown_run", `No stored guide ${guideId}.`);
    const guide = PublishedGuide.safeParse(stored);
    if (!guide.success) {
      throw storedDataError(`Stored guide ${guideId} is not a valid guide.`, guide.error);
    }
    const results: Record<string, CalcResult> = {};
    const missing: string[] = [];
    for (const calcId of collectCalcIds(guide.data)) {
      const parsedId = CalcId.safeParse(calcId);
      const result = parsedId.success ? await options.calc.getResult(parsedId.data) : undefined;
      const valid = CalcResult.safeParse(result);
      if (valid.success && valid.data.calcId === calcId) results[calcId] = valid.data;
      else missing.push(calcId);
    }
    if (missing.length > 0) {
      // The guide names results the server itself stored; missing or damaged ones are the
      // server's data problem, not a bad request (same code as /markdown).
      throw storedDataError(
        `Guide ${guideId} cannot be exported: no valid stored result for ${missing.join(", ")}.`,
      );
    }
    return GuideFile.parse({ format: GUIDE_FILE_FORMAT, version: 1, guide: guide.data, results });
  });

  app.post("/api/runs", async (request, reply) => {
    const body = CreateRunBody.parse(request.body);
    const created = await engine.createRun(
      body.request,
      body.pipelineId ?? options.defaultPipelineId,
    );
    return reply.code(201).send(created);
  });

  app.get("/api/runs/:runId", async (request) => {
    const { runId } = RunParams.parse(request.params);
    return engine.view(runId);
  });

  // Where the time of a run went (client vs. server), derived from its events.
  app.get("/api/runs/:runId/timing", async (request) => {
    const { runId } = RunParams.parse(request.params);
    await engine.view(runId); // 404 for an unknown run
    return summarizeRunTiming(runId, engine.eventsAfter(runId, -1));
  });

  // Local telemetry: where the time of a run went (stages, gates, jobs, calc, pool).
  app.get("/api/runs/:runId/telemetry", async (request) => {
    const { runId } = RunParams.parse(request.params);
    return engine.telemetry(runId);
  });

  app.get("/api/telemetry/runs", async () => ({ runs: engine.recentRuns(TELEMETRY_LIST_LIMIT) }));

  // The newest runs as plain text for "Copy diagnostics".
  app.get("/api/telemetry/report", async (_request, reply) => {
    const parts: string[] = [];
    for (const run of engine.recentRuns(TELEMETRY_REPORT_RUNS)) {
      try {
        parts.push(renderRunTelemetry(run, await engine.telemetry(run.runId)));
      } catch (error) {
        // A damaged run must not hide the others: the report is for broken states.
        logger.error("telemetry of a run could not be summarised", { runId: run.runId, error });
        parts.push(
          `Run ${run.runId} (${run.phase}): telemetry unavailable (${error instanceof Error ? error.message : "unknown error"})`,
        );
      }
    }
    return reply
      .type("text/plain; charset=utf-8")
      .send(parts.length === 0 ? "(no runs yet)" : parts.join("\n\n"));
  });

  app.get("/api/runs/:runId/candidates", async (request) => {
    const { runId } = RunParams.parse(request.params);
    return CandidateComparisonView.parse(
      await buildCandidateView(await engine.view(runId), options.catalog, options.calc),
    );
  });

  app.post("/api/runs/:runId/session-code", async (request) => {
    const { runId } = RunParams.parse(request.params);
    return engine.issueSessionCode(runId);
  });

  app.post("/api/runs/:runId/interventions", async (request) => {
    const { runId } = RunParams.parse(request.params);
    return engine.intervene(runId, UserIntervention.parse(request.body));
  });

  app.get("/api/runs/:runId/events", async (request, reply) => {
    const { runId } = RunParams.parse(request.params);
    await engine.view(runId); // 404 before the stream starts
    const lastId = request.headers["last-event-id"] ?? (request.query as { after?: string }).after;
    const after = lastId === undefined ? -1 : Number(lastId);
    if (!Number.isInteger(after) || after < -1) {
      return reply
        .code(400)
        .send({ error: { code: "invalid_request", message: "Bad Last-Event-ID" } });
    }
    if (openStreams >= MAX_SSE_STREAMS) {
      return reply
        .code(429)
        .send({ error: { code: "too_many_streams", message: "Too many event streams" } });
    }
    openStreams += 1;
    streamEvents(reply, engine, runId, after, () => (openStreams -= 1));
    return reply;
  });

  // Time of the last authorised /mcp call the transport answered successfully: proof that a Claude client reached this server.
  let mcpLastCallAt: string | undefined;

  app.get("/api/claude/status", async () => ({ mcpLastCallAt: mcpLastCallAt ?? null }));

  app.post("/mcp", async (request, reply) => {
    const server = createForgeMcpServer(options);
    // No sessionIdGenerator: stateless mode; all run state lives in the engine.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport
        .close()
        .catch((error: unknown) => logger.error("mcp transport close failed", { error }));
      void server
        .close()
        .catch((error: unknown) => logger.error("mcp server close failed", { error }));
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(
        request.raw,
        reply.raw,
        parseStringifiedArguments(request.body),
      );
      if (reply.raw.statusCode < 400) mcpLastCallAt = new Date().toISOString();
    } catch (error) {
      logger.error("mcp request failed", { error });
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal error" },
            id: null,
          }),
        );
      }
    }
  });
  const methodNotAllowed = async (_request: unknown, reply: FastifyReply) =>
    reply
      .code(405)
      .header("allow", "POST")
      .send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed (stateless server)" },
        id: null,
      });
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  return app;
}

/** Server-Sent Events: replay from the store after `after`, then live; ids are run seqs. */
function streamEvents(
  reply: FastifyReply,
  engine: ForgeEngine,
  runId: string,
  after: number,
  onClose: () => void,
): void {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  let lastSeq = after;
  const send = (event: RunEvent) => {
    if (event.seq <= lastSeq || res.destroyed) return;
    lastSeq = event.seq;
    res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  // Subscribe first, then replay: events emitted in between are deduplicated by seq.
  const buffered: RunEvent[] = [];
  let replaying = true;
  const unsubscribe = engine.subscribe(runId, (event) =>
    replaying ? buffered.push(event) : send(event),
  );
  for (const event of engine.eventsAfter(runId, after)) send(event);
  replaying = false;
  for (const event of buffered) send(event);
  const keepAlive = setInterval(() => {
    if (!res.destroyed) res.write(": keep-alive\n\n");
  }, SSE_KEEPALIVE_MS);
  // "close" also follows a socket error; the error itself needs a listener so it is not thrown.
  res.on("error", () => res.destroy());
  res.on("close", () => {
    clearInterval(keepAlive);
    unsubscribe();
    onClose();
  });
}

/** Runs the telemetry list shows, and how many the diagnostics text covers. */
const TELEMETRY_LIST_LIMIT = 30;
const TELEMETRY_REPORT_RUNS = 3;

/** Fixed-length digest so timingSafeEqual never sees different lengths. */
function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * What differs between the result a guide stored and the one PoB gives now for the same build
 * and settings, or undefined when they agree (PoB version, game data, profile, main skill, overrides, stats).
 */
function differenceFromStored(stored: CalcResult, now: CalcResult): string | undefined {
  for (const key of ["pobVersion", "dataReleaseId", "calcProfile", "mainSkill"] as const) {
    if (stored[key] !== now[key]) return key;
  }
  if (JSON.stringify(stored.overrides ?? {}) !== JSON.stringify(now.overrides ?? {})) {
    return "overrides";
  }
  const names = new Set([...Object.keys(stored.stats), ...Object.keys(now.stats)]);
  for (const name of [...names].sort()) {
    if (stored.stats[name] !== now.stats[name]) return `stat ${name}`;
  }
  return undefined;
}
