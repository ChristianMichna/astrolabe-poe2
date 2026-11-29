import { describe, expect, it } from "vitest";
import type { BuildState } from "@astrolabe/contracts/build";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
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
const url = (stageKey: string) => `/api/guides/${GUIDE_ID}/stages/${stageKey}/pob-code`;

function app(options: {
  findGuide?: (id: string) => unknown;
  exportPobCode?: (state: BuildState) => Promise<string>;
  catalogOnlyReason?: string;
}) {
  const store = new RunStore(":memory:");
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: RELEASE });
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
        return Promise.resolve("fixture-pob-code");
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
      exportPobCode: () => Promise.resolve("unused"),
    }).inject({ method: "GET", url: url("no-such-stage"), headers });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/no stage/);
  });

  it("answers 404 for an unknown guide", async () => {
    const res = await app({
      findGuide: () => undefined,
      exportPobCode: () => Promise.resolve("unused"),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(404);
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
      exportPobCode: () => Promise.resolve("unused"),
    }).inject({ method: "GET", url: url(STAGE.key), headers });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/revalidate it first/);
  });
});
