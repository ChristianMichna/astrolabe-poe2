import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PobImportView } from "@astrolabe/contracts/calc";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

/* The import route with a stand-in for the PoB engine: status mapping and answer checking. */

const TOKEN = "b".repeat(64);
const headers = { authorization: `Bearer ${TOKEN}`, host: "127.0.0.1:1" };

// Fantasy values: the route is checked, not PoB's numbers.
const okView = (profiles: string[]): PobImportView => ({
  pobVersion: "v0.0.1-test",
  dataReleaseId: RELEASE,
  loadWarnings: [],
  profiles: profiles.map((profile) => ({
    profile,
    outcome: {
      status: "ok" as const,
      result: {
        calcId: `calc-${profile}`,
        pobVersion: "v0.0.1-test",
        dataReleaseId: RELEASE,
        calcProfile: profile,
        inputHash: "a".repeat(64),
        computedAt: "2026-01-01T00:00:00Z",
        stats: { FixStat: 1 },
        warnings: [],
        unsupportedMods: [],
      },
    } as never,
  })),
});

function appWith(
  importPobCode: (code: string, profiles: readonly string[]) => Promise<PobImportView>,
  calcProfiles: string[] = ["default"],
): { app: FastifyInstance; close: () => Promise<void> } {
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: RELEASE });
  const store = new RunStore(":memory:");
  const engine = new ForgeEngine({
    store,
    telemetry: new TelemetryRecorder(store),
    catalog,
    calc,
    config: CONFIG,
    pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
    calcProfiles,
  });
  const app = createApp({
    engine,
    catalog,
    calc,
    calcProfiles,
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    importPobCode,
  });
  return { app, close: () => app.close() };
}

const post = (app: FastifyInstance, code = "fixture-code") =>
  app.inject({ method: "POST", url: "/api/pob/import", headers, payload: { code } });

describe("POST /api/pob/import", () => {
  const open: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const close of open) await close();
  });
  const make = (...args: Parameters<typeof appWith>) => {
    const made = appWith(...args);
    open.push(made.close);
    return made.app;
  };

  it("answers with the calculated build for the app's profiles", async () => {
    const seen: { code: string; profiles: readonly string[] }[] = [];
    const app = make(
      (code, profiles) => {
        seen.push({ code, profiles });
        return Promise.resolve(okView([...profiles]));
      },
      ["mapping", "pinnacle"],
    );
    const answer = await post(app, "  fixture-code ");
    expect(answer.statusCode).toBe(200);
    expect(seen).toEqual([{ code: "fixture-code", profiles: ["mapping", "pinnacle"] }]);
    expect(answer.json<PobImportView>().profiles.map((p) => p.profile)).toEqual([
      "mapping",
      "pinnacle",
    ]);
  });

  it("tells the player what PoB said when it cannot load the code (400)", async () => {
    const app = make(() =>
      Promise.reject(Object.assign(new Error("not a build"), { kind: "build_load_failed" })),
    );
    const answer = await post(app);
    expect(answer.statusCode).toBe(400);
    expect(answer.json<{ error: { message: string } }>().error.message).toContain("not a build");
  });

  it("says the engine failed, not the code (409)", async () => {
    const app = make(() => Promise.reject(new Error("worker gone")));
    const answer = await post(app);
    expect(answer.statusCode).toBe(409);
    expect(answer.json<{ error: { code: string } }>().error.code).toBe("calc_unavailable");
  });

  it("reports an answer that breaks the contract as the server's problem (500), not the player's", async () => {
    const app = make(() => Promise.resolve({ ...okView(["default"]), profiles: [] }));
    const answer = await post(app);
    expect(answer.statusCode).toBe(500);
    expect(answer.json<{ error: { code: string } }>().error.code).toBe("stored_data_invalid");
  });

  it("refuses to calculate when no calc profile is configured", async () => {
    const app = make(() => Promise.resolve(okView([])), []);
    const answer = await post(app);
    expect(answer.statusCode).toBe(409);
    expect(answer.json<{ error: { message: string } }>().error.message).toMatch(/calc profile/);
  });
});
