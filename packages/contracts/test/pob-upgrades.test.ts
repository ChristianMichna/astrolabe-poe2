import { describe, expect, it } from "vitest";
import { PobUpgradeJob, PobUpgradeView, ReviewUpgrade } from "../src/calc/pob-upgrades.js";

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
  gain: {
    status: "ok",
    value: 0.2,
    source: derived("review.gain", [pob("calc-base"), pob("calc-cand")]),
  },
  notAnUpgrade: false,
  price: {
    status: "ok",
    value: { amount: 2, currencyItemId: "fixture-currency" },
    source: market,
  },
  gainPerCost: {
    status: "ok",
    value: 0.1,
    source: derived("review.gain-per-cost", [pob("calc-base"), pob("calc-cand"), market]),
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
  notChecked: [
    {
      code: "no-price",
      reason: "No market price",
      count: 2,
      examples: [{ uniqueId: "other-crown", name: "Other Crown" }],
    },
  ],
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
      },
    ],
    skipped: [
      {
        slot: "Ring 2",
        uniqueId: "fixture-ring",
        name: "Fixture Band",
        code: "no-longer-helps",
        reason: "No help.",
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
      upgrades: [],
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
      PobUpgradeView.safeParse({ ...view, path: { status: "ok", steps: [step], skipped: [] } })
        .success,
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
  it("is running with progress, done with the view, or failed with a reason", () => {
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
    const running = { jobId: "job-1", status: "running", phase: "screen", done: 3, total: 9 };
    expect(PobUpgradeJob.safeParse({ ...running, done: 10 }).success).toBe(false);
    expect(PobUpgradeJob.safeParse({ ...running, phase: "nap" }).success).toBe(false);
  });
});

describe("PobUpgradeView consistency", () => {
  const step = view.path.steps[0];
  const missing = { status: "uncalibrated", reason: "No market price." };

  it("never sums a total price over a missing price", () => {
    const second = {
      ...step,
      slot: "Belt",
      price: missing,
      totalPrice: { ...upgrade.price, value: { ...upgrade.price.value, amount: 2 } },
    };
    const path = { status: "ok", steps: [step, second], skipped: [] };
    expect(PobUpgradeView.safeParse({ ...view, path }).success).toBe(false);
    const honest = { ...second, totalPrice: missing };
    expect(
      PobUpgradeView.safeParse({ ...view, path: { ...path, steps: [step, honest] } }).success,
    ).toBe(true);
    const third = { ...step, slot: "Ring 1" };
    expect(
      PobUpgradeView.safeParse({ ...view, path: { ...path, steps: [step, honest, third] } })
        .success,
    ).toBe(false);
  });

  it("needs every weighted and guard stat in each measurement and delta", () => {
    expect(
      PobUpgradeView.safeParse({ ...view, base: { ...view.base, stats: { FixDps: 10 } } }).success,
    ).toBe(false);
    const partial = { ...upgrade, deltas: { ...upgrade.deltas, value: { FixDps: 2 } } };
    expect(PobUpgradeView.safeParse({ ...view, upgrades: [partial] }).success).toBe(false);
  });

  it("measures deltas against the base of this run", () => {
    const other = {
      ...upgrade,
      deltas: {
        ...upgrade.deltas,
        source: derived("review.delta", [pob("calc-other"), pob("calc-cand")]),
      },
    };
    expect(PobUpgradeView.safeParse({ ...view, upgrades: [other] }).success).toBe(false);
    const profile = { ...view.base, source: { ...view.base.source, calcProfile: "uber" } };
    expect(PobUpgradeView.safeParse({ ...view, base: profile }).success).toBe(false);
  });

  it("only names guards as fixed or opened weaknesses", () => {
    const stray = { ...upgrade, opens: ["FixDps"] };
    expect(PobUpgradeView.safeParse({ ...view, upgrades: [stray] }).success).toBe(false);
  });

  it("keeps prices in the price book's currency and none without a price book", () => {
    const euro = {
      ...upgrade,
      price: { ...upgrade.price, value: { amount: 2, currencyItemId: "other-currency" } },
    };
    expect(PobUpgradeView.safeParse({ ...view, upgrades: [euro] }).success).toBe(false);
    const noMarket = { status: "unavailable", reason: "No economy service is configured." };
    expect(PobUpgradeView.safeParse({ ...view, market: noMarket }).success).toBe(false);
  });

  it("names the refresh error of a stale price book", () => {
    const stale = { ...view.market, freshness: "stale" };
    expect(PobUpgradeView.safeParse({ ...view, market: stale }).success).toBe(false);
    const named = { ...stale, refreshError: { code: "network_error", message: "offline" } };
    expect(PobUpgradeView.safeParse({ ...view, market: named }).success).toBe(true);
  });
});

describe("ReviewUpgrade sources", () => {
  it("needs a gain from two calculations and a gain per cost with a market price", () => {
    const oneCalc = {
      ...upgrade,
      gain: { ...upgrade.gain, source: derived("review.gain", [pob("calc-base")]) },
    };
    expect(ReviewUpgrade.safeParse(oneCalc).success).toBe(false);
    const noMarket = {
      ...upgrade,
      gainPerCost: {
        ...upgrade.gainPerCost,
        source: derived("review.gain-per-cost", [pob("calc-base"), pob("calc-cand")]),
      },
    };
    expect(ReviewUpgrade.safeParse(noMarket).success).toBe(false);
  });

  it("refuses a gain per cost with a zero or missing price", () => {
    const free = {
      ...upgrade,
      price: { ...upgrade.price, value: { amount: 0, currencyItemId: "c" } },
    };
    expect(ReviewUpgrade.safeParse(free).success).toBe(false);
    const none = { ...upgrade, price: { status: "uncalibrated", reason: "No market price." } };
    expect(ReviewUpgrade.safeParse(none).success).toBe(false);
  });
});
