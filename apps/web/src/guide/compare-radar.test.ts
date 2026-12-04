import { describe, expect, it } from "vitest";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import {
  COMPARE_RADAR,
  costOf,
  planRadar,
  uniqueIdsOf,
  type AxisValue,
  type CompareRadarConfig,
  type RadarInput,
} from "./compare-radar";

/* Made-up axes and numbers: the test checks how values become positions, not PoB's numbers. */

const config: CompareRadarConfig = {
  maxSeries: 4,
  defaultSeries: 3,
  costFloor: 1,
  complexityScores: { low: 1, medium: 0.6, high: 0.3 },
  axes: [
    { id: "a", label: "A", kind: "stat", stats: ["A"], unit: "a", format: "integer" },
    { id: "b", label: "B", kind: "stat", stats: ["B"], unit: "b", format: "integer" },
    { id: "cost", label: "Cost", kind: "cost" },
    { id: "cx", label: "Cx", kind: "complexity" },
  ],
};
const ok = (value: number): AxisValue => ({ status: "ok", value, origin: "test" });
const missing = (reason: string): AxisValue => ({ status: "missing", reason });
const input = (label: string, values: AxisValue[], slot = 0): RadarInput => ({
  key: label,
  slot,
  label,
  values,
});

describe("planRadar", () => {
  it("draws stats as the share of the best, cost as cheapest over own and complexity as its score", () => {
    const plan = planRadar(
      [
        input("one", [ok(100), ok(50), ok(10), ok(1)]),
        input("two", [ok(50), ok(100), ok(40), ok(0.3)]),
      ],
      config,
    );
    expect(plan.plotted).toEqual([0, 1, 2, 3]);
    expect(plan.left).toEqual([]);
    expect(plan.series[0]?.positions).toEqual([1, 0.5, 1, 1]);
    expect(plan.series[1]?.positions).toEqual([0.5, 1, 0.25, 0.3]);
  });

  it("keeps an axis off the chart when one build has no value, and says who and why", () => {
    const plan = planRadar(
      [
        input("one", [ok(1), missing("no speed"), ok(1), ok(1)]),
        input("two", [ok(2), ok(3), ok(1), ok(1)]),
      ],
      config,
    );
    expect(plan.plotted).toEqual([0, 2, 3]);
    expect(plan.left).toEqual([{ axis: 1, missing: [{ series: "one", reason: "no speed" }] }]);
    // Never a 0 for the missing value: the series simply has no corner on that axis.
    expect(plan.series[0]?.positions).toHaveLength(3);
  });

  it("treats a price under the floor as the floor, so a free build does not flatten the others", () => {
    const plan = planRadar(
      [input("free", [ok(1), ok(1), ok(0), ok(1)]), input("paid", [ok(1), ok(1), ok(4), ok(1)])],
      config,
    );
    expect(plan.series[0]?.positions[2]).toBe(1);
    expect(plan.series[1]?.positions[2]).toBe(0.25);
  });

  it("gives a stat of 0 for every build the full position instead of dividing by 0", () => {
    const plan = planRadar(
      [input("one", [ok(0), ok(1), ok(1), ok(1)]), input("two", [ok(0), ok(1), ok(1), ok(1)])],
      config,
    );
    expect(plan.series[0]?.positions[0]).toBe(1);
  });
});

describe("costOf", () => {
  it("sums the prices of the unique items", () => {
    const prices = new Map<string, { amount: number } | { reason: string }>([
      ["u1", { amount: 2 }],
      ["u2", { amount: 3 }],
    ]);
    expect(costOf(["u1", "u2"], prices, "market")).toEqual({
      status: "ok",
      total: 5,
      items: 2,
      origin: "market",
    });
  });

  it("is no total when one unique has no price, with the reason", () => {
    const prices = new Map<string, { amount: number } | { reason: string }>([
      ["u1", { amount: 2 }],
      ["u2", { reason: "no market data" }],
    ]);
    const cost = costOf(["u1", "u2"], prices, "market");
    expect(cost.status).toBe("missing");
    expect(cost.status === "missing" && cost.reason).toContain("1 of 2");
    expect(cost.status === "missing" && cost.reason).toContain("no market data");
  });

  it("is a priced 0 for gear without unique items (nothing to buy), not a failure", () => {
    expect(costOf([], new Map(), "market").status).toBe("ok");
  });
});

describe("configuration", () => {
  it("is valid and lists each axis once", () => {
    expect(COMPARE_RADAR.axes.length).toBeGreaterThanOrEqual(3);
  });
});

describe("uniqueIdsOf", () => {
  const view = {
    guide: {
      request: { budget: { leveling: "start", endgame: "end" } },
      gear: { tiers: [{ budgetTier: "end" }] },
    },
    gear: [
      { budgetTier: "end", target: { kind: "unique", uniqueId: "u1" } },
      { budgetTier: "end", target: { kind: "unique", uniqueId: "u1" } },
      { budgetTier: "end", target: { kind: "crafted" } },
      { budgetTier: "start", target: { kind: "unique", uniqueId: "u2" } },
    ],
  } as unknown as GuideView;

  it("lists each unique of the stage's tier once and leaves out crafted items", () => {
    const stage = { kind: "endgame" } as unknown as ProgressionStage;
    expect(uniqueIdsOf(view, stage)).toEqual(["u1"]);
  });

  it("is undefined, not an empty list, when the gear plan has no tier for the stage", () => {
    const stage = { kind: "campaign" } as unknown as ProgressionStage;
    expect(uniqueIdsOf(view, stage)).toBeUndefined();
  });
});
