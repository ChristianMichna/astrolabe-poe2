import { describe, expect, it } from "vitest";
import type { Pipeline } from "@astrolabe/agents";
import type { CalcResult } from "@astrolabe/contracts/calc";
import { GuideEditView, PublishedGuide } from "@astrolabe/contracts/guide";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import type { CalcPort } from "../src/ports/calc.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { CONFIG, REQUEST, RELEASE, fixtureCatalog } from "./fixtures.js";

const TOKEN = "d".repeat(64);
const headers = { host: "127.0.0.1:1", authorization: `Bearer ${TOKEN}` };
const GUIDE_ID = guide.metadata.guideId;
const published = PublishedGuide.parse({
  ...guide,
  validation: { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true },
  metadata: { ...guide.metadata, dataReleaseId: RELEASE },
});

const pipeline: Pipeline = {
  id: "edit-test",
  plan: (ctx) =>
    ctx.result("S11.guide") === undefined
      ? {
          kind: "server",
          key: "S11.guide",
          type: "S11",
          run: async () => JSON.parse(JSON.stringify(published)),
        }
      : { kind: "done" },
};

const stats = (calcId: string, life: number): CalcResult =>
  ({
    calcId,
    pobVersion: "v0.0.1-test",
    dataReleaseId: RELEASE,
    calcProfile: "fixture-profile",
    inputHash: "a".repeat(64),
    computedAt: "2026-12-04T12:00:00Z",
    stats: { Life: life },
    warnings: [],
    unsupportedMods: [],
  }) as unknown as CalcResult;

async function setup(engineKind: "pob" | "fake" = "pob") {
  const store = new RunStore(":memory:");
  const engine = new ForgeEngine({
    store,
    catalog: fixtureCatalog(),
    calc: new CalcFake({ dataReleaseId: RELEASE }),
    config: CONFIG,
    pipelines: [pipeline],
    calcProfiles: CONFIG.pipelines.poc.calcProfiles,
  });
  const { runId } = await engine.createRun(REQUEST, "edit-test");
  await engine.next(runId);
  const results = new Map([["calc-1", stats("calc-1", 100)]]);
  const calc: CalcPort = {
    engine: engineKind,
    calculate: () => {
      results.set("calc-2", stats("calc-2", 120));
      return Promise.resolve({ "fixture-profile": { status: "ok", calcId: "calc-2" } } as never);
    },
    getResult: (id) => Promise.resolve(results.get(id)),
  };
  const catalog = {
    dataReleaseId: RELEASE,
    get: (ref: { id: string }) => ({ kind: "gem", id: ref.id, name: ref.id, entity: {} }),
  } as unknown as CatalogPort;
  const app = createApp({
    engine,
    catalog,
    calc,
    calcProfiles: ["fixture-profile"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    findGuide: (id) => store.findGuide(id),
    findRunByGuide: (id) => store.findRunByGuideId(id),
    listSnapshots: (id) => store.listSnapshots(id),
  });
  return { app, store };
}

const edit = (revision: number) => ({
  method: "POST" as const,
  url: `/api/guides/${GUIDE_ID}/edits`,
  headers,
  payload: {
    expectedRevision: revision,
    edits: [{ kind: "gem", stageKey: "stage-1", skillKey: "main", gemId: "Gem/New" }],
  },
});

describe("POST /api/guides/:guideId/edits", () => {
  it("saves the edited guide as the next revision and answers what PoB measured", async () => {
    const { app, store } = await setup();
    const res = await app.inject(edit(0));
    expect(res.statusCode).toBe(200);
    const view = GuideEditView.parse(res.json());
    expect(view.revision).toBe(1);
    expect(view.measured[0]).toMatchObject({ before: { Life: 100 }, after: { Life: 120 } });
    const stored = PublishedGuide.parse(store.findGuide(GUIDE_ID));
    expect(stored.metadata).toMatchObject({ revision: 1, handEdits: view.applied });
    expect(stored.progression.stages[0]?.state.skills[0]?.gem.gemId).toBe("Gem/New");
    const versions = await app.inject({
      method: "GET",
      url: `/api/guides/${GUIDE_ID}/versions`,
      headers,
    });
    expect(versions.json().versions.map((v: { revision: number }) => v.revision)).toEqual([1, 0]);
    // the same request again is stale: the guide moved on to revision 1
    const stale = await app.inject(edit(0));
    expect(stale.statusCode).toBe(400);
    expect(stale.json().error.message).toMatch(/changed while you edited/);
  });

  it("needs PoB and a guide this app made", async () => {
    const fake = await setup("fake");
    const noPob = await fake.app.inject(edit(0));
    expect(noPob.statusCode).toBe(409);
    expect(noPob.json().error.code).toBe("calc_unavailable");
    const { app } = await setup();
    const none = await app.inject({
      ...edit(0),
      url: "/api/guides/00000000-0000-4000-8000-000000000000/edits",
    });
    expect(none.statusCode).toBe(400);
  });
});
