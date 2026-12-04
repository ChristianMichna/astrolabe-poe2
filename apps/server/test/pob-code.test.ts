import { describe, expect, it } from "vitest";
import type { BuildState } from "@astrolabe/contracts/build";
import { CalcResult } from "@astrolabe/contracts/calc";
import { CalcId } from "@astrolabe/contracts/common";
import type { PobExportSettings } from "../src/calc/pob-calc.js";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

const TOKEN = "c".repeat(64);
const headers = { host: "127.0.0.1:1", authorization: `Bearer ${TOKEN}` };
const GUIDE_ID = guide.metadata.guideId;
const validation = { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true };
const stored = {
  ...guide,
  validation,
  metadata: { ...guide.metadata, dataReleaseId: RELEASE },
};
const STAGE = stored.progression.stages[0];
if (STAGE === undefined) throw new Error("the guide fixture has no stage");
const url = (stageKey: string, query = "") =>
  `/api/guides/${GUIDE_ID}/stages/${stageKey}/pob-code${query}`;
/** The stored result behind the fixture stage's `fixture-profile` outcome (calc-1). */
const STORED = CalcResult.parse({
  calcId: "calc-1",
  pobVersion: "v0.0.1-test",
  dataReleaseId: RELEASE,
  calcProfile: "fixture-profile",
  inputHash: "a".repeat(64),
  computedAt: "2026-11-26T12:00:00Z",
  mainSkill: "Fixture Group",
  overrides: { fixtureOption: 3 },
  stats: { FixtureStatA: 1 },
  warnings: [],
  unsupportedMods: [],
});

function app(options: {
  findGuide?: (id: string) => unknown;
  exportPobCode?: NonNullable<AppOptions["exportPobCode"]>;
  catalogOnlyReason?: string;
  results?: Record<string, CalcResult>;
}) {
  const store = new RunStore(":memory:");
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: RELEASE });
  const results = options.results;
  if (results !== undefined) calc.getResult = (calcId) => Promise.resolve(results[calcId]);
  return createApp({
    engine: new ForgeEngine({
      store,
      catalog,
      calc,
      config: CONFIG,
      pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
      calcProfiles: ["default"],
    }),
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    ...(options.findGuide === undefined ? {} : { findGuide: options.findGuide }),
    ...(options.exportPobCode === undefined ? {} : { exportPobCode: options.exportPobCode }),
    ...(options.catalogOnlyReason === undefined
      ? {}
      : { catalogOnlyReason: options.catalogOnlyReason }),
  });
}

