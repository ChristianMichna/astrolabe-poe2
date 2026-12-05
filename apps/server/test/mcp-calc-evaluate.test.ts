import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { PassiveNodeId } from "@astrolabe/contracts/common";
import type { CalcResult, UnsupportedMod } from "@astrolabe/contracts/calc";
import { CatalogShard } from "@astrolabe/contracts/catalog";
import { CalcFake } from "../src/calc/calc-fake.js";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createMemoryLogger } from "../src/logger.js";
import { checkedEvaluateOutput, createForgeMcpServer } from "../src/mcp/forge-mcp.js";
import { RunStore } from "../src/store/run-store.js";
import type { CalcPort } from "../src/ports/calc.js";
import { CONFIG, RELEASE, SHARDS, fixtureCatalog } from "./fixtures.js";

/** calc_evaluate hands Claude the lines the engine does not calculate, each with its source. */

const STATE = {
  classId: "FixClassA",
  level: 1,
  tree: { allocated: [] },
  skills: [{ key: "m", role: "main", gem: { gemId: "FixGemMain", level: 1 }, supports: [] }],
  items: [],
};

/** Invented passive nodes; "90001" stands for a jewel socket as PoB names its slot "Jewel <id>". */
const node = (id: string, name: string) => ({
  id,
  name,
  kind: "fixture_kind",
  stats: [],
  position: { groupId: "g", orbit: 0, orbitIndex: 0 },
  connections: [],
});
const passiveCatalog = new MemoryCatalog(RELEASE, [
  ...SHARDS,
  CatalogShard.parse({
    schemaVersion: 1,
    dataReleaseId: RELEASE,
    kind: "passiveNode",
    entities: [node("123", "Fixture Notable"), node("90001", "Fixture Socket")],
  }),
]);

async function evaluate(
  unsupportedMods: readonly UnsupportedMod[] | undefined,
  options: {
    catalog?: MemoryCatalog;
    tamper?: (r: CalcResult) => CalcResult;
    mainSkill?: string;
    seen?: (string | undefined)[];
  } = {},
) {
  const catalog = options.catalog ?? fixtureCatalog();
  const fake = new CalcFake({
    dataReleaseId: RELEASE,
    ...(unsupportedMods === undefined ? {} : { unsupportedMods }),
  });
  const { tamper, seen } = options;
  const calc: CalcPort =
    tamper === undefined && seen === undefined
      ? fake
      : {
          engine: fake.engine,
          calculate: (input) => {
            seen?.push(input.mainSkill);
            return fake.calculate(input);
          },
          getResult: async (id) => {
            const result = await fake.getResult(id);
            return result === undefined || tamper === undefined ? result : tamper(result);
          },
        };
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
  const result = await client.callTool({
    name: "calc_evaluate",
    arguments: {
      state: STATE,
      ...(options.mainSkill === undefined ? {} : { mainSkill: options.mainSkill }),
    },
  });
  const content = (result as { content: { text: string }[] }).content;
  return {
    isError: (result as { isError?: boolean }).isError === true,
    ...(JSON.parse(content[0]?.text ?? "null") as { results: Record<string, unknown>[] }),
  };
}

