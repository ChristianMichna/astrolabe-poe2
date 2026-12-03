import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAlternativesConfig } from "@astrolabe/alternatives";
import { CatalogShard } from "@astrolabe/contracts/catalog";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";
import { CalcFake } from "../src/calc/calc-fake.js";
import { AlternativesService } from "../src/alternatives/alternatives-service.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { ForgeError } from "../src/engine/errors.js";
import { createMemoryLogger } from "../src/logger.js";
import { createForgeMcpServer } from "../src/mcp/forge-mcp.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG } from "./fixtures.js";

// Fantasy release: invented ids, only the plumbing and the rules of the app are tested.
const RELEASE = DataReleaseId.parse("poe2-9.8.7+r3");
const stat = (statId: string) => ({ stats: [{ statId, min: 1, max: 2 }], unresolved: [] });
const base = (id: string, level: number) => ({
  id,
  name: id,
  itemClass: "fix_ring",
  tags: ["fix_ring"],
  requirements: { level, attributes: {} },
  implicitModIds: [],
  properties: {},
});
const gem = (id: string, tags: string[], stats: string[]) => ({
  id,
  name: id,
  kind: "fix_spell",
  tags,
  levels: [
    {
      level: 1,
      requirements: { level: 1, attributes: {} },
      stats: Object.fromEntries(stats.map((s) => [s, 1])),
    },
  ],
});
const shards = [
  { kind: "baseItem", entities: [base("FixBaseA", 1), base("FixBaseB", 30)] },
  {
    kind: "uniqueItem",
    entities: [
      {
        id: "FixUA",
        name: "Fixture UA",
        baseItemId: "FixBaseA",
        mods: [stat("fix_x"), stat("fix_y")],
      },
      {
        id: "FixUB",
        name: "Fixture UB",
        baseItemId: "FixBaseB",
        mods: [stat("fix_x"), stat("fix_y")],
      },
      { id: "FixUC", name: "Fixture UC", baseItemId: "FixBaseB", mods: [stat("fix_z")] },
    ],
  },
  {
    kind: "gem",
    entities: [
      gem("FixGemA", ["fix_fire", "fix_area"], ["fix_cost"]),
      gem("FixGemB", ["fix_fire", "fix_chain"], ["fix_cost"]),
      gem("FixGemC", ["fix_cold"], ["fix_other"]),
    ],
  },
].map((s) => CatalogShard.parse({ schemaVersion: 1, dataReleaseId: RELEASE, ...s }));

const configPath = fileURLToPath(
  new URL("../../../config/alternatives/similarity.json", import.meta.url),
);
const config = parseAlternativesConfig(JSON.parse(readFileSync(configPath, "utf8")));
const catalog = new MemoryCatalog(RELEASE, shards);
const service = new AlternativesService({ catalog, config });

describe("config/alternatives/similarity.json", () => {
  it("is valid and weighs every entity kind", () => {
    expect(Object.keys(config.groupWeights).sort()).toEqual(["baseItem", "gem", "uniqueItem"]);
  });
});

describe("AlternativesService", () => {
  it("answers with the alternatives and says the mechanics index was not used", () => {
    const out = service.lookup({ refs: [{ kind: "uniqueItem", id: "FixUA" }] });
    expect(out.dataReleaseId).toBe(RELEASE);
    expect(out.mechanics).toBe("unavailable");
    expect(out.results[0]?.alternatives.map((a) => a.ref.id)).toEqual(["FixUB"]);
  });

  it("answers an unknown entity with invalid_request, never an empty list", () => {
    const error = (() => {
      try {
        service.lookup({ refs: [{ kind: "gem", id: "FixNope" }] });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ForgeError);
    expect((error as ForgeError).code).toBe("invalid_request");
  });

  it("refuses an input that does not fit the contract", () => {
    expect(() => service.lookup({ refs: [] })).toThrow(ForgeError);
  });
});

describe("alternatives_lookup MCP tool", () => {
  async function connect(withService: boolean) {
    const calc = new CalcFake({ dataReleaseId: RELEASE });
    const server = createForgeMcpServer({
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
      ...(withService ? { alternatives: service } : {}),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it("exists only when the service is configured", async () => {
    const without = await connect(false);
    expect((await without.listTools()).tools.map((t) => t.name)).not.toContain(
      "alternatives_lookup",
    );
    const withTool = await connect(true);
    expect((await withTool.listTools()).tools.map((t) => t.name)).toContain("alternatives_lookup");
  });

  it("returns structured alternatives for a gem", async () => {
    const client = await connect(true);
    const result = await client.callTool({
      name: "alternatives_lookup",
      arguments: { refs: [{ kind: "gem", id: "FixGemA" }] },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      mechanics: "unavailable",
      results: [{ subject: { id: "FixGemA" }, alternatives: [{ ref: { id: "FixGemB" } }] }],
    });
  });

  it("reports an unknown entity as an error", async () => {
    const client = await connect(true);
    const result = await client.callTool({
      name: "alternatives_lookup",
      arguments: { refs: [{ kind: "uniqueItem", id: "Nope" }] },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("invalid_request");
  });
});
