import { describe, expect, it } from "vitest";
import {
  CATALOG_BROWSE_DEFAULT_LIMIT,
  CATALOG_BROWSE_MAX_LIMIT,
  CatalogBrowseEntry,
  CatalogBrowseList,
  CatalogBrowseQuery,
} from "../src/guide/catalog-browse.js";

// Fantasy values: the schema is checked, not the game's data.
describe("CatalogBrowseQuery", () => {
  it("takes the default limit and trims the text", () => {
    const query = CatalogBrowseQuery.parse({ q: "  fire  " });
    expect(query).toEqual({ q: "fire", limit: CATALOG_BROWSE_DEFAULT_LIMIT });
  });

  it("reads the limit from a query string", () => {
    expect(CatalogBrowseQuery.parse({ limit: "20", kind: "gem" })).toEqual({
      kind: "gem",
      limit: 20,
    });
  });

  it("rejects limits outside the range and unknown kinds", () => {
    expect(CatalogBrowseQuery.safeParse({ limit: 0 }).success).toBe(false);
    expect(CatalogBrowseQuery.safeParse({ limit: CATALOG_BROWSE_MAX_LIMIT + 1 }).success).toBe(
      false,
    );
    expect(CatalogBrowseQuery.safeParse({ kind: "weapon" }).success).toBe(false);
  });
});

describe("CatalogBrowseList", () => {
  const list = {
    dataReleaseId: "poe2-0.0+r1",
    kinds: [{ kind: "gem", count: 2 }],
    hits: [
      { kind: "gem", id: "gem-a", label: "Alpha" },
      { kind: "mod", id: "mod-a" },
    ],
    truncated: false,
  };

  it("accepts a list whose entities have no label", () => {
    expect(CatalogBrowseList.parse(list).hits[1]?.label).toBeUndefined();
  });

  it("rejects an empty label (an id is never a stand-in)", () => {
    const bad = { ...list, hits: [{ kind: "gem", id: "gem-a", label: "" }] };
    expect(CatalogBrowseList.safeParse(bad).success).toBe(false);
  });
});

describe("CatalogBrowseEntry", () => {
  it("holds a card and the cards it links to", () => {
    const entry = CatalogBrowseEntry.parse({
      dataReleaseId: "poe2-0.0+r1",
      kind: "characterClass",
      id: "class-a",
      card: { kind: "characterClass", name: "Alpha" },
    });
    expect(entry.linked).toEqual({});
  });

  it("rejects a card of an unknown kind", () => {
    const bad = {
      dataReleaseId: "poe2-0.0+r1",
      kind: "gem",
      id: "gem-a",
      card: { kind: "weapon", name: "Alpha" },
    };
    expect(CatalogBrowseEntry.safeParse(bad).success).toBe(false);
  });
});
