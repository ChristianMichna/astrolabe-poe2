import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { BuildState, type CalcOutcome } from "@astrolabe/contracts/build";
import {
  SkillRankingRequest,
  type CalcResult,
  type SkillRankingJob,
  type SkillRankingView,
} from "@astrolabe/contracts/calc";
import { CalcId } from "@astrolabe/contracts/common";
import { CalcFake } from "../src/calc/calc-fake.js";
import {
  RANKING_CANCELLED,
  rankingClasses,
  SkillRanker,
  SkillRankingJobs,
  storedRankings,
  type BareSkeleton,
} from "../src/calc/skill-ranking.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, fixtureCatalog, RELEASE } from "./fixtures.js";

/*
 * Skill ranking with a scripted skeleton and made-up numbers: which gems are measured, how a
 * failure is listed, the job states and the routes. PoB's numbers themselves are not checked.
 */

const POB = "0.0.1-test";
const ask = (classId: string) => SkillRankingRequest.parse({ classId });

const result = (calcId: string, stats: Record<string, number>, pobVersion = POB): CalcResult => ({
  calcId: CalcId.parse(calcId),
  pobVersion,
  dataReleaseId: RELEASE,
  calcProfile: "mapping",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats,
  warnings: [],
  unsupportedMods: [],
});

const state = (gemId: string, level: number) =>
  BuildState.parse({
    classId: "FixClassA",
    level: 20,
    tree: { allocated: [] },
    skills: [{ key: "main", role: "main", gem: { gemId, level }, supports: [] }],
    items: [
      {
        slot: "Weapon 1",
        item: {
          kind: "crafted",
          baseItemId: "FixBase",
          rarity: "normal",
          mods: [],
          socketables: [],
        },
      },
    ],
    config: {},
  });

/**
 * FixGemMain measures, FixGemOther fails in PoB, FixGemSupport throws while the skeleton is built.
 */
function ranker(
  opts: {
    pobVersion?: string;
    anyTags?: string[];
    getResult?: (id: string) => Promise<CalcResult | undefined>;
  } = {},
) {
  const asked: string[] = [];
  const results = new Map<string, CalcResult>([
    ["calc-main", result("calc-main", { CombinedDPS: 12, Life: 30, Other: 1 }, opts.pobVersion)],
  ]);
  const skeleton: BareSkeleton = {
    bareSkeleton: ({ classId, mainSkillId }) => {
      asked.push(`${classId}:${mainSkillId}`);
      if (mainSkillId === "FixGemSupport") {
        return Promise.reject(
          new Error("Fixture: no weapon", {
            cause: { code: "calc_failed", message: "PoB said no" },
          }),
        );
      }
      const outcome: CalcOutcome =
        mainSkillId === "FixGemMain"
          ? { status: "ok", calcId: CalcId.parse("calc-main") }
          : { status: "failed", error: { code: "calc_failed", message: "Fixture: PoB refused" } };
      return Promise.resolve({ state: state(mainSkillId, 7), outcome, calcProfile: "mapping" });
    },
  };
  const catalog = fixtureCatalog();
  return {
    asked,
    ranker: new SkillRanker({
      skeleton,
      getResult: opts.getResult ?? ((id) => Promise.resolve(results.get(id))),
      catalog,
      pobVersion: POB,
      settings: {
        ...(opts.anyTags === undefined ? {} : { anyTags: opts.anyTags }),
        gemKinds: ["fixture_kind"],
        stats: ["CombinedDPS", "Life"],
        level: 20,
        calcProfile: "mapping",
        concurrency: 2,
      },
      logger: createMemoryLogger(),
    }),
  };
}

const run = (progress: [number, number][] = []) => ({
  signal: new AbortController().signal,
  onProgress: (done: number, total: number) => progress.push([done, total]),
});

