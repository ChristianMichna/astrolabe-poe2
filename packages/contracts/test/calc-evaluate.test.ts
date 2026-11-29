import { describe, expect, it } from "vitest";
import { CalcEvaluateOutput, CalcTools, jsonSchemas } from "../src/index.js";
import { without } from "./helpers.js";

const RUN_ID = "00000000-0000-4000-8000-000000000003";

const STATE = {
  classId: "FixtureClass",
  level: 1,
  tree: { allocated: [] },
  skills: [{ key: "m", role: "main", gem: { gemId: "FixtureGem", level: 1 }, supports: [] }],
  items: [],
};

const sources = [
  { line: "Fixture line A", sources: [{ kind: "item", slot: "Helmet" }] },
  {
    line: "Fixture line B",
    sources: [
      { kind: "passive", nodeId: "123" },
      { kind: "item", slot: "Gloves" },
    ],
  },
];

const ok = {
  profile: "default",
  status: "ok",
  calcId: "calc-fixture-1",
  engine: "fake",
  pobVersion: "v0.23.1",
  dataReleaseId: "poe2-1.0.0+r1",
  stats: { FixtureStat: 1 },
  warnings: [],
  unsupportedMods: ["Fixture line A", "Fixture line B"],
  unsupportedModSources: sources,
  unsupportedModsFrom: [
    { line: "Fixture line A", from: "the item in Helmet" },
    { line: "Fixture line B", from: "the passive Fixture Node and the item in Gloves" },
  ],
};

const failed = {
  profile: "boss",
  status: "failed",
  error: { code: "fixture_error", message: "Fixture failure" },
};

const calculated = (results: unknown[]) => ({ status: "calculated", results });

describe("calc.evaluate input", () => {
  const input = CalcTools["calc.evaluate"].input;

  it("takes a build state and an optional run id", () => {
    expect(input.safeParse({ state: STATE }).success).toBe(true);
    expect(input.safeParse({ state: STATE, runId: RUN_ID }).success).toBe(true);
  });

  it("rejects a missing state and a run id that is no uuid", () => {
    expect(input.safeParse({}).success).toBe(false);
    expect(input.safeParse({ state: STATE, runId: "run-1" }).success).toBe(false);
  });
});

describe("calc.evaluate output", () => {
  it("accepts calculated and failed profiles", () => {
    expect(CalcEvaluateOutput.safeParse(calculated([ok, failed])).error).toBeUndefined();
  });

  it("accepts a result without sources, as from an engine that recorded none", () => {
    const bare = without(without(ok, "unsupportedModSources"), "unsupportedModsFrom");
    expect(CalcEvaluateOutput.safeParse(calculated([bare])).success).toBe(true);
  });

  it("accepts a rejection with G1 findings", () => {
    const rejected = {
      status: "rejected",
      findings: [
        {
          gate: "G1",
          severity: "error",
          code: "unknown_entity",
          message: "Unknown gem id",
          path: "/skills/0/gem/gemId",
          entity: { kind: "gem", id: "FixtureMissing" },
        },
      ],
    };
    expect(CalcEvaluateOutput.safeParse(rejected).error).toBeUndefined();
    expect(CalcEvaluateOutput.safeParse({ status: "rejected", findings: [] }).success).toBe(false);
  });

  it("rejects numbers without their calc id and engine provenance", () => {
    for (const key of ["calcId", "pobVersion", "dataReleaseId", "engine"] as const) {
      expect(CalcEvaluateOutput.safeParse(calculated([without(ok, key)])).success).toBe(false);
    }
  });

  it("rejects the catalog-only engine and a stat that is not a number", () => {
    expect(CalcEvaluateOutput.safeParse(calculated([{ ...ok, engine: "none" }])).success).toBe(
      false,
    );
    expect(
      CalcEvaluateOutput.safeParse(calculated([{ ...ok, stats: { FixtureStat: "1" } }])).success,
    ).toBe(false);
  });

  it("rejects readable sources without the engine's sources and vice versa", () => {
    const noFrom = without(ok, "unsupportedModsFrom");
    const noSources = without(ok, "unsupportedModSources");
    expect(CalcEvaluateOutput.safeParse(calculated([noFrom])).success).toBe(false);
    expect(CalcEvaluateOutput.safeParse(calculated([noSources])).success).toBe(false);
  });

  it("rejects readable sources whose lines differ from the engine's sources", () => {
    const reordered = { ...ok, unsupportedModsFrom: [...ok.unsupportedModsFrom].reverse() };
    const short = { ...ok, unsupportedModsFrom: ok.unsupportedModsFrom.slice(0, 1) };
    expect(CalcEvaluateOutput.safeParse(calculated([reordered])).success).toBe(false);
    expect(CalcEvaluateOutput.safeParse(calculated([short])).success).toBe(false);
  });

  it("rejects sources that do not match unsupportedMods", () => {
    const extra = { ...ok, unsupportedMods: [...ok.unsupportedMods, "Fixture line Z"] };
    expect(CalcEvaluateOutput.safeParse(calculated([extra])).success).toBe(false);
  });

  it("rejects a failure without error, an empty result list and a repeated profile", () => {
    expect(
      CalcEvaluateOutput.safeParse(calculated([{ profile: "boss", status: "failed" }])).success,
    ).toBe(false);
    expect(CalcEvaluateOutput.safeParse(calculated([])).success).toBe(false);
    expect(
      CalcEvaluateOutput.safeParse(calculated([ok, { ...failed, profile: "default" }])).success,
    ).toBe(false);
  });

  it("is published as JSON Schema", () => {
    expect(Object.keys(jsonSchemas)).toEqual(
      expect.arrayContaining(["calc/calc.evaluate.input", "calc/calc.evaluate.output"]),
    );
  });
});
