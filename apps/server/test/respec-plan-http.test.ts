import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { RespecPlanJob, RespecPlanView } from "@astrolabe/contracts/calc";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RespecPlanJobs } from "../src/review/respec-jobs.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, fixtureCatalog } from "./fixtures.js";

/* The respec plan routes with a stand-in planner: job start, state, unknown jobs, no engine. */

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

describe("/api/respec-plan", () => {
  const open: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of open) await close();
  });
  const make = (extra: Partial<AppOptions>) => {
    const made = appWith(extra);
    open.push(made.close);
    return made.app;
  };

  it("starts a plan (202) with both codes and answers its state by id", async () => {
    const seen: unknown[] = [];
    let finish: (() => void) | undefined;
    const jobs = new RespecPlanJobs(
      (request) => {
        seen.push(request);
        return new Promise<RespecPlanView>((_resolve, reject) => {
          finish = () => reject(new Error("test over"));
        });
      },
      createMemoryLogger(),
      () => "respec-1",
    );
    const app = make({ respecPlans: jobs, importPobCode: () => Promise.reject(new Error()) });
    const started = await app.inject({
      method: "POST",
      url: "/api/respec-plan",
      headers,
      payload: { code: " mine ", targetCode: "guide", unspentPoints: 2 },
    });
    expect(started.statusCode).toBe(202);
    expect(started.json<RespecPlanJob>()).toMatchObject({ jobId: "respec-1", status: "running" });
    expect(seen).toEqual([{ code: "mine", targetCode: "guide", unspentPoints: 2 }]);
    const state = await app.inject({ method: "GET", url: "/api/respec-plan/respec-1", headers });
    expect(state.json<RespecPlanJob>().status).toBe("running");
    finish?.();
  });

  it("answers 404 for an unknown job, 400 for a bad id or body, 409 without the engine", async () => {
    const jobs = new RespecPlanJobs(
      () => Promise.reject(new Error("unused")),
      createMemoryLogger(),
    );
    const app = make({ respecPlans: jobs, importPobCode: () => Promise.reject(new Error()) });
    expect(
      (await app.inject({ method: "GET", url: "/api/respec-plan/respec-9", headers })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/api/respec-plan/a.b", headers })).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/respec-plan",
          headers,
          payload: { code: "x" },
        })
      ).statusCode,
    ).toBe(400);
    const none = await make({}).inject({
      method: "POST",
      url: "/api/respec-plan",
      headers,
      payload: { code: "x", targetCode: "y" },
    });
    expect(none.statusCode).toBe(409);
  });
});
