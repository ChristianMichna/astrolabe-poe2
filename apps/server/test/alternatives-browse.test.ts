import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAlternativesConfig } from "@astrolabe/alternatives";
import { CatalogShard } from "@astrolabe/contracts/catalog";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { AlternativesBrowseEntry } from "@astrolabe/contracts/guide";
import { AlternativesService } from "../src/alternatives/alternatives-service.js";
import { CalcFake } from "../src/calc/calc-fake.js";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG } from "./fixtures.js";

// Fantasy release: invented ids and texts, only the plumbing of the alternatives page is tested.
const RELEASE = DataReleaseId.parse("poe2-9.8.7+r3");
const line = (statId: string, text: string, variantIds?: string[]) => ({
  stats: [{ statId, min: 1, max: 2 }],
  unresolved: [],
  text,
  ...(variantIds === undefined ? {} : { variantIds }),
});
const base = (id: string, level: number, implicitModIds: string[] = []) => ({
  id,
  name: id,
  itemClass: "fix_ring",
  tags: ["fix_ring"],
  requirements: { level, attributes: {} },
  implicitModIds,
  properties: {},
});
const shards = [
  {
    kind: "mod",
    entities: [
      {
        id: "FixImplicit",
        groups: [],
        generationType: "implicit",
        domains: ["item"],
        requiredLevel: 0,
        stats: [{ statId: "fix_x", min: 1, max: 1 }],
        spawnWeights: [],
        text: "Fix implicit line",
      },
    ],
  },
  {
    kind: "baseItem",
    entities: [
      base("FixBaseA", 1),
      base("FixBaseB", 30, ["FixImplicit"]),
      base("FixBaseC", 5, ["FixImplicit"]),
    ],
  },
  {
    kind: "uniqueItem",
    entities: [
      {
        id: "FixUA",
        name: "Fixture UA",
        baseItemId: "FixBaseA",
        mods: [line("fix_x", "Fix line X of UA"), line("fix_y", "Fix line Y of UA")],
      },
      {
        id: "FixUB",
        name: "Fixture UB",
        baseItemId: "FixBaseB",
        variants: [
          { id: "1", name: "Old" },
          { id: "2", name: "Current" },
        ],
        mods: [
          line("fix_x", "Fix line X of UB", ["2"]),
          line("fix_y", "Fix old line Y of UB", ["1"]),
          line("fix_z", "Fix line Z of UB"),
        ],
      },
      { id: "FixUC", name: "Fixture UC", baseItemId: "FixBaseC", mods: [line("fix_w", "Fix W")] },
    ],
  },
].map((s) => CatalogShard.parse({ schemaVersion: 1, dataReleaseId: RELEASE, ...s }));

const configPath = fileURLToPath(
  new URL("../../../config/alternatives/similarity.json", import.meta.url),
);
const config = parseAlternativesConfig(JSON.parse(readFileSync(configPath, "utf8")));
const catalog = new MemoryCatalog(RELEASE, shards);
const TOKEN = "a".repeat(64);
const PORT = 4917;
const headers = { authorization: `Bearer ${TOKEN}`, host: `127.0.0.1:${String(PORT)}` };

function app(withService: boolean) {
  const calc = new CalcFake({ dataReleaseId: RELEASE });
  return createApp({
    engine: new ForgeEngine({
      store: new RunStore(":memory:"),
      catalog,
      calc,
      config: CONFIG,
      pipelines: [],
      calcProfiles: ["default"],
    }),
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: PORT,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    ...(withService ? { alternatives: new AlternativesService({ catalog, config }) } : {}),
  });
}

describe("GET /api/alternatives/:kind/:id", () => {
  it("answers with cards and the shared lines of the candidate's current variant", async () => {
    const res = await app(true).inject({
      method: "GET",
      url: "/api/alternatives/uniqueItem/FixUA",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const entry = AlternativesBrowseEntry.parse(res.json());
    expect(entry.subject).toMatchObject({ name: "Fixture UA", card: { kind: "item" } });
    expect(entry.mechanics).toBe("unavailable");
    expect(entry.matches.map((m) => m.ref.id)).toEqual(["FixUB"]);
    const [ub] = entry.matches;
    // Only the line of the current variant that carries a stat of UA; the old Y line is left out.
    expect(ub?.sharedLines).toEqual(["Fix line X of UB"]);
    expect(ub).toMatchObject({ sameBase: false, levelGap: 29, card: { kind: "item" } });
  });

  it("names a base's implicit lines as shared lines", async () => {
    const res = await app(true).inject({
      method: "GET",
      url: "/api/alternatives/baseItem/FixBaseB?limit=5",
      headers,
    });
    expect(res.statusCode).toBe(200);
    const entry = AlternativesBrowseEntry.parse(res.json());
    expect(entry.matches.find((m) => m.ref.id === "FixBaseC")?.sharedLines).toEqual([
      "Fix implicit line",
    ]);
  });

  it("answers an unknown entity with 404, a bad kind with 400 and a missing service with 409", async () => {
    const withService = app(true);
    const unknown = await withService.inject({
      method: "GET",
      url: "/api/alternatives/uniqueItem/FixNope",
      headers,
    });
    expect(unknown.statusCode).toBe(404);
    const badKind = await withService.inject({
      method: "GET",
      url: "/api/alternatives/passiveNode/FixUA",
      headers,
    });
    expect(badKind.statusCode).toBe(400);
    const badLimit = await withService.inject({
      method: "GET",
      url: "/api/alternatives/uniqueItem/FixUA?limit=0",
      headers,
    });
    expect(badLimit.statusCode).toBe(400);
    const without = await app(false).inject({
      method: "GET",
      url: "/api/alternatives/uniqueItem/FixUA",
      headers,
    });
    expect(without.statusCode).toBe(409);
    expect(without.json()).toMatchObject({ error: { code: "alternatives_unavailable" } });
  });
});
