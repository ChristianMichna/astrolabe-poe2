import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { GuideItemCard } from "@astrolabe/contracts/guide";
import { GearRareTrade } from "./GearRareTrade";

// Fantasy values: the link is checked, not real trade stats or leagues.
const card = (explicits: unknown[], kind = "crafted"): GuideItemCard =>
  GuideItemCard.parse({
    kind,
    baseName: "Fixture Base",
    itemClass: "fixture_class",
    implicits: [],
    explicits,
    ...(kind === "unique" ? { name: "Fixture Unique" } : {}),
  });

function respond(league: Response): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(league)),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("GearRareTrade", () => {
  it("links the search with the league and names mods the trade site cannot filter", async () => {
    respond(new Response(JSON.stringify({ league: "Fixture League" }), { status: 200 }));
    render(
      <GearRareTrade
        card={card([
          { modId: "A", text: "+(30-39) to Alpha", tradeFilters: [{ hash: "111", min: 30 }] },
          { modId: "B", text: "Beta line" },
        ])}
        requiredModIds={[]}
      />,
    );
    const link = await screen.findByRole("link", { name: /trade site/i });
    expect(link.getAttribute("href")).toContain("/trade2/search/poe2/Fixture%20League?q=");
    expect(link.getAttribute("href")).toContain("explicit.stat_111");
    expect(screen.getByText(/Beta line/)).toBeTruthy();
  });

  it("shows no link when no wanted mod has a trade stat", () => {
    respond(new Response(JSON.stringify({ league: "Fixture League" }), { status: 200 }));
    render(<GearRareTrade card={card([{ modId: "B", text: "Beta line" }])} requiredModIds={[]} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/No trade search/)).toBeTruthy();
  });

  it("says why there is no link when the league is unknown", async () => {
    respond(
      new Response(JSON.stringify({ error: { message: "Market prices are switched off." } }), {
        status: 409,
      }),
    );
    render(
      <GearRareTrade
        card={card([{ modId: "A", text: "x", tradeFilters: [{ hash: "111" }] }])}
        requiredModIds={[]}
      />,
    );
    expect(await screen.findByText(/Market prices are switched off/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows nothing for a unique", () => {
    const { container } = render(<GearRareTrade card={card([], "unique")} requiredModIds={[]} />);
    expect(container.textContent).toBe("");
  });
});
