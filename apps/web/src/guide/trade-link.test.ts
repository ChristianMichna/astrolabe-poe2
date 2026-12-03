import { describe, expect, it } from "vitest";
import { uniqueTradeUrl } from "./trade-link";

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
