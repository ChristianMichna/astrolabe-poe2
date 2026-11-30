import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ImportUpgrades } from "./ImportUpgrades";
import { effectText, otherUpgrades, stepEffect } from "../guide/upgrade-review";
import type { PobUpgradeView } from "@astrolabe/contracts/calc";

// Fantasy values: the page is checked, not PoB's numbers or real prices.
const pob = (calcId: string) => ({
  kind: "pob" as const,
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "mapping",
  calcId,
});
const market = {
  kind: "market" as const,
  provider: "fixture",
  league: "Fixture League",
  fetchedAt: "2026-01-01T00:00:00Z",
  confidence: "high" as const,
};
const price = (amount: number) => ({
  status: "ok" as const,
  value: { amount, currencyItemId: "fix-currency" },
  source: market,
});
const derived = (formula: string, inputs: unknown[]) => ({
  kind: "derived",
  formula,
  formulaVersion: "1",
  inputs,
});
const upgrade = (uniqueId: string, slot: string, extra: object = {}) => ({
  slot,
  uniqueId,
  name: `Fixture ${uniqueId}`,
  deltas: {
    status: "ok",
    value: { CombinedDPS: 10, TotalEHP: 0, MissingFireResist: 0 },
    source: derived("review.upgrade-delta", [pob("calc-base"), pob(`calc-${uniqueId}`)]),
  },
  unsupportedLines: [],
  gain: {
    status: "ok",
    value: 0.1,
    source: derived("review.upgrade-gain", [pob("calc-base"), pob(`calc-${uniqueId}`)]),
  },
  notAnUpgrade: false,
  price: price(2),
  gainPerCost: {
    status: "ok",
    value: 0.05,
    source: derived("review.upgrade-gain-per-cost", [
      pob("calc-base"),
      pob(`calc-${uniqueId}`),
      market,
    ]),
  },
  fixes: [],
  opens: [],
  ...extra,
});
const view = {
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "mapping",
  weights: { CombinedDPS: 1, TotalEHP: 0.4 },
  guards: [{ stat: "MissingFireResist", when: "above-zero" }],
  base: {
    stats: { CombinedDPS: 100, TotalEHP: 1000, MissingFireResist: 5 },
    source: pob("calc-base"),
  },
  market: {
    status: "ok",
    league: "Fixture League",
    inCurrencyItemId: "fix-currency",
    currencyName: "Fixture Orb",
    fetchedAt: "2026-01-01T00:00:00Z",
    freshness: "fresh",
  },
  upgrades: [
    upgrade("crown", "Helmet"),
    upgrade("band", "Ring 1", {
      fixes: ["MissingFireResist"],
      deltas: {
        status: "ok",
        value: { CombinedDPS: 0, TotalEHP: 0, MissingFireResist: -5 },
        source: derived("review.upgrade-delta", [pob("calc-base"), pob("calc-band")]),
      },
    }),
    upgrade("boots", "Boots", { opens: ["MissingFireResist"] }),
  ],
  screened: { candidates: 9, measured: 3 },
  notChecked: [
    {
      code: "no-price",
      reason: "It has no market price.",
      count: 4,
      examples: [{ uniqueId: "cloak", name: "Fixture cloak" }],
    },
  ],
  path: {
    status: "ok",
    steps: [
      {
        slot: "Helmet",
        uniqueId: "crown",
        name: "Fixture crown",
        price: price(2),
        totalPrice: price(2),
        after: {
          status: "ok",
          measurement: {
            stats: { CombinedDPS: 110, TotalEHP: 990, MissingFireResist: 5 },
            source: pob("calc-step-1"),
          },
        },
      },
      {
        slot: "Ring 1",
        uniqueId: "band",
        name: "Fixture band",
        price: price(3),
        totalPrice: {
          status: "ok",
          value: { amount: 5, currencyItemId: "fix-currency" },
          source: derived("review.price-sum", [market, market]),
        },
        after: {
          status: "ok",
          measurement: {
            stats: { CombinedDPS: 110, TotalEHP: 990, MissingFireResist: 0 },
            source: pob("calc-step-2"),
          },
        },
      },
    ],
    skipped: [],
  },
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImportUpgrades", () => {
  it("starts only when asked, then shows the order to buy in with costs", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return json({ jobId: "job-1", status: "done", view }, 202);
    });
    render(<ImportUpgrades code="fixture-code" />);
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Find upgrades" }));
    const path = await screen.findByRole("region", { name: "Upgrade path" });
    expect(calls).toEqual([{ url: "/api/pob/upgrades", body: { code: "fixture-code" } }]);
    const steps = within(path).getAllByRole("listitem");
    expect(steps.map((s) => s.querySelector("strong")?.textContent)).toEqual([
      "Fixture crown",
      "Fixture band",
    ]);
    expect(within(steps[0] as HTMLElement).getByText(/Raises Damage per second/)).toBeTruthy();
    expect(within(steps[1] as HTMLElement).getByText(/Fixes Fire resistance missing/)).toBeTruthy();
    expect(within(steps[1] as HTMLElement).getByText("Total so far")).toBeTruthy();
    // the item that opens a weakness is not on the path but listed with a warning
    const others = screen.getByRole("region", { name: "Other items worth a look" });
    expect(within(others).getByText(/Opens a weakness: Fire resistance missing/)).toBeTruthy();
    expect(screen.getByText(/4 items were not checked/)).toBeTruthy();
  });

  it("shows the progress of a running review", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url === "/api/pob/upgrades"
        ? json({ jobId: "job-1", status: "running", phase: "screen", done: 3, total: 9 }, 202)
        : new Promise<Response>(() => undefined),
    );
    render(<ImportUpgrades code="fixture-code" />);
    fireEvent.click(screen.getByRole("button", { name: "Find upgrades" }));
    expect(await screen.findByText("Trying items in your gear slots: 3 of 9")).toBeTruthy();
  });

  it("waits out a missed state answer instead of failing the review", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", (url: string) => {
      if (url === "/api/pob/upgrades") {
        return json({ jobId: "job-1", status: "running", phase: "screen", done: 1, total: 9 }, 202);
      }
      asked += 1;
      return asked === 1
        ? Promise.reject(new TypeError("Failed to fetch"))
        : json({ jobId: "job-1", status: "done", view });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<ImportUpgrades code="fixture-code" />);
      fireEvent.click(screen.getByRole("button", { name: "Find upgrades" }));
      expect(await screen.findByRole("region", { name: "Upgrade path" })).toBeTruthy();
      expect(asked).toBe(2);
      expect(screen.queryByText("The upgrade review failed")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a review failed and offers to try again", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        jobId: "job-1",
        status: "failed",
        error: { code: "invalid_request", message: "Path of Building could not load this build." },
      }),
    );
    render(<ImportUpgrades code="fixture-code" />);
    fireEvent.click(screen.getByRole("button", { name: "Find upgrades" }));
    expect(await screen.findByText("Path of Building could not load this build.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("refuses an answer that breaks the contract instead of showing it", async () => {
    vi.stubGlobal("fetch", () =>
      json({ jobId: "job-1", status: "done", view: { ...view, upgrades: "x" } }),
    );
    render(<ImportUpgrades code="fixture-code" />);
    fireEvent.click(screen.getByRole("button", { name: "Find upgrades" }));
    expect(await screen.findByText(/does not understand/)).toBeTruthy();
  });
});

