import { describe, expect, it } from "vitest";
import { CalcMethods } from "../src/calc/rpc.js";
import { TreeEditorRequest, TreeEditorView } from "../src/calc/tree-editor.js";

// Fantasy values: the schema is checked, not PoB's numbers.
const result = {
  calcId: "calc-1",
  pobVersion: "v9.9.9",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "fixture-profile",
  inputHash: "a".repeat(64),
  computedAt: "2026-12-04T10:00:00Z",
  stats: { FixtureStat: 1 },
  warnings: [],
  unsupportedMods: [],
};
const tree = { allocated: [{ nodeId: "10", weaponSet: 0 }], ascendancy: ["20"] };
const view = {
  pobVersion: "v9.9.9",
  dataReleaseId: "poe2-0.0+r1",
  profiles: ["fixture-profile"],
  loadWarnings: [],
  start: { classId: "FixtureClass", level: 50, tree },
  tree,
  result,
};
const node = (nodeId: string, change: "allocate" | "remove") => ({
  nodeId,
  change,
  offence: 0.1,
  defence: 0,
  deltas: { FixtureStat: 2 },
});

describe("tree editor contract", () => {
  it("takes a code alone and fills the defaults", () => {
    const parsed = TreeEditorRequest.parse({ code: "abc" });
    expect(parsed.power).toBe(false);
    expect(parsed.metrics.length).toBeGreaterThan(0);
    expect(parsed.tree).toBeUndefined();
  });

  it("refuses an empty code and too many metrics", () => {
    expect(TreeEditorRequest.safeParse({ code: "  " }).success).toBe(false);
    const metrics = Array.from({ length: 65 }, (_, i) => `M${String(i)}`);
    expect(TreeEditorRequest.safeParse({ code: "abc", metrics }).success).toBe(false);
  });

  it("accepts a view with and without a power report", () => {
    expect(TreeEditorView.safeParse(view).success).toBe(true);
    const power = {
      max: { offence: 0.1, defence: 0 },
      nodes: [node("10", "remove"), node("20", "remove"), node("30", "allocate")],
    };
    expect(TreeEditorView.safeParse({ ...view, power }).success).toBe(true);
  });

  it("needs remove exactly for allocated passives, each passive once", () => {
    const wrong = { max: { offence: 0, defence: 0 }, nodes: [node("10", "allocate")] };
    expect(TreeEditorView.safeParse({ ...view, power: wrong }).success).toBe(false);
    const twice = {
      max: { offence: 0, defence: 0 },
      nodes: [node("30", "allocate"), node("30", "allocate")],
    };
    expect(TreeEditorView.safeParse({ ...view, power: twice }).success).toBe(false);
  });

  it("needs the result's profile among the editor's profiles", () => {
    expect(TreeEditorView.safeParse({ ...view, profiles: ["other"] }).success).toBe(false);
  });

  it("describes the power report method with a non-negative max", () => {
    const res = CalcMethods["calc.treePower"].result;
    expect(
      res.safeParse({ base: result, max: { offence: -1, defence: 0 }, nodes: [] }).success,
    ).toBe(false);
    expect(
      res.safeParse({ base: result, max: { offence: 0, defence: 0 }, nodes: [] }).success,
    ).toBe(true);
  });
});
