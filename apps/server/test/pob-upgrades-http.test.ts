import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PobUpgradeJob, PobUpgradeView } from "@astrolabe/contracts/calc";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { UpgradeReviewJobs } from "../src/review/upgrade-jobs.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, fixtureCatalog } from "./fixtures.js";

/* The upgrade review routes with a stand-in review: job start, state, unknown jobs, no engine. */

const TOKEN = "c".repeat(64);
const headers = { authorization: `Bearer ${TOKEN}`, host: "127.0.0.1:1" };

function appWith(extra: Partial<AppOptions>): { app: FastifyInstance; close: () => Promise<void> } {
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
  const app = createApp({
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
  return { app, close: () => app.close() };
}

describe("/api/pob/upgrades", () => {
  const open: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of open) await close();
  });
  const make = (extra: Partial<AppOptions>) => {
    const made = appWith(extra);
    open.push(made.close);
    return made.app;
  };

  it("starts a review (202) and answers its state by id", async () => {
    const codes: string[] = [];
    let finish: (() => void) | undefined;
    const jobs = new UpgradeReviewJobs(
      (code) => {
        codes.push(code);
        // never settles within the test: the job stays running
        return new Promise<PobUpgradeView>((_resolve, reject) => {
          finish = () => {
            reject(new Error("test over"));
          };
        });
      },
      createMemoryLogger(),
      () => "job-1",
    );
    const app = make({ upgradeReviews: jobs, importPobCode: () => Promise.reject(new Error()) });
    const started = await app.inject({
      method: "POST",
      url: "/api/pob/upgrades",
      headers,
      payload: { code: "  fixture-code " },
    });
    expect(started.statusCode).toBe(202);
    expect(started.json<PobUpgradeJob>()).toMatchObject({ jobId: "job-1", status: "running" });
    expect(codes).toEqual(["fixture-code"]);
    const state = await app.inject({ method: "GET", url: "/api/pob/upgrades/job-1", headers });
    expect(state.json<PobUpgradeJob>().status).toBe("running");
    finish?.();
  });

  it("answers 404 for an unknown job, 400 for an id with path characters, 409 without reviews", async () => {
    const jobs = new UpgradeReviewJobs(
      () => Promise.reject(new Error("unused")),
      createMemoryLogger(),
    );
    const app = make({ upgradeReviews: jobs, importPobCode: () => Promise.reject(new Error()) });
    const unknown = await app.inject({ method: "GET", url: "/api/pob/upgrades/job-9", headers });
    expect(unknown.statusCode).toBe(404);
    const bad = await app.inject({ method: "GET", url: "/api/pob/upgrades/a.b", headers });
    expect(bad.statusCode).toBe(400);
    const none = await make({}).inject({
      method: "GET",
      url: "/api/pob/upgrades/job-9",
      headers,
    });
    expect(none.statusCode).toBe(409);
  });

  it("says why there are no upgrade paths without the engine or without a config", async () => {
    const noEngine = make({});
    const a = await noEngine.inject({
      method: "POST",
      url: "/api/pob/upgrades",
      headers,
      payload: { code: "x" },
    });
    expect(a.statusCode).toBe(409);
    expect(a.json<{ error: { message: string } }>().error.message).toMatch(/Path of Building/);
    const noConfig = make({
      importPobCode: () => Promise.reject(new Error()),
      reviewUnavailableReason: "Upgrade paths are not configured (no review config).",
    });
    const b = await noConfig.inject({
      method: "POST",
      url: "/api/pob/upgrades",
      headers,
      payload: { code: "x" },
    });
    expect(b.statusCode).toBe(409);
    expect(b.json<{ error: { message: string } }>().error.message).toMatch(/not configured/);
  });

  it("refuses an empty code (400)", async () => {
    const app = make({});
    const answer = await app.inject({
      method: "POST",
      url: "/api/pob/upgrades",
      headers,
      payload: { code: "   " },
    });
    expect(answer.statusCode).toBe(400);
  });

  it("checks one item: passes the code and the text on, 409 without the engine, 400 for empty text", async () => {
    const seen: string[] = [];
    const checked = make({
      importPobCode: () => Promise.reject(new Error()),
      checkPobItem: (code, itemText) => {
        seen.push(code, itemText);
        return Promise.reject(new Error("stand-in"));
      },
    });
    const failed = await checked.inject({
      method: "POST",
      url: "/api/pob/item-check",
      headers,
      payload: { code: "fixture-code", itemText: " Rarity: Rare " },
    });
    expect(failed.statusCode).toBe(500);
    expect(seen).toEqual(["fixture-code", "Rarity: Rare"]);
    const none = await make({}).inject({
      method: "POST",
      url: "/api/pob/item-check",
      headers,
      payload: { code: "x", itemText: "Rarity: Rare" },
    });
    expect(none.statusCode).toBe(409);
    const empty = await make({}).inject({
      method: "POST",
      url: "/api/pob/item-check",
      headers,
      payload: { code: "x", itemText: "  " },
    });
    expect(empty.statusCode).toBe(400);
  });
});