describe("SkillRanker", () => {
  it("measures every gem of the ranked kinds and lists failures with their reason", async () => {
    const { ranker: r, asked } = ranker();
    const progress: [number, number][] = [];
    const view = await r.rank(ask("FixClassA"), run(progress));
    expect(asked.sort()).toEqual([
      "FixClassA:FixGemMain",
      "FixClassA:FixGemOther",
      "FixClassA:FixGemSupport",
    ]);
    expect(progress.at(-1)).toEqual([3, 3]);
    expect(view).toMatchObject({ pobVersion: POB, classId: "FixClassA", calcProfile: "mapping" });
    const byGem = Object.fromEntries(view.entries.map((e) => [e.gemId, e.outcome]));
    expect(byGem.FixGemMain).toEqual({
      status: "ok",
      gemLevel: 7,
      weaponBaseId: "FixBase",
      // only the configured stats
      stats: { CombinedDPS: 12, Life: 30 },
      source: {
        kind: "pob",
        pobVersion: POB,
        dataReleaseId: RELEASE,
        calcProfile: "mapping",
        calcId: "calc-main",
      },
    });
    expect(byGem.FixGemOther).toEqual({ status: "failed", message: "Fixture: PoB refused" });
    // PoB's own reason travels in the cause
    expect(byGem.FixGemSupport).toEqual({
      status: "failed",
      message: "Fixture: no weapon: PoB said no",
    });
  });

  it("lists every skill as failed when none can be measured", async () => {
    const { ranker: r } = ranker({ getResult: () => Promise.reject(new Error("Fixture: gone")) });
    const view = await r.rank(ask("FixClassA"), run());
    expect(view.calcProfile).toBe("mapping");
    expect(view.entries.map((e) => e.outcome.status)).toEqual(["failed", "failed", "failed"]);
    expect(view.entries.find((e) => e.gemId === "FixGemMain")?.outcome).toEqual({
      status: "failed",
      message: "Fixture: gone",
    });
  });

  it("does not take a result of another PoB version", async () => {
    const { ranker: r } = ranker({ pobVersion: "9.9.9" });
    const view = await r.rank(ask("FixClassA"), run());
    const main = view.entries.find((e) => e.gemId === "FixGemMain");
    expect(main?.outcome).toMatchObject({ status: "failed", message: /PoB 9\.9\.9/ });
  });

  it("ranks only gems with one of the configured tags", async () => {
    const { ranker: r, asked } = ranker({ anyTags: ["no_such_tag"] });
    await expect(r.rank(ask("FixClassA"), run())).rejects.toThrow(/no gems of the kinds/);
    expect(asked).toEqual([]);
  });

  it("refuses a class the release does not have", async () => {
    const { ranker: r, asked } = ranker();
    await expect(r.rank(ask("NoSuchClass"), run())).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(asked).toEqual([]);
  });

  it("lists the classes by name", () => {
    expect(rankingClasses(fixtureCatalog()).classes.map((c) => c.id)).toEqual([
      "FixClassA",
      "FixClassB",
      "FixClassC",
    ]);
  });
});

const view = (classId: string): SkillRankingView => ({
  pobVersion: POB,
  dataReleaseId: RELEASE,
  classId: ask(classId).classId,
  calcProfile: "mapping",
  measuredAt: "2026-01-01T00:00:00.000Z",
  level: 20,
  stats: ["CombinedDPS"],
  entries: [],
});

/** A runner whose rankings finish when the test says so. */
function controlledJobs() {
  const pending = new Map<
    string,
    { resolve: (v: SkillRankingView) => void; signal: AbortSignal }
  >();
  let n = 0;
  const jobs = new SkillRankingJobs(
    (request, r) =>
      new Promise<SkillRankingView>((resolve, reject) => {
        pending.set(request.classId, { resolve, signal: r.signal });
        r.signal.addEventListener("abort", () => {
          reject(r.signal.reason as Error);
        });
      }),
    createMemoryLogger(),
    { newId: () => `ranking-${String(++n)}` },
  );
  return { jobs, pending };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("SkillRankingJobs", () => {
  it("runs one ranking per class and answers a finished one at once", async () => {
    const { jobs, pending } = controlledJobs();
    const first = jobs.start(ask("FixClassA"));
    expect(jobs.start(ask("FixClassA")).jobId).toBe(first.jobId);
    pending.get("FixClassA")?.resolve(view("FixClassA"));
    await settle();
    expect(jobs.get(first.jobId)?.status).toBe("done");
    const again = jobs.start(ask("FixClassA"));
    expect(again).toMatchObject({ status: "done", view: { classId: "FixClassA" } });
    expect(pending.size).toBe(1);
  });

  it("measures again when asked", async () => {
    const { jobs, pending } = controlledJobs();
    jobs.start(ask("FixClassA"));
    pending.get("FixClassA")?.resolve(view("FixClassA"));
    await settle();
    pending.clear();
    const again = jobs.start(SkillRankingRequest.parse({ classId: "FixClassA", remeasure: true }));
    expect(again.status).toBe("running");
    expect(pending.has("FixClassA")).toBe(true);
  });

  it("refuses a request before cancelling the running ranking", () => {
    const pending: AbortSignal[] = [];
    const jobs = new SkillRankingJobs(
      (_r, r) =>
        new Promise<SkillRankingView>(() => {
          pending.push(r.signal);
        }),
      createMemoryLogger(),
      {
        validate: (r) => {
          if (r.classId === "Nope") throw new Error("Fixture: unknown class");
        },
      },
    );
    jobs.start(ask("FixClassA"));
    expect(() => jobs.start(ask("Nope"))).toThrow(/unknown class/);
    expect(pending[0]?.aborted).toBe(false);
  });

  it("cancels the running ranking when another class starts", async () => {
    const { jobs, pending } = controlledJobs();
    const a = jobs.start(ask("FixClassA"));
    jobs.start(ask("FixClassB"));
    expect(pending.get("FixClassA")?.signal.aborted).toBe(true);
    await settle();
    expect(jobs.get(a.jobId)).toMatchObject({
      status: "failed",
      error: { code: RANKING_CANCELLED },
    });
  });

  it("fails a job whose answer does not fit the contract", async () => {
    const { jobs, pending } = controlledJobs();
    const a = jobs.start(ask("FixClassA"));
    pending.get("FixClassA")?.resolve({ ...view("FixClassA"), stats: [] });
    await settle();
    expect(jobs.get(a.jobId)).toMatchObject({
      status: "failed",
      error: { code: "stored_data_invalid" },
    });
  });
});

const TOKEN = "c".repeat(64);
const headers = { authorization: `Bearer ${TOKEN}`, host: "127.0.0.1:1" };

function appWith(extra: Partial<AppOptions>): FastifyInstance {
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: catalog.dataReleaseId });
  const store = new RunStore(":memory:");
  const engine = new ForgeEngine({
    store,
    telemetry: new TelemetryRecorder(store),
    catalog,
    calc,
    config: CONFIG,
    pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
    calcProfiles: ["default"],
  });
  return createApp({
    engine,
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    ...extra,
  });
}

