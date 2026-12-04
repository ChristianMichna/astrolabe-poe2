import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { publishedGuide } from "../fixtures/guide-fixture";
import { ComparePage } from "./ComparePage";

/* Made-up guides and numbers: the page is checked (what it asks, shows and leaves off). */

const GUIDE_A = "00000000-0000-4000-8000-00000000000a";
const GUIDE_B = "00000000-0000-4000-8000-00000000000b";
const RELEASE = publishedGuide.metadata.dataReleaseId;
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const item = (guideId: string, ascendancyName: string) => ({
  guideId,
  dataReleaseId: RELEASE,
  generatedAt: "2026-01-01T00:00:00Z",
  ascendancyId: "fixture_asc",
  ascendancyName,
  mainSkillId: "Fixture/Gems/Main",
  mainSkillName: "Fixture Skill",
  current: true,
  origin: "run",
  mode: { hardcore: false, ssf: false },
});

const result = (calcId: string, stats: Record<string, number>, pobVersion = "v9.9.9") => ({
  calcId,
  pobVersion,
  dataReleaseId: RELEASE,
  calcProfile: "mapping",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats,
  warnings: [],
  unsupportedMods: [],
});

function viewOf(
  guideId: string,
  calcId: string,
  stats: Record<string, number>,
  withUnique: boolean,
) {
  const stage = {
    ...publishedGuide.progression.stages[0],
    kind: "endgame",
    calcs: { mapping: { status: "ok", calcId } },
  };
  return {
    guide: {
      ...publishedGuide,
      metadata: { ...publishedGuide.metadata, guideId },
      progression: { stages: [stage] },
      request: { ...publishedGuide.request, budget: { leveling: "tier-a", endgame: "tier-a" } },
    },
    catalogReleaseId: RELEASE,
    current: true,
    gear: withUnique
      ? [
          {
            budgetTier: "tier-a",
            slot: "FixtureSlot",
            target: {
              kind: "unique",
              uniqueId: "UniqueA",
              name: "Unique A",
              baseName: "Base",
              itemClass: "fixture_class",
              implicits: [],
              explicits: [],
            },
            alternatives: [],
          },
        ]
      : [],
    names: {},
    results: { [calcId]: result(calcId, stats) },
    unresolved: [],
  };
}

const prices = {
  league: "Fixture League",
  inCurrencyItemId: "Fixture/Currency/A",
  prices: [
    {
      item: { kind: "uniqueItem", id: "UniqueA" },
      price: {
        status: "ok",
        value: { amount: 5, currencyItemId: "Fixture/Currency/A" },
        source: {
          kind: "market",
          provider: "fixture-market",
          league: "Fixture League",
          fetchedAt: "2026-01-01T00:00:00Z",
          confidence: "high",
        },
      },
    },
  ],
  fetchedAt: "2026-01-01T00:00:00Z",
  freshness: "fresh",
};

beforeEach(() => {
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/guides") {
        return json({ guides: [item(GUIDE_A, "Alpha"), item(GUIDE_B, "Beta")], archived: [] });
      }
      if (url === `/api/guides/${GUIDE_A}/view`) {
        return json(
          viewOf(GUIDE_A, "calc-a", { CombinedDPS: 1000, TotalEHP: 2000, Speed: 2 }, true),
        );
      }
      if (url === `/api/guides/${GUIDE_B}/view`) {
        return json(
          viewOf(GUIDE_B, "calc-b", { CombinedDPS: 500, TotalEHP: 4000, Speed: 1 }, false),
        );
      }
      if (url === "/api/economy/price") return json(prices);
      return json({ error: { message: "unexpected" } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { astrolabe?: unknown }).astrolabe;
});

describe("ComparePage", () => {
  it("compares the listed guides at their endgame stage with values from the stored results", async () => {
    render(<ComparePage />);
    const table = await screen.findByRole("table");
    expect(await within(table).findByText("1,000")).toBeTruthy();
    expect(within(table).getByText("500")).toBeTruthy();
    expect(within(table).getByText("2,000")).toBeTruthy();
    expect(within(table).getByText("4,000")).toBeTruthy();
    // The price comes from the market lookup; a build without unique items has nothing to buy.
    expect(await within(table).findByText("5 for 1 unique item")).toBeTruthy();
    expect(within(table).getByText("0 for 0 unique items")).toBeTruthy();
    const radar = await screen.findByRole("img", { name: /Radar of/ });
    expect(radar.getAttribute("aria-label")).toContain("Damage, Defence, Skill speed");
  });

  it("still prices the builds that loaded when another guide cannot be read", async () => {
    const original = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === `/api/guides/${GUIDE_B}/view`
        ? json({ error: { message: "Fixture: unreadable" } }, 500)
        : (original?.(url, init) as Promise<Response>),
    );
    render(<ComparePage />);
    expect(await screen.findByText("5 for 1 unique item")).toBeTruthy();
    expect(screen.getByText("Fixture: unreadable")).toBeTruthy();
  });

  it("asks the market for each unique once, in one request", async () => {
    render(<ComparePage />);
    await screen.findByText("5 for 1 unique item");
    const calls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => url === "/api/economy/price")
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(calls).toEqual([{ items: [{ kind: "uniqueItem", id: "UniqueA" }] }]);
  });
});
