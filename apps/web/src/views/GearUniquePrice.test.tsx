import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { GuideItemCard } from "@astrolabe/contracts/guide";
import { GearUniquePrice } from "./GearUniquePrice";

// Fantasy values: the line is checked, not real prices or game data.
const card = (extra: Partial<GuideItemCard> = {}): GuideItemCard =>
  GuideItemCard.parse({
    kind: "unique",
    uniqueId: "FixUnique",
    name: "Fixture Unique",
    baseName: "Fixture Base",
    itemClass: "fixture_class",
    implicits: [],
    explicits: [],
    ...extra,
  });
const market = {
  kind: "market",
  provider: "fixture",
  league: "Fixture League",
  fetchedAt: "2026-01-01T00:00:00Z",
  confidence: "medium",
};
const answer = (price: unknown, freshness = "fresh") => ({
  league: "Fixture League",
  inCurrencyItemId: "FixCurrency",
  prices: [{ item: { kind: "uniqueItem", id: "FixUnique" }, price }],
  fetchedAt: "2026-01-01T00:00:00Z",
  freshness,
});
const ok = { status: "ok", value: { amount: 12.5, currencyItemId: "FixCurrency" }, source: market };

function respond(priceAnswer: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith("/api/economy/price")
          ? new Response(JSON.stringify(priceAnswer), { status: 200 })
          : new Response(
              JSON.stringify({
                dataReleaseId: "poe2-0.0+r1",
                kind: "baseItem",
                id: "FixCurrency",
                card: { kind: "craftingAction", name: "Fixture Coin", actionKind: "currency" },
              }),
              { status: 200 },
            ),
      ),
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("GearUniquePrice", () => {
  it("shows the price with currency, league, confidence and a trade link", async () => {
    respond(answer(ok));
    render(<GearUniquePrice card={card()} />);
    expect(await screen.findByText(/12\.5 Fixture Coin/)).toBeTruthy();
    expect(screen.getByText(/medium confidence/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /trade site/ });
    expect(link.getAttribute("href")).toContain("/trade2/search/poe2/Fixture%20League");
  });

  it("says No price yet with the reason, never 0", async () => {
    respond(answer({ status: "uncalibrated", reason: "No listing for this item." }));
    render(<GearUniquePrice card={card()} />);
    expect(await screen.findByText("No price yet")).toBeTruthy();
    expect(screen.getByText(/No listing for this item/)).toBeTruthy();
    expect(screen.queryByText(/Fixture Coin/)).toBeNull();
  });

  it("warns when the price comes from an older price book", async () => {
    respond(answer(ok, "stale"));
    render(<GearUniquePrice card={card()} />);
    expect(await screen.findByText("Older price book")).toBeTruthy();
  });

  it("says No price yet when the server has no prices", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "economy_failed", message: "Market prices are switched off." },
            }),
            { status: 409 },
          ),
        ),
      ),
    );
    render(<GearUniquePrice card={card()} />);
    expect(await screen.findByText(/No price yet: Market prices are switched off/)).toBeTruthy();
  });

  it("shows nothing for a crafted item or a unique without id", () => {
    const { container } = render(
      <>
        <GearUniquePrice card={card({ kind: "crafted", uniqueId: undefined })} />
        <GearUniquePrice card={card({ uniqueId: undefined })} />
      </>,
    );
    expect(container.textContent).toBe("");
  });
});