describe("calc_evaluate main skill", () => {
  it("measures the named setup as the main skill and the build's own without one", async () => {
    const seen: (string | undefined)[] = [];
    await evaluate(undefined, { mainSkill: "m", seen });
    await evaluate(undefined, { seen });
    expect(seen).toEqual(["m", undefined]);
  });

  it("gives calc-fake another measurement for another main skill", async () => {
    const fake = new CalcFake({ dataReleaseId: RELEASE });
    const state = STATE as never;
    const own = await fake.calculate({ state, profiles: ["default"] });
    const named = await fake.calculate({ state, profiles: ["default"], mainSkill: "m" });
    expect(own["default"]).toMatchObject({ status: "ok" });
    expect(named["default"]).not.toEqual(own["default"]);
  });

  it("rejects a main skill the state does not hold before calculating", async () => {
    const seen: (string | undefined)[] = [];
    const out = (await evaluate(undefined, { mainSkill: "nope", seen })) as unknown as {
      status: string;
      findings: { code: string }[];
    };
    expect(out.status).toBe("rejected");
    expect(out.findings.map((f) => f.code)).toEqual(["unknown_main_skill"]);
    expect(seen).toEqual([]);
  });

  it("fails visibly in calc-fake for a main skill the state does not hold", async () => {
    const fake = new CalcFake({ dataReleaseId: RELEASE });
    const outcome = await fake.calculate({
      state: STATE as never,
      profiles: ["default"],
      mainSkill: "nope",
    });
    expect(outcome["default"]).toMatchObject({
      status: "failed",
      error: { code: "invalid_params" },
    });
  });
});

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

  it("names each line's sources in the wording of the G2 finding, with catalog names", async () => {
    const sources: UnsupportedMod[] = [
      { line: "Test line A", sources: [{ kind: "item", slot: "Helmet" }] },
      {
        line: "Test line B",
        sources: [
          { kind: "item", slot: "Gloves" },
          { kind: "item", slot: "Helmet" },
          { kind: "passive", nodeId: PassiveNodeId.parse("123") },
        ],
      },
    ];
    const { results } = await evaluate(sources, { catalog: passiveCatalog });
    expect(results[0]?.unsupportedModsFrom).toEqual([
      { line: "Test line A", from: "the item in Helmet" },
      {
        line: "Test line B",
        from: "the item in Gloves, the item in Helmet and the passive Fixture Notable",
      },
    ]);
  });

  it("names a jewel in the passive tree by the catalog name of its socket", async () => {
    const sources: UnsupportedMod[] = [
      { line: "Test line J", sources: [{ kind: "item", slot: "Jewel 90001" }] },
    ];
    const { results } = await evaluate(sources, { catalog: passiveCatalog });
    expect(results[0]?.unsupportedModsFrom).toEqual([
      { line: "Test line J", from: "the jewel in socket Fixture Socket" },
    ]);
  });

  it("marks a passive or socket missing from the catalog instead of inventing a name", async () => {
    const sources: UnsupportedMod[] = [
      {
        line: "Test line M",
        sources: [
          { kind: "item", slot: "Jewel 90002" },
          { kind: "passive", nodeId: PassiveNodeId.parse("124") },
        ],
      },
    ];
    const { results } = await evaluate(sources, { catalog: passiveCatalog });
    expect(results[0]?.unsupportedModsFrom).toEqual([
      {
        line: "Test line M",
        from: "the item in Jewel 90002 and the passive 124 (not in the catalog)",
      },
    ]);
  });

  it("leaves the readable sources out when the engine recorded none", async () => {
    const { results } = await evaluate(undefined);
    expect(results[0]).not.toHaveProperty("unsupportedModsFrom");
  });

  it("fails visibly when the sources break the calc result contract", async () => {
    const sources: UnsupportedMod[] = [
      { line: "Test line A", sources: [{ kind: "item", slot: "Helmet" }] },
    ];
    const out = await evaluate(sources, {
      tamper: (r) => ({ ...r, unsupportedMods: ["Test line A", "Test line Z"] }),
    });
    expect(out.isError).toBe(true);
    expect(JSON.stringify(out)).not.toContain("unsupportedModsFrom");
  });
});

describe("checkedEvaluateOutput", () => {
  it("fails visibly with the schema error as cause when the answer breaks the contract", () => {
    const run = (): unknown => checkedEvaluateOutput({ status: "rejected", findings: [] });
    expect(run).toThrow(/does not match the CalcEvaluateOutput contract/);
    try {
      run();
    } catch (error) {
      expect((error as Error).cause).toBeInstanceOf(Error);
    }
  });

  it("rejects an ok entry from an engine the contract does not allow", () => {
    expect(() =>
      checkedEvaluateOutput({
        status: "calculated",
        results: [{ profile: "mapping", status: "ok", engine: "none", stats: {} }],
      }),
    ).toThrow(/CalcEvaluateOutput/);
  });
});
