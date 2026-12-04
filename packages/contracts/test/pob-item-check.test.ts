import { describe, expect, it } from "vitest";
import { PobItemCheckRequest, PobItemCheckView } from "../src/calc/pob-item-check.js";

// Fantasy values: the schema is checked, not PoB's numbers.
const pob = (calcId: string) => ({
  kind: "pob" as const,
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "default",
  calcId,
});
const derived = (formula: string, inputs: unknown[]) => ({
  kind: "derived" as const,
  formula,
  formulaVersion: "1",
  inputs,
});

const slot = {
  slot: "Helmet",
  deltas: {
    status: "ok",
    value: { FixDps: 2, FixGap: -3 },
    source: derived("review.delta", [pob("calc-base"), pob("calc-cand")]),
  },
  unsupportedLines: [],
  gain: {
    status: "ok",
    value: 0.2,
    source: derived("review.gain", [pob("calc-base"), pob("calc-cand")]),
  },
  notAnUpgrade: false,
  fixes: ["FixGap"],
  opens: [],
};

const view = {
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "default",
  weights: { FixDps: 1 },
  guards: [{ stat: "FixGap", when: "above-zero" }],
  base: { stats: { FixDps: 10, FixGap: 3 }, source: pob("calc-base") },
  item: { name: "Fixture Crown", base: "Fixture Helm" },
  slots: [slot],
};

describe("PobItemCheckRequest", () => {
  it("takes a code and the item text", () => {
    expect(PobItemCheckRequest.safeParse({ code: "abc", itemText: "Rarity: Rare" }).success).toBe(
      true,
    );
  });
  it("refuses an empty item text and an oversized one", () => {
    expect(PobItemCheckRequest.safeParse({ code: "abc", itemText: "  " }).success).toBe(false);
    expect(
      PobItemCheckRequest.safeParse({ code: "abc", itemText: "x".repeat(20_001) }).success,
    ).toBe(false);
  });
});

describe("PobItemCheckView", () => {
  it("accepts a measured item", () => {
    expect(PobItemCheckView.safeParse(view).success).toBe(true);
  });
  it("needs at least one slot", () => {
    expect(PobItemCheckView.safeParse({ ...view, slots: [] }).success).toBe(false);
  });
  it("keeps a slot PoB could not calculate, with its reason", () => {
    const failed = { status: "failed", error: { code: "calc_failed", message: "no" } };
    const entry = {
      ...slot,
      deltas: failed,
      gain: failed,
      fixes: [],
      opens: [],
      notAnUpgrade: false,
    };
    expect(PobItemCheckView.safeParse({ ...view, slots: [entry] }).success).toBe(true);
  });
  it("rejects deltas that are not measured against the base", () => {
    const other = {
      ...slot,
      deltas: {
        ...slot.deltas,
        source: derived("review.delta", [pob("calc-x"), pob("calc-cand")]),
      },
    };
    expect(PobItemCheckView.safeParse({ ...view, slots: [other] }).success).toBe(false);
  });
  it("rejects a wrong notAnUpgrade flag and fixes that are no guard", () => {
    expect(
      PobItemCheckView.safeParse({ ...view, slots: [{ ...slot, notAnUpgrade: true }] }).success,
    ).toBe(false);
    expect(
      PobItemCheckView.safeParse({ ...view, slots: [{ ...slot, fixes: ["Other"] }] }).success,
    ).toBe(false);
  });
});
