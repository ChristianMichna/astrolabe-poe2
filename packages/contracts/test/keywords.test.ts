import { describe, expect, it } from "vitest";
import { CatalogShard, Keyword, keywordSpans, parseKeywordMarkup } from "../src/catalog/index.js";
import { GuideEntityCard } from "../src/guide/index.js";

// Fantasy fixture words, not game data.
const forms = { Glimmer: "glimmer", Glimmered: "glimmer", "Fixture Burn": "fixture_burn" };

describe("keywordSpans", () => {
  it("finds whole words, longest form first, left to right", () => {
    const text = "Glimmered foes take Fixture Burn; Glimmer stacks";
    expect(keywordSpans(text, forms).map((s) => text.slice(s.start, s.end))).toEqual([
      "Glimmered",
      "Fixture Burn",
      "Glimmer",
    ]);
    expect(keywordSpans(text, forms).map((s) => s.keywordId)).toEqual([
      "glimmer",
      "fixture_burn",
      "glimmer",
    ]);
  });

  it("ignores a form inside a longer word and another case", () => {
    expect(keywordSpans("Glimmerwave and glimmer", forms)).toEqual([]);
    expect(keywordSpans("", forms)).toEqual([]);
    expect(keywordSpans("Glimmer's light", forms).map((s) => s.keywordId)).toEqual(["glimmer"]);
  });
});

describe("parseKeywordMarkup", () => {
  it("resolves [Id|Form] and [Id] to the shown text and lists the marks", () => {
    expect(parseKeywordMarkup("Hits [Glimmer|Glimmered] foes and [Fixture Burn] them")).toEqual({
      plain: "Hits Glimmered foes and Fixture Burn them",
      marks: [
        { keywordId: "Glimmer", form: "Glimmered" },
        { keywordId: "Fixture Burn", form: "Fixture Burn" },
      ],
    });
  });
});

describe("Keyword", () => {
  it("needs a definition and at least one form, and has its own shard", () => {
    const keyword = {
      id: "glimmer",
      name: "Glimmer",
      definition: "Fixture text.",
      forms: ["Glimmer"],
    };
    expect(Keyword.safeParse(keyword).success).toBe(true);
    expect(Keyword.safeParse({ ...keyword, forms: [] }).success).toBe(false);
    expect(Keyword.safeParse({ ...keyword, definition: "" }).success).toBe(false);
    expect(
      CatalogShard.safeParse({
        schemaVersion: 1,
        dataReleaseId: "poe2-0.1.0+r1",
        kind: "keyword",
        entities: [keyword],
      }).success,
    ).toBe(true);
    expect(
      GuideEntityCard.safeParse({ kind: "keyword", name: "Glimmer", definition: "Fixture text." })
        .success,
    ).toBe(true);
  });
});
