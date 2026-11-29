import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { PassiveNodeId } from "@astrolabe/contracts/common";
import type { UnsupportedMod } from "@astrolabe/contracts/calc";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createMemoryLogger } from "../src/logger.js";
import { createForgeMcpServer } from "../src/mcp/forge-mcp.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

/** calc_evaluate hands Claude the lines the engine does not calculate, each with its source. */

const STATE = {
  classId: "FixClassA",
  level: 1,
  tree: { allocated: [] },
  skills: [{ key: "m", role: "main", gem: { gemId: "FixGemMain", level: 1 }, supports: [] }],
  items: [],
};

async function evaluate(unsupportedMods: readonly UnsupportedMod[] | undefined) {
  const catalog = fixtureCatalog();
  const calc = new CalcFake({
    dataReleaseId: RELEASE,
    ...(unsupportedMods === undefined ? {} : { unsupportedMods }),
  });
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
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const result = await client.callTool({ name: "calc_evaluate", arguments: { state: STATE } });
  const content = (result as { content: { text: string }[] }).content;
  return JSON.parse(content[0]?.text ?? "null") as {
    results: Record<string, unknown>[];
  };
}

describe("calc_evaluate and not calculated lines", () => {
  it("names the item slot or passive carrying each line", async () => {
    const sources: UnsupportedMod[] = [
      { line: "Test line A", sources: [{ kind: "item", slot: "Jewel 1" }] },
      {
        line: "Test line B",
        sources: [
          { kind: "passive", nodeId: PassiveNodeId.parse("123") },
          { kind: "item", slot: "Helmet" },
        ],
      },
    ];
    const { results } = await evaluate(sources);
    expect(results[0]).toMatchObject({
      status: "ok",
      unsupportedMods: ["Test line A", "Test line B"],
      unsupportedModSources: sources,
    });
  });

  it("leaves the sources out, not empty, when the engine recorded none", async () => {
    const { results } = await evaluate(undefined);
    expect(results[0]).toMatchObject({ status: "ok", unsupportedMods: [] });
    expect(results[0]).not.toHaveProperty("unsupportedModSources");
  });
});