describe("step wording", () => {
  it("says which way a step moved the build, without making numbers", () => {
    const v = view as unknown as PobUpgradeView;
    expect(effectText(stepEffect(v, 0) ?? { improved: [], worsened: [], fixed: [] })).toBe(
      "Raises Damage per second, costs some Effective health.",
    );
    expect(stepEffect(v, 1)).toEqual({
      improved: [],
      worsened: [],
      fixed: ["Fire resistance missing"],
    });
  });

  it("follows the sign of a weight: an output the weights want small improves going down", () => {
    const v = { ...view, weights: { CombinedDPS: 1, TotalEHP: -0.4 } } as unknown as PobUpgradeView;
    expect(effectText(stepEffect(v, 0) ?? { improved: [], worsened: [], fixed: [] })).toBe(
      "Raises Damage per second and lowers Effective health.",
    );
  });

  it("keeps a second variant of a path item among the other items", () => {
    const v = {
      ...view,
      path: {
        ...view.path,
        steps: [{ ...view.path.steps[0], variant: "Old" }],
      },
      upgrades: [
        upgrade("crown", "Helmet", { variant: "Old" }),
        upgrade("crown", "Helmet", { variant: "New" }),
      ],
    } as unknown as PobUpgradeView;
    expect(otherUpgrades(v).map((u) => u.variant)).toEqual(["New"]);
  });
});
