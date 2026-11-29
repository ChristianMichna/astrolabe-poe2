import { describe, expect, it } from "vitest";
import { CalcRef } from "@astrolabe/contracts/common";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { markdownResolvers, markdownFileName } from "../src/export/markdown-resolvers.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import type { CalcPort } from "../src/ports/calc.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

const TOKEN = "d".repeat(64);
const headers = { host: "127.0.0.1:1", authorization: `Bearer ${TOKEN}` };
const GUIDE_ID = guide.metadata.guideId;
const validation = { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true };
const stored = {
  ...guide,
  validation,
  metadata: { ...guide.metadata, dataReleaseId: RELEASE },
};
const URL = `/api/guides/${GUIDE_ID}/markdown`;
/** Fantasy stat value of the fake result; only checked to appear in the export. */
const FAKE_STAT = 4321.5;
const result = (calcId: string) => ({
  calcId,
  pobVersion: "v0.23.1",
  dataReleaseId: RELEASE,
  calcProfile: "default",
  inputHash: "a".repeat(64),
  computedAt: "2026-11-26T12:00:00Z",
  stats: { FixtureStatA: FAKE_STAT },
  warnings: [],
  unsupportedMods: [],
});

/** Calc port that knows a stored result for every calc id. */
const allResults = {
  getResult: (id: string) => Promise.resolve(result(id)),
} as unknown as CalcPort;

/** The fixture catalog, with a made-up display name for every entity a guide can refer to. */
function namingCatalog(): CatalogPort {
  const base = fixtureCatalog();
  return {
    dataReleaseId: base.dataReleaseId,
    release: base.release,
    get: (ref) => ({ kind: ref.kind, id: ref.id, name: `Name ${ref.id}`, entity: {} }),
    search: (q) => base.search(q),
    list: (k) => base.list(k),
    hasStat: (id) => base.hasStat(id),
  };
}

function app(
  findGuide: ((id: string) => unknown) | undefined,
  catalog: CatalogPort = namingCatalog(),
  calc: CalcPort = allResults,
) {
  const store = new RunStore(":memory:");
  return createApp({
    engine: new ForgeEngine({
      store,
      catalog,
      calc: new CalcFake({ dataReleaseId: RELEASE }),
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
    ...(findGuide === undefined ? {} : { findGuide }),
  });
}

describe("GET /api/guides/:guideId/markdown", () => {
  it("needs the access token", async () => {
    const res = await app(() => stored).inject({
      method: "GET",
      url: URL,
      headers: { host: headers.host },
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns the guide as a Markdown attachment with catalog names and stored numbers", async () => {
    const res = await app(() => stored).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/markdown; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="[\w-]+\.md"$/);
    expect(res.body).toMatch(/^# Name Fixture\/Gems\/Main guide\n/);
    expect(res.body).toContain("Fixture deals 4,321.5Name Fixture/Gems/Main");
    expect(res.body).toContain(`data release ${RELEASE}`);
  });

  it("fails visibly with a code when a stored result is missing, never printing a gap", async () => {
    const res = await app(
      () => stored,
      namingCatalog(),
      new CalcFake({ dataReleaseId: RELEASE }),
    ).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe("stored_data_invalid");
    expect(body.error.message).toMatch(/cannot be exported/);
    expect(body.error.message).toContain("calc:calc-1/FixtureStatA");
  });

  it("fails visibly when a stored result lacks the referenced stat", async () => {
    const noStat = {
      getResult: (id: string) => Promise.resolve({ ...result(id), stats: { Other: 1 } }),
    } as unknown as CalcPort;
    const res = await app(() => stored, namingCatalog(), noStat).inject({
      method: "GET",
      url: URL,
      headers,
    });
    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe("stored_data_invalid");
    expect(body.error.message).toContain("calc:calc-1/FixtureStatA");
  });

  it("fails visibly when the catalog does not know an entity", async () => {
    const res = await app(() => stored, fixtureCatalog()).inject({
      method: "GET",
      url: URL,
      headers,
    });
    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe("stored_data_invalid");
    expect(body.error.message).toContain("gem:Fixture/Gems/Main");
  });

  it("answers 404 for an unknown guide", async () => {
    const res = await app(() => undefined).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(404);
  });

  it("refuses a guide built with another release", async () => {
    const older = { ...stored, metadata: { ...stored.metadata, dataReleaseId: "poe2-0.0.1+r1" } };
    const res = await app(() => older).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { message: string } }>().error.message).toMatch(/revalidate/);
  });

  it("reports a stored value that is not a guide as a server data error", async () => {
    const res = await app(() => ({ nope: true })).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(500);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("stored_data_invalid");
  });

  it("answers 400 for an empty guide id", async () => {
    const res = await app(() => stored).inject({
      method: "GET",
      url: "/api/guides//markdown",
      headers,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("invalid_request");
  });

  it("is a bad request without a run store", async () => {
    const res = await app(undefined).inject({ method: "GET", url: URL, headers });
    expect(res.statusCode).toBe(400);
  });
});

describe("markdownResolvers", () => {
  const doc = PublishedGuide.parse(stored);

  it("reads names from the catalog and values from the stored results", async () => {
    const r = await markdownResolvers(doc, namingCatalog(), allResults);
    expect(r.entityName({ kind: "gem", id: "Fixture/Gems/Main" })).toBe("Name Fixture/Gems/Main");
    expect(r.statValue(CalcRef.parse({ calcId: "calc-1", stat: "FixtureStatA" }))).toBe(FAKE_STAT);
    expect(r.statValue(CalcRef.parse({ calcId: "calc-1", stat: "Nope" }))).toBeUndefined();
    // Only the results the guide refers to are loaded.
    expect(
      r.statValue(CalcRef.parse({ calcId: "calc-other", stat: "FixtureStatA" })),
    ).toBeUndefined();
  });

  it("leaves a damaged or mismatched stored result undefined", async () => {
    const damaged = {
      getResult: () => Promise.resolve({ calcId: "calc-1", stats: {} }),
    } as unknown as CalcPort;
    const wrongKey = {
      getResult: () => Promise.resolve(result("other")),
    } as unknown as CalcPort;
    const ref = CalcRef.parse({ calcId: "calc-1", stat: "FixtureStatA" });
    expect((await markdownResolvers(doc, namingCatalog(), damaged)).statValue(ref)).toBeUndefined();
    expect(
      (await markdownResolvers(doc, namingCatalog(), wrongKey)).statValue(ref),
    ).toBeUndefined();
  });
});

describe("markdownFileName", () => {
  it("keeps only safe characters and falls back to a fixed name", () => {
    expect(markdownFileName("Fixture Asc Main Skill")).toBe("Fixture-Asc-Main-Skill.md");
    expect(markdownFileName('a/b\\c"d\r\ne;..')).toBe("a-b-c-d-e.md");
    expect(markdownFileName("äöü")).toBe("guide.md");
    expect(markdownFileName("")).toBe("guide.md");
  });
});
