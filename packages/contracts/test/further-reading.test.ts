import { describe, expect, it } from "vitest";
import { furtherReading, type ResearchFinding } from "../src/guide/research.js";

const finding = (
  id: string,
  section: ResearchFinding["section"],
  url: string,
  topic: string,
): ResearchFinding => ({
  id,
  section,
  topic,
  claim: [{ type: "text", text: "Fixture claim." }],
  source: { url, title: `Title of ${url}`, retrievedAt: "2026-12-04T00:00:00Z" },
  entities: [],
});

describe("further reading", () => {
  it("lists each page once, in guide section order, with the topics it helps with", () => {
    const list = furtherReading([
      finding("a", "faq", "https://example.test/a", "Fixture topic one"),
      finding("b", "mechanics", "https://example.test/b", "Fixture topic two"),
      finding("c", "summary", "https://example.test/a", "Fixture topic three"),
      finding("d", "mechanics", "https://example.test/b", "fixture topic TWO"),
      finding("e", "mechanics", "https://example.test/c", "Fixture topic four"),
    ]);
    expect(list).toEqual([
      {
        url: "https://example.test/a",
        title: "Title of https://example.test/a",
        topics: ["Fixture topic three", "Fixture topic one"],
      },
      {
        url: "https://example.test/b",
        title: "Title of https://example.test/b",
        topics: ["Fixture topic two"],
      },
      {
        url: "https://example.test/c",
        title: "Title of https://example.test/c",
        topics: ["Fixture topic four"],
      },
    ]);
  });

  it("is empty for a guide written without research", () => {
    expect(furtherReading([])).toEqual([]);
  });
});
