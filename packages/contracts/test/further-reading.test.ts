import { describe, expect, it } from "vitest";
import type { TextSegment } from "../src/build/text.js";
import { furtherReading, withoutCitations, type ResearchFinding } from "../src/guide/research.js";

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

describe("text without citations", () => {
  const t = (text: string): TextSegment => ({ type: "text", text });
  const cite: TextSegment = { type: "source", id: "fa" };
  const plain = (segs: TextSegment[]): string =>
    segs.map((s) => (s.type === "text" ? s.text : `<${s.type}>`)).join("");

  it("drops the citation and the space before a following punctuation mark", () => {
    expect(plain(withoutCitations([t("Reach the fourth act "), cite, t(".")]))).toBe(
      "Reach the fourth act.",
    );
    expect(plain(withoutCitations([t("It does not shock "), cite, t(", and it")]))).toBe(
      "It does not shock, and it",
    );
  });

  it("keeps the space between words and drops one before a citation at the end", () => {
    expect(plain(withoutCitations([t("Before "), cite, t("after.")]))).toBe("Before after.");
    expect(plain(withoutCitations([t("Before "), cite, t(" after.")]))).toBe("Before after.");
    expect(plain(withoutCitations([t("The end. "), cite]))).toBe("The end.");
  });

  it("leaves other segments alone and does not change the input", () => {
    const entity: TextSegment = { type: "entity", ref: { kind: "gem", id: "Fixture" } };
    const input = [t("Use "), entity, t(" "), cite, t(".")];
    expect(withoutCitations(input)).toEqual([t("Use "), entity, t(".")]);
    expect(input[2]).toEqual(t(" "));
  });
});
