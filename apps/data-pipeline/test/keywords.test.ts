import { describe, expect, it } from "vitest";
import { keywordEntities } from "../src/normalize/keywords.ts";
import { tables, write } from "./fixtures/game-data.ts";

// Fantasy fixture words, not game data.
const keywordRows = [
  {
    Id: "Glimmer",
    Term: "Glimmer",
    Definition: "A [Glimmer|Glimmered] foe takes [FixBurn|Fixture Burn].",
  },
  {
    Id: "FixBurn",
    Term: "Fixture Burn",
    Definition: "Deals fixture  damage over time.\r\n\r\nLasts a fixture while.",
  },
  { Id: "", Term: "", Definition: "" },
  { Id: "FixBurn", Term: "Fixture Burn Again", Definition: "A second row with the same id." },
  { Id: "Lonely", Term: "Lonely", Definition: "Mentions [Nowhere|nothing]." },
];

describe("keywordEntities", () => {
  it("reads keywords with plain definitions, their paragraphs and the forms their marked texts use", async () => {
    const rows = tables();
    const dir = await write({
      ...rows,
      KeywordPopups: keywordRows,
      CurrencyItems: (rows["CurrencyItems"] ?? []).map((r, i) =>
        i === 0 ? { ...r, Description: "Makes items [Glimmer|Glimmering]" } : r,
      ),
    });
    const { keywords, findings } = await keywordEntities(dir);
    expect(keywords).toEqual([
      {
        id: "FixBurn",
        name: "Fixture Burn",
        definition: "Deals fixture damage over time.\nLasts a fixture while.",
        forms: ["Fixture Burn"],
      },
      {
        id: "Glimmer",
        name: "Glimmer",
        definition: "A Glimmered foe takes Fixture Burn.",
        forms: ["Glimmer", "Glimmered", "Glimmering"],
      },
      { id: "Lonely", name: "Lonely", definition: "Mentions nothing.", forms: ["Lonely"] },
    ]);
    expect(findings.map((f) => f.message).join("\n")).toMatch(/1 rows without id/);
    expect(findings.find((f) => f.id === "FixBurn")?.message).toMatch(/repeats this id/);
    expect(findings.map((f) => f.message).join("\n")).toMatch(/do(es)? not have: Nowhere/);
  });

  it("gives no keywords and a finding when the patch has no keyword table", async () => {
    const dir = await write(tables());
    const { keywords, findings } = await keywordEntities(dir);
    expect(keywords).toEqual([]);
    expect(findings[0]?.message).toMatch(/no keyword table/);
  });
});
