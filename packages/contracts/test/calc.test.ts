import { describe, expect, it } from "vitest";
import {
  CALC_PROTOCOL_VERSION,
  CalcMethodName,
  CalcMethods,
  CalcRequest,
  CalcResponse,
  ConfigOverrides,
  PatchOp,
  parseCalcParams,
  parseCalcResult,
} from "../src/index.js";
import { without } from "./helpers.js";

const calcResult = {
  calcId: "calc-1",
  pobVersion: "v9.9.9",
  dataReleaseId: "poe2-9.8.7+r3",
  calcProfile: "fixture-profile",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats: { FixtureStatA: 1, FixtureStatB: 2.5 },
  warnings: [],
  unsupportedMods: ["Fixture unsupported line"],
};

describe("CalcMethods", () => {
  it("covers the RPC methods of the plan", () => {
    expect(Object.keys(CalcMethods).sort()).toEqual(
      [
        "build.applyPatch",
        "build.describeTree",
        "build.export",
        "build.load",
        "build.release",
        "calc.evalBatch",
        "calc.itemPower",
        "calc.nodePower",
        "calc.stats",
        "calc.treePower",
        "calc.validate",
        "meta.version",
      ].sort(),
    );
    expect(CalcMethodName.options).toHaveLength(Object.keys(CalcMethods).length);
  });

  it("meta.version reports the protocol version", () => {
    const v = parseCalcResult("meta.version", {
      protocolVersion: CALC_PROTOCOL_VERSION,
      pobVersion: "v9.9.9",
      gameVersion: "9.8.7",
      dataReleaseId: "poe2-9.8.7+r3",
      dataHash: "b".repeat(64),
    });
    expect(v.protocolVersion).toBe(CALC_PROTOCOL_VERSION);
  });
});