describe("/api/skill-ranking", () => {
  const apps: FastifyInstance[] = [];
  afterAll(async () => {
    for (const app of apps) await app.close();
  });
  const make = (extra: Partial<AppOptions>) => {
    const app = appWith(extra);
    apps.push(app);
    return app;
  };

  it("lists classes, starts a ranking (202) and answers its state", async () => {
    const { jobs } = controlledJobs();
    const app = make({
      skillRanking: { jobs, classes: () => rankingClasses(fixtureCatalog()) },
    });
    const classes = await app.inject({ method: "GET", url: "/api/skill-ranking/classes", headers });
    expect(classes.statusCode).toBe(200);
    expect(classes.json<{ classes: unknown[] }>().classes).toHaveLength(3);
    const started = await app.inject({
      method: "POST",
      url: "/api/skill-ranking",
      headers,
      payload: { classId: "FixClassA" },
    });
    expect(started.statusCode).toBe(202);
    const job = started.json<SkillRankingJob>();
    const state = await app.inject({
      method: "GET",
      url: `/api/skill-ranking/${job.jobId}`,
      headers,
    });
    expect(state.json()).toMatchObject({ status: "running" });
    const unknown = await app.inject({
      method: "GET",
      url: "/api/skill-ranking/ranking-x",
      headers,
    });
    expect(unknown.statusCode).toBe(404);
    const bad = await app.inject({ method: "GET", url: "/api/skill-ranking/other", headers });
    expect(bad.statusCode).toBe(400);
  });

  it("says why the ranking is not available", async () => {
    const app = make({ skillRankingUnavailableReason: "Fixture: not configured" });
    const res = await app.inject({
      method: "POST",
      url: "/api/skill-ranking",
      headers,
      payload: { classId: "FixClassA" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { message: "Fixture: not configured" } });
    const classes = await app.inject({ method: "GET", url: "/api/skill-ranking/classes", headers });
    expect(classes.statusCode).toBe(409);
  });
});

describe("storedRankings", () => {
  const options = (store: RunStore, pobVersion = POB) => ({
    store,
    pobVersion,
    dataReleaseId: RELEASE,
    settingsKey: "settings-1",
    logger: createMemoryLogger(),
  });

  it("keeps a ranking per class, PoB version and settings", () => {
    const store = new RunStore(":memory:");
    storedRankings(options(store)).save(view("FixClassA"));
    expect(storedRankings(options(store)).load("FixClassA")).toEqual(view("FixClassA"));
    expect(storedRankings(options(store)).load("FixClassB")).toBeUndefined();
    expect(storedRankings(options(store, "9.9.9")).load("FixClassA")).toBeUndefined();
    expect(
      storedRankings({ ...options(store), settingsKey: "other" }).load("FixClassA"),
    ).toBeUndefined();
  });

  it("measures again when the stored ranking is unreadable, and says so", () => {
    const store = new RunStore(":memory:");
    const opts = options(store);
    storedRankings(opts).save({ ...view("FixClassA"), stats: [] });
    expect(storedRankings(opts).load("FixClassA")).toBeUndefined();
    expect(opts.logger.entries).toContainEqual({
      level: "error",
      message: "a stored skill ranking is unreadable and is measured again",
    });
  });
});
