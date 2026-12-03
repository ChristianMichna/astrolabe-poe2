import { describe, expect, it } from "vitest";
import {
  CandidateComparisonView,
  CandidateUnresolved,
  parseCandidateUnresolved,
  unresolvedCalc,
  unresolvedRef,
  unresolvedSelection,
} from "../src/index.js";

const text = (t: string) => [{ type: "text", text: t }];
const candidate = (key: string) => ({
  key,
  title: "Fixture candidate",
  classId: "fixture_class",
  ascendancyId: "fixture_asc",
  damageRoute: text("route"),
  defenceConcept: text("defence"),
  keyEntities: [{ kind: "gem", id: "Fixture/Gems/Main" }],
  hypothesis: text("hypothesis"),
});
const skeleton = {
  classId: "fixture_class",
  ascendancyId: "fixture_asc",
  level: 10,
  tree: { allocated: [{ nodeId: "fixture_node_1" }] },
  skills: [
    {
      key: "main",
      role: "main",
      gem: { gemId: "Fixture/Gems/Main", level: 5 },
      supports: [],
    },
  ],
  items: [],
};
const result = {
  calcId: "calc-1",
  pobVersion: "v9.9.9",
  dataReleaseId: "poe2-9.8.7+r3",
  calcProfile: "fixture-profile",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats: { FixtureStatA: 1 },
  warnings: [],
  unsupportedMods: [],
};
const evaluation = (key: string, calcs: object) => ({
  candidateKey: key,
  skeleton,
  calcs: { "fixture-profile": calcs },
});
const base = {
  runId: "run-1",
  catalogReleaseId: "poe2-9.8.7+r3",
  current: true,
  candidates: [candidate("c1"), candidate("c2")],
  evaluations: [
    evaluation("c1", { status: "ok", calcId: "calc-1" }),
    evaluation("c2", {
      status: "failed",
      error: { code: "calc-failed", message: "fixture failure" },
    }),
  ],
  names: { "gem:Fixture/Gems/Main": "Fixture Skill" },
  results: { "calc-1": result },
  unresolved: [],
};
const ok = (v: unknown) => CandidateComparisonView.safeParse(v).success;

describe("CandidateComparisonView", () => {
  it("accepts candidates with ok and failed evaluations", () => {
    expect(CandidateComparisonView.safeParse(base).error?.issues).toBeUndefined();
  });
  it("accepts an empty run and a chosen candidate", () => {
    expect(ok({ ...base, candidates: [], evaluations: [], results: {} })).toBe(true);
    expect(ok({ ...base, chosenKey: "c2" })).toBe(true);
  });
  it("lists candidates S3 could not measure, once and without an evaluation", () => {
    const failed = { candidateKey: "c2", failed: { message: "PoB could not measure it" } };
    const withFailure = { ...base, evaluations: [base.evaluations[0]], failures: [failed] };
    expect(ok(withFailure)).toBe(true);
    // the field is optional for stored views of older servers and defaults to none
    expect(CandidateComparisonView.parse(base).failures).toEqual([]);
    expect(ok({ ...withFailure, failures: [failed, failed] })).toBe(false);
    expect(ok({ ...withFailure, failures: [{ ...failed, candidateKey: "c1" }] })).toBe(false);
    expect(ok({ ...withFailure, failures: [{ ...failed, candidateKey: "zz" }] })).toBe(false);
    expect(ok({ ...withFailure, failures: [{ ...failed, failed: { message: "" } }] })).toBe(false);
  });

  it("rejects a pick of a candidate that could not be measured", () => {
    const failed = { candidateKey: "c2", failed: { message: "PoB could not measure it" } };
    const view = { ...base, evaluations: [base.evaluations[0]], failures: [failed] };
    expect(ok({ ...view, chosenKey: "c1" })).toBe(true);
    expect(ok({ ...view, chosenKey: "c2" })).toBe(false);
  });

  it("requires the release flag", () => {
    const rest: Record<string, unknown> = { ...base };
    delete rest.current;
    expect(ok(rest)).toBe(false);
  });
  it("rejects a chosen key that is not a candidate", () => {
    expect(ok({ ...base, chosenKey: "nope" })).toBe(false);
  });
  it("rejects duplicate candidates and stray or repeated evaluations", () => {
    expect(ok({ ...base, candidates: [candidate("c1"), candidate("c1")] })).toBe(false);
    expect(
      ok({
        ...base,
        evaluations: [evaluation("zz", { status: "failed", error: { code: "x", message: "x" } })],
      }),
    ).toBe(false);
    expect(ok({ ...base, evaluations: [base.evaluations[1], base.evaluations[1]] })).toBe(false);
  });
  it("rejects a result stored under another id", () => {
    expect(ok({ ...base, results: { "calc-9": result } })).toBe(false);
  });
  it("rejects a missing result unless it is listed as unresolved", () => {
    expect(ok({ ...base, results: {} })).toBe(false);
    expect(ok({ ...base, results: {}, unresolved: ["calc:calc-1"] })).toBe(true);
  });
  it("accepts the typed unresolved entries and rejects other ones", () => {
    expect(
      CandidateComparisonView.safeParse({
        ...base,
        results: {},
        unresolved: ["gem:Fixture/Gems/Main", "calc:calc-1", "selection:zz"],
      }).error?.issues,
    ).toBeUndefined();
    expect(ok({ ...base, unresolved: ["unknownKind:x"] })).toBe(false);
    expect(ok({ ...base, unresolved: ["gem:"] })).toBe(false);
    expect(ok({ ...base, unresolved: ["selection:"] })).toBe(false);
    expect(ok({ ...base, unresolved: ["no-prefix"] })).toBe(false);
  });
  it("rejects repeated unresolved entries", () => {
    expect(ok({ ...base, unresolved: ["gem:x", "gem:x"] })).toBe(false);
  });
  it("rejects an unresolved selection of a listed candidate, a second one or one with a pick", () => {
    expect(ok({ ...base, unresolved: ["selection:c1"] })).toBe(false);
    expect(ok({ ...base, unresolved: ["selection:zz", "selection:yy"] })).toBe(false);
    expect(ok({ ...base, chosenKey: "c1", unresolved: ["selection:zz"] })).toBe(false);
  });
  it("splits unresolved entries into what they stand for", () => {
    expect(parseCandidateUnresolved(unresolvedSelection("S2:odd"))).toEqual({
      kind: "selection",
      candidateKey: "S2:odd",
    });
    expect(parseCandidateUnresolved(unresolvedCalc("calc-1"))).toEqual({
      kind: "calc",
      calcId: "calc-1",
    });
    expect(parseCandidateUnresolved(unresolvedRef("gem", "Fixture/Gems/Main"))).toEqual({
      kind: "ref",
      entityKind: "gem",
      id: "Fixture/Gems/Main",
    });
    expect(CandidateUnresolved.safeParse(unresolvedSelection("zz")).success).toBe(true);
  });
  it("rejects empty ids and empty display names", () => {
    expect(ok({ ...base, runId: "" })).toBe(false);
    expect(ok({ ...base, names: { "gem:x": "" } })).toBe(false);
  });
});