describe("params validation", () => {
  it("accepts a valid applyPatch", () => {
    const p = parseCalcParams("build.applyPatch", {
      handle: "h1",
      ops: [
        { op: "allocateNodes", nodeIds: ["fixture_node_1"], weaponSet: 1 },
        { op: "setItem", slot: "FixtureSlot", itemText: "Fixture item text" },
        { op: "setConfig", key: "fixtureKey", value: true },
      ],
    });
    expect(p.ops).toHaveLength(3);
  });

  it("throws with cause on invalid params", () => {
    let caught: unknown;
    try {
      parseCalcParams("calc.stats", { handle: "h1", profile: "Not A Profile" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toBeDefined();
  });

  it("rejects unknown patch ops and empty batches", () => {
    expect(PatchOp.safeParse({ op: "deleteEverything" }).success).toBe(false);
    expect(
      CalcMethods["calc.evalBatch"].params.safeParse({
        handle: "h1",
        profile: "fixture-profile",
        metrics: ["FixtureStatA"],
        candidates: [],
      }).success,
    ).toBe(false);
  });

  it("accepts a setAttribute op and rejects an unknown attribute", () => {
    expect(
      PatchOp.safeParse({ op: "setAttribute", nodeId: "fixture_node_1", attribute: "int" }).success,
    ).toBe(true);
    expect(
      PatchOp.safeParse({ op: "setAttribute", nodeId: "fixture_node_1", attribute: "luck" })
        .success,
    ).toBe(false);
  });

  it("setSkill takes an optional 1-based stat set (0.72.0)", () => {
    const op = {
      op: "setSkill",
      groupKey: "main",
      gemId: "Fixture/Gems/Main",
      level: 20,
      quality: 0,
      supports: [],
    };
    expect(PatchOp.safeParse(op).success).toBe(true);
    expect(PatchOp.safeParse({ ...op, statSet: 2 }).success).toBe(true);
    expect(PatchOp.safeParse({ ...op, statSet: 0 }).success).toBe(false);
    expect(PatchOp.safeParse({ ...op, statSet: 1.5 }).success).toBe(false);
  });

  it("rejects oversized build payloads", () => {
    const r = CalcMethods["build.load"].params.safeParse({
      format: "code",
      payload: "x".repeat(2_000_001),
    });
    expect(r.success).toBe(false);
  });
});

describe("result validation", () => {
  it("accepts a calc result and keeps unsupported mods", () => {
    expect(parseCalcResult("calc.stats", calcResult).unsupportedMods).toHaveLength(1);
  });

  it("keeps the sources of unsupported lines and stays valid without them", () => {
    const sourced = parseCalcResult("calc.stats", {
      ...calcResult,
      unsupportedModSources: [
        {
          line: "Fixture unsupported line",
          sources: [
            { kind: "item", slot: "Fixture Slot" },
            { kind: "passive", nodeId: "101" },
          ],
        },
      ],
    });
    expect(sourced.unsupportedModSources?.[0]?.sources).toHaveLength(2);
    expect(parseCalcResult("calc.stats", calcResult).unsupportedModSources).toBeUndefined();
  });

  it("rejects an unsupported line without a source", () => {
    expect(() =>
      parseCalcResult("calc.stats", {
        ...calcResult,
        unsupportedModSources: [{ line: "Fixture unsupported line", sources: [] }],
      }),
    ).toThrow();
    expect(() =>
      parseCalcResult("calc.stats", {
        ...calcResult,
        unsupportedModSources: [
          { line: "Fixture unsupported line", sources: [{ kind: "rune", slot: "x" }] },
        ],
      }),
    ).toThrow();
  });

  it("rejects sources that do not match the unsupported lines", () => {
    const source = { kind: "item", slot: "Fixture Slot" };
    for (const unsupportedModSources of [
      [],
      [{ line: "Other line", sources: [source] }],
      [
        { line: "Fixture unsupported line", sources: [source] },
        { line: "Fixture unsupported line", sources: [source] },
      ],
    ]) {
      expect(() =>
        parseCalcResult("calc.stats", { ...calcResult, unsupportedModSources }),
      ).toThrow();
    }
  });

  it("calc.validate lists unsupported lines with their sources", () => {
    const v = parseCalcResult("calc.validate", {
      ok: false,
      findings: [{ code: "pob_warning", message: "Fixture notice" }],
      unsupportedMods: [
        { line: "Fixture unsupported line", sources: [{ kind: "passive", nodeId: "7" }] },
      ],
    });
    expect(v.unsupportedMods[0]?.sources[0]).toEqual({ kind: "passive", nodeId: "7" });
    expect(() =>
      parseCalcResult("calc.validate", { ok: true, findings: [], unsupportedMods: ["bare line"] }),
    ).toThrow();
  });

  it("rejects a result without provenance", () => {
    expect(() => parseCalcResult("calc.stats", without(calcResult, "pobVersion"))).toThrow(
      /Invalid result for calc.stats/,
    );
  });

  it("rejects non-numeric stats instead of coercing", () => {
    expect(() =>
      parseCalcResult("calc.stats", { ...calcResult, stats: { FixtureStatA: "1" } }),
    ).toThrow();
  });

  it("evalBatch reports per-candidate failures explicitly", () => {
    const r = parseCalcResult("calc.evalBatch", {
      base: calcResult,
      results: [
        { key: "a", ok: true, calcId: "calc-2", deltas: { FixtureStatA: 0.5 } },
        { key: "b", ok: false, error: { kind: "calc_failed", detail: "patch failed" } },
      ],
    });
    expect(r.results.map((x) => x.ok)).toEqual([true, false]);
  });

  it("itemPower reports per-candidate failures and the calculated item", () => {
    const r = parseCalcResult("calc.itemPower", {
      base: calcResult,
      results: [
        {
          key: "mod-a",
          ok: true,
          calcId: "calc-2",
          deltas: { FixtureStatA: 0.5 },
          itemText: "Fixture item text",
          unsupportedLines: [],
        },
        { key: "mod-b", ok: false, error: { kind: "invalid_params", detail: "empty slot" } },
      ],
    });
    expect(r.results.map((x) => x.ok)).toEqual([true, false]);
    // a success without the item PoB calculated, or a failure without its kind, is rejected
    expect(() =>
      parseCalcResult("calc.itemPower", {
        base: calcResult,
        results: [{ key: "a", ok: true, calcId: "calc-2", deltas: {}, unsupportedLines: [] }],
      }),
    ).toThrow();
    expect(() =>
      parseCalcResult("calc.itemPower", {
        base: calcResult,
        results: [{ key: "a", ok: false, error: {} }],
      }),
    ).toThrow();
  });
});

describe("calc.itemPower params", () => {
  const params = {
    handle: "h1",
    profile: "fixture-profile",
    metrics: ["FixtureStatA"],
    slot: "FixtureSlot",
  };

  it("accepts mod and item candidates", () => {
    const p = parseCalcParams("calc.itemPower", {
      ...params,
      candidates: [
        { key: "m", kind: "mod", modLine: "Fixture mod line" },
        { key: "i", kind: "item", itemText: "Fixture item text\nFixture mod line" },
      ],
    });
    expect(p.candidates.map((c) => c.kind)).toEqual(["mod", "item"]);
  });

  it("rejects multi-line or blank mod lines, unknown kinds and an empty list", () => {
    for (const candidates of [
      [{ key: "m", kind: "mod", modLine: "Fixture line\nSecond line" }],
      [{ key: "m", kind: "mod", modLine: "   " }],
      [{ key: "m", kind: "mod", modLine: "x".repeat(1_001) }],
      [{ key: "m", kind: "stat", modLine: "Fixture mod line" }],
      [{ key: "", kind: "item", itemText: "Fixture item text" }],
      [],
    ]) {
      expect(() => parseCalcParams("calc.itemPower", { ...params, candidates })).toThrow();
    }
  });
});

describe("JSON-RPC envelope", () => {
  it("accepts a request and both response shapes", () => {
    expect(
      CalcRequest.safeParse({ jsonrpc: "2.0", id: 1, method: "calc.stats", params: {} }).success,
    ).toBe(true);
    expect(CalcResponse.safeParse({ jsonrpc: "2.0", id: 1, result: {} }).success).toBe(true);
    expect(
      CalcResponse.safeParse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "worker crashed", data: { kind: "worker_crashed" } },
      }).success,
    ).toBe(true);
  });

  it("rejects unknown methods and error kinds", () => {
    expect(
      CalcRequest.safeParse({ jsonrpc: "2.0", id: 1, method: "os.exec", params: {} }).success,
    ).toBe(false);
    expect(
      CalcResponse.safeParse({
        jsonrpc: "2.0",
        id: 1,
        error: { code: 1, message: "x", data: { kind: "made_up" } },
      }).success,
    ).toBe(false);
  });
});

describe("ConfigOverrides", () => {
  it("accepts option names with boolean, number and string values", () => {
    expect(ConfigOverrides.parse({ enemyIsBoss: "Uber", enemyLevel: 80, someFlag: true })).toEqual({
      enemyIsBoss: "Uber",
      enemyLevel: 80,
      someFlag: true,
    });
  });

  it("rejects empty names, other value types and more than 64 entries", () => {
    expect(() => ConfigOverrides.parse({ "": 1 })).toThrow();
    expect(() => ConfigOverrides.parse({ a: null })).toThrow();
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`o${i}`, i]));
    expect(() => ConfigOverrides.parse(many)).toThrow();
  });
});
