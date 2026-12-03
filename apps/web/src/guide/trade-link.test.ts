import { describe, expect, it } from "vitest";
import { GuideItemCard } from "@astrolabe/contracts/guide";
import { rareTradeSearch, rareTradeUrl, uniqueTradeUrl } from "./trade-link";

describe("uniqueTradeUrl", () => {
  it("puts the league in the path and name and base in the encoded query", () => {
    const url = new URL(uniqueTradeUrl("Fixture League", "Fixture's Name", "Fixture Base"));
    expect(url.origin + url.pathname).toBe(
      "https://www.pathofexile.com/trade2/search/poe2/Fixture%20League",
    );
    expect(JSON.parse(url.searchParams.get("q") ?? "")).toEqual({
      query: { name: "Fixture's Name", type: "Fixture Base" },
    });
  });
});

// Fantasy hashes and mods: the link is checked, not real trade stats.
const crafted = GuideItemCard.parse({
  kind: "crafted",
  baseName: "Fixture Base",
  itemClass: "fixture_class",
  implicits: [],
  explicits: [
    { modId: "A", text: "+(30-39) to Alpha", tradeFilters: [{ hash: "111", min: 30 }] },
    { modId: "B", text: "Beta line", tradeFilters: [{ hash: "222" }] },
    { modId: "C", text: "Gamma line" },
  ],
});

describe("rareTradeSearch", () => {
  it("filters by the required mods that are on the card", () => {
    expect(rareTradeSearch(crafted, ["A", "Z"])).toEqual({
      filters: [{ id: "explicit.stat_111", min: 30 }],
      leftOut: [],
    });
  });

  it("falls back to all mods and lists the ones without trade stats", () => {
    expect(rareTradeSearch(crafted, [])).toEqual({
      filters: [{ id: "explicit.stat_111", min: 30 }, { id: "explicit.stat_222" }],
      leftOut: ["Gamma line"],
    });
  });

  it("reports a required mod without trade stats instead of dropping it", () => {
    expect(rareTradeSearch(crafted, ["C"])).toEqual({ filters: [], leftOut: ["Gamma line"] });
  });
});

describe("rareTradeUrl", () => {
  it("carries base, non-unique rarity and the stat filters with their minimum", () => {
    const url = new URL(
      rareTradeUrl("Fixture League", "Fixture Base", [
        { id: "explicit.stat_111", min: 30 },
        { id: "explicit.stat_222" },
      ]),
    );
    expect(url.pathname).toBe("/trade2/search/poe2/Fixture%20League");
    const q = JSON.parse(url.searchParams.get("q") ?? "") as {
      query: { type: string; stats: { filters: unknown[] }[]; filters: unknown };
    };
    expect(q.query.type).toBe("Fixture Base");
    expect(q.query.stats[0]?.filters).toEqual([
      { id: "explicit.stat_111", value: { min: 30 }, disabled: false },
      { id: "explicit.stat_222", disabled: false },
    ]);
    expect(q.query.filters).toEqual({
      type_filters: { filters: { rarity: { option: "nonunique" } } },
    });
  });
});