describe("GET /api/guides/:guideId/stages/:stageKey/pob-code", () => {
  it("needs the access token", async () => {
    const res = await app({ findGuide: () => stored }).inject({
      method: "GET",
      url: url(STAGE.key),
      headers: { host: headers.host },
    });
    expect(res.statusCode).toBe(401);
  });

  it("exports the stage's own build state with PoB", async () => {
    const exported: BuildState[] = [];
    const res = await app({
      findGuide: () => stored,
      exportPobCode: (state) => {
        exported.push(state);
        return Promise.resolve({ code: "fixture-pob-code" });
      },
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      guideId: GUIDE_ID,
      stageKey: STAGE.key,
      label: STAGE.label,
      pobVersion: stored.metadata.pobVersion,
      code: "fixture-pob-code",
    });
    // The state as the stored guide parses (schema defaults filled in), not as written in the fixture.
    expect(exported).toEqual([PublishedGuide.parse(stored).progression.stages[0]?.state]);
  });

  it("answers 404 for a stage the guide does not have", async () => {
    const res = await app({
      findGuide: () => stored,
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url("no-such-stage"), headers });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/no stage/);
  });

  it("answers 404 for an unknown guide", async () => {
    const res = await app({
      findGuide: () => undefined,
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(404);
  });

  it("reports a stored value that is not a guide as a server data error", async () => {
    const res = await app({
      findGuide: () => ({ nope: true }),
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(500);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("stored_data_invalid");
  });

  it("says why there is no code without the PoB engine instead of sending an empty one", async () => {
    const res = await app({
      findGuide: () => stored,
      catalogOnlyReason: "Path of Building is not installed.",
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: { code: "calc_unavailable", message: "Path of Building is not installed." },
    });
  });

  it("turns a failed PoB export into a visible error with the cause", async () => {
    const res = await app({
      findGuide: () => stored,
      exportPobCode: () => Promise.reject(new Error("PoB did not apply the patch as planned: x")),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(
      /could not export stage .*did not apply the patch/,
    );
  });

  it("refuses a guide built with another data release", async () => {
    const res = await app({
      findGuide: () => ({
        ...stored,
        metadata: { ...stored.metadata, dataReleaseId: "poe2-0.0+r1" },
      }),
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/revalidate it first/);
  });

  it("writes the profile, overrides and main skill of the shown result into the code", async () => {
    const calls: (PobExportSettings | undefined)[] = [];
    const res = await app({
      findGuide: () => stored,
      results: { "calc-1": STORED },
      exportPobCode: (_state, settings) => {
        calls.push(settings);
        return Promise.resolve({
          code: "fixture-pob-code",
          calcId: STORED.calcId,
          result: STORED,
        });
      },
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=fixture-profile"), headers });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ calcProfile: string }>().calcProfile).toBe("fixture-profile");
    // The main skill stays the build's own selection; comparing the result covers it.
    expect(calls).toEqual([{ profile: "fixture-profile", overrides: { fixtureOption: 3 } }]);
  });

  it("gives the code when PoB calculates the same numbers under another id (the id depends on the PoB process)", async () => {
    const res = await app({
      findGuide: () => stored,
      results: { "calc-1": STORED },
      exportPobCode: () =>
        Promise.resolve({
          code: "fixture-pob-code",
          calcId: CalcId.parse("calc-other"),
          result: { ...STORED, calcId: CalcId.parse("calc-other"), inputHash: "b".repeat(64) },
        }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=fixture-profile"), headers });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ code: string }>().code).toBe("fixture-pob-code");
  });

  it.each([
    ["a stat", { ...STORED, stats: { FixtureStatA: 2 } }],
    ["a stat PoB newly reports", { ...STORED, stats: { FixtureStatA: 1, FixtureStatB: 0 } }],
    ["the PoB version", { ...STORED, pobVersion: "v0.0.2-test" }],
    ["the main skill", { ...STORED, mainSkill: "Other Group" }],
    ["the overrides", { ...STORED, overrides: { fixtureOption: 4 } }],
    ["no result at all", undefined],
  ])("refuses a code PoB would open with other numbers than the guide (%s)", async (_what, now) => {
    const res = await app({
      findGuide: () => stored,
      results: { "calc-1": STORED },
      exportPobCode: () =>
        Promise.resolve({
          code: "fixture-pob-code",
          calcId: STORED.calcId,
          ...(now === undefined ? {} : { result: CalcResult.parse(now) }),
        }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=fixture-profile"), headers });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(
      /calculates stage .* differently from the guide/,
    );
  });

  it("rejects an invalid profile id", async () => {
    const res = await app({
      findGuide: () => stored,
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=NOT%20VALID"), headers });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a profile the stage has no result for instead of exporting other settings", async () => {
    const res = await app({
      findGuide: () => stored,
      results: { "calc-1": STORED },
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=other-profile"), headers });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/no result/);
  });

  it("says when the shown result is no longer stored", async () => {
    const res = await app({
      findGuide: () => stored,
      results: {},
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=fixture-profile"), headers });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/not stored/);
  });

  it("says when the stage's calculation with the profile failed", async () => {
    const first = stored.progression.stages[0];
    const failed = {
      ...stored,
      progression: {
        stages: [
          {
            ...first,
            calcs: {
              "fixture-profile": { status: "failed", error: { code: "x", message: "boom" } },
            },
          },
        ],
      },
    };
    const res = await app({
      findGuide: () => failed,
      exportPobCode: () => Promise.resolve({ code: "unused" }),
    }).inject({ method: "GET", url: url(STAGE.key, "?profile=fixture-profile"), headers });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/failed: boom/);
  });
});
