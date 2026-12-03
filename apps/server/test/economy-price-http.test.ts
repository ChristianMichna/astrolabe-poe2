import { afterAll, describe, expect, it } from "vitest";
import { EconomyTools } from "@astrolabe/contracts/economy";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, fixtureCatalog } from "./fixtures.js";

/* POST /api/economy/price with a stand-in price source: the answer, a bad request, no economy. */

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

const BOOK = EconomyTools["economy.price"].output.parse({
  league: "Fixture League",
  inCurrencyItemId: "FixCurrency",
  prices: [
    {
      item: { kind: "uniqueItem", id: "FixUnique" },
      price: { status: "uncalibrated", reason: "No listing for this item." },
    },
  ],
  fetchedAt: "2026-01-01T00:00:00Z",
  freshness: "fresh",
});

describe("/api/economy/price", () => {
  const open: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of open) await close();
  });
  const make = (extra: Partial<AppOptions>) => {
    const made = appWith(extra);
    open.push(made.close);
    return made.app;
  };
  const request = (app: FastifyInstance, payload: object): Promise<LightMyRequestResponse> =>
    app.inject({ method: "POST", url: "/api/economy/price", headers, payload });

  it("answers like the economy.price tool", async () => {
    const seen: unknown[] = [];
    const app = make({
      economy: (input) => {
        seen.push(input);
        return Promise.resolve(BOOK);
      },
    });
    const answer = await request(app, { items: [{ kind: "uniqueItem", id: "FixUnique" }] });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual(BOOK);
    expect(seen).toEqual([{ items: [{ kind: "uniqueItem", id: "FixUnique" }] }]);
  });

  it("rejects a request that does not fit the tool's input with 400", async () => {
    const app = make({ economy: () => Promise.resolve(BOOK) });
    expect((await request(app, { items: [] })).statusCode).toBe(400);
  });

  it("says so (409, economy_failed) when market prices are switched off", async () => {
    const answer = await request(make({}), { items: [{ kind: "uniqueItem", id: "FixUnique" }] });
    expect(answer.statusCode).toBe(409);
    expect(answer.json<{ error: { code: string } }>().error.code).toBe("economy_failed");
  });

  it("names the league of the trade links, or says prices are off", async () => {
    const app = make({ economyLeague: () => Promise.resolve("Fixture League") });
    const answer = await app.inject({ method: "GET", url: "/api/economy/league", headers });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ league: "Fixture League" });
    const off = await make({}).inject({ method: "GET", url: "/api/economy/league", headers });
    expect(off.statusCode).toBe(409);
  });
});
