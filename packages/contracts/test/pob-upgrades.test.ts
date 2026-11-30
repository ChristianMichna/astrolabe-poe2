import { describe, expect, it } from "vitest";
import { PobUpgradeView, ReviewUpgrade } from "../src/calc/pob-upgrades.js";

// Fantasy values: the schema is checked, not PoB's numbers or real prices.
const pob = (calcId: string) => ({
  kind: "pob" as const,
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "default",
  calcId,
});
const market = {
  kind: "market" as const,
  provider: "test",
  league: "Test League",
  fetchedAt: "2026-01-01T00:00:00Z",
  confidence: "high" as const,
};
const derived = (formula: string, inputs: unknown[]) => ({
  kind: "derived" as const,
  formula,
  formulaVersion: "1",
  inputs,
});

const upgrade = {
  slot: "Helmet",
  uniqueId: "fixture-unique",
  name: "Fixture Crown",
  deltas: {
    status: "ok",
    value: { FixDps: 2, FixGap: -3 },
    source: derived("review.delta", [pob("calc-base"), pob("calc-cand")]),
  },
  unsupportedLines: [],
  gain: { status: "ok", value: 0.2, source: derived("review.gain", [pob("calc-base")]) },
  notAnUpgrade: false,
  price: {
    status: "ok",
    value: { amount: 2, currencyItemId: "fixture-currency" },
    source: market,
  },
  gainPerCost: {
    status: "ok",
    value: 0.1,
    source: derived("review.gain-per-cost", [pob("calc-base"), market]),
  },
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
  market: {
    status: "ok",
    league: "Test League",
    inCurrencyItemId: "fixture-currency",
    currencyName: "Fixture Orb",
    fetchedAt: "2026-01-01T00:00:00Z",
    freshness: "fresh",
  },
  upgrades: [upgrade],
  screened: { candidates: 3, measured: 1 },
  notChecked: [{ reason: "No market price", count: 2, examples: ["Other Crown"] }],
  path: {
    status: "ok",
    steps: [
      {
        slot: "Helmet",
        uniqueId: "fixture-unique",
        name: "Fixture Crown",
        price: upgrade.price,
        totalPrice: upgrade.price,
        after: {
          status: "ok",
          measurement: { stats: { FixDps: 12, FixGap: 0 }, source: pob("calc-step-1") },
        },
        opens: [],
      },
    ],
  },
};

describe("PobUpgradeView", () => {
  it("accepts a view with measured upgrades, a path and counted unchecked candidates", () => {
    const parsed = PobUpgradeView.parse(view);
    expect(parsed.upgrades).toHaveLength(1);
    expect(parsed.path.status).toBe("ok");
  });

  it("says why there is no path or no market instead of an empty list", () => {
    const parsed = PobUpgradeView.parse({
      ...view,
      market: { status: "unavailable", reason: "No economy service is configured." },
      path: { status: "unavailable", reason: "No upgrade has a price." },
    });
    expect(parsed.path).toEqual({ status: "unavailable", reason: "No upgrade has a price." });
    expect(PobUpgradeView.safeParse({ ...view, path: { status: "ok", steps: [] } }).success).toBe(
      false,
    );
  });

  it("keeps a failed step with its reason", () => {
    const step = {
      ...view.path.steps[0],
      after: { status: "failed", error: { code: "calc_failed", message: "PoB failed" } },
    };
    expect(
      PobUpgradeView.safeParse({ ...view, path: { status: "ok", steps: [step] } }).success,
    ).toBe(true);
  });
});

describe("ReviewUpgrade", () => {
  it("marks exactly the entries with a gain of zero or less as no upgrade", () => {
    expect(ReviewUpgrade.safeParse({ ...upgrade, notAnUpgrade: true }).success).toBe(false);
    const none = {
      ...upgrade,
      gain: { ...upgrade.gain, value: 0 },
      notAnUpgrade: true,
      gainPerCost: { status: "uncalibrated", reason: "Not an upgrade." },
    };
    expect(ReviewUpgrade.safeParse(none).success).toBe(true);
  });

  it("refuses a gain per cost without a positive gain", () => {
    const bad = { ...upgrade, gain: { ...upgrade.gain, value: -1 }, notAnUpgrade: true };
    expect(ReviewUpgrade.safeParse(bad).success).toBe(false);
  });

  it("needs deltas from two full calculations and for fixed or opened weaknesses", () => {
    const one = {
      ...upgrade,
      deltas: { ...upgrade.deltas, source: derived("review.delta", [pob("calc-base")]) },
    };
    expect(ReviewUpgrade.safeParse(one).success).toBe(false);
    const failed = { status: "failed", error: { code: "calc_failed", message: "PoB failed" } };
    expect(
      ReviewUpgrade.safeParse({
        ...upgrade,
        deltas: failed,
        gain: failed,
        gainPerCost: failed,
      }).success,
    ).toBe(false);
    expect(
      ReviewUpgrade.safeParse({
        ...upgrade,
        deltas: failed,
        gain: failed,
        gainPerCost: failed,
        fixes: [],
      }).success,
    ).toBe(true);
  });
});

describe("PobUpgradeJob", () => {
  it("is running with progress, done with the view, or failed with a reason", async () => {
    const { PobUpgradeJob } = await import("../src/calc/pob-upgrades.js");
    expect(
      PobUpgradeJob.parse({ jobId: "job-1", status: "running", phase: "screen", done: 3, total: 9 })
        .status,
    ).toBe("running");
    expect(PobUpgradeJob.parse({ jobId: "job-1", status: "done", view }).status).toBe("done");
    expect(
      PobUpgradeJob.safeParse({ jobId: "job-1", status: "failed", error: { code: "cancelled" } })
        .success,
    ).toBe(false);
    expect(PobUpgradeJob.safeParse({ jobId: "../x", status: "done", view }).success).toBe(false);
  });
});
