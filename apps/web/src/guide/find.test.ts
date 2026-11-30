// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { countOccurrences, findMatches, revealRange } from "./find";

function page(html: string): HTMLElement {
  document.body.innerHTML = `<main>${html}</main>`;
  return document.querySelector("main") as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("findMatches", () => {
  it("finds a word without regard to case, in reading order", () => {
    const root = page("<p>Frost Wall is good.</p><p>Use FROST wall early.</p>");
    const found = findMatches(root, "frost wall", 10);
    expect(found.map((r) => r.toString())).toEqual(["Frost Wall", "FROST wall"]);
  });

  it("finds a name that sits inside inline elements", () => {
    const root = page("<p>Cast <strong>Frost</strong> <span>Wall</span> now</p>");
    expect(findMatches(root, "frost wall", 10).map((r) => r.toString())).toEqual(["Frost Wall"]);
  });

  it("does not join the end of one block to the start of the next", () => {
    const root = page("<p>ends with Frost</p><p>Wall starts</p>");
    expect(findMatches(root, "frost wall", 10)).toEqual([]);
  });

  it("ignores hidden text, pop-up cards and the search bar itself", () => {
    const root = page(
      '<p>visible gem</p><p hidden>hidden gem</p><div role="tooltip">card gem</div><div data-find-skip>bar gem</div>',
    );
    expect(findMatches(root, "gem", 10)).toHaveLength(1);
  });

  it("finds text although the page text starts or ends with spaces", () => {
    const root = page("<p> Frost Wall </p>");
    expect(findMatches(root, "frost", 10).map((r) => r.toString())).toEqual(["Frost"]);
  });

  it("needs two characters and stops at the limit", () => {
    const root = page("<p>aa aa aa aa</p>");
    expect(findMatches(root, "a", 10)).toEqual([]);
    expect(findMatches(root, "aa", 2)).toHaveLength(2);
  });
});

describe("countOccurrences", () => {
  it("counts without regard to case", () => {
    expect(countOccurrences("Frost frost FROST", "frost")).toBe(3);
    expect(countOccurrences("Frost", "f")).toBe(0);
  });
});

describe("revealRange", () => {
  it("opens the folds around a match", () => {
    const root = page("<details><summary>s</summary><p>needle here</p></details>");
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
    Element.prototype.scrollIntoView = () => undefined;
    const [range] = findMatches(root, "needle", 5);
    if (range === undefined) throw new Error("no match");
    revealRange(range);
    expect(root.querySelector("details")?.open).toBe(true);
  });
});
