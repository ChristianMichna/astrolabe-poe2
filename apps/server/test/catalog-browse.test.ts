import { describe, expect, it } from "vitest";
import type { EntityKind } from "@astrolabe/contracts/common";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { CatalogBrowser } from "../src/guides/catalog-browse.js";
import type { CatalogEntry, CatalogPort } from "../src/ports/catalog.js";

/* Fantasy entities; only the shape matters. */
const entries: CatalogEntry[] = [
  { kind: "gem", id: "FixGemB", name: "Fixture Beta", entity: gem("FixGemB", "Fixture Beta") },
  { kind: "gem", id: "FixGemA", name: "Fixture Alpha", entity: gem("FixGemA", "Fixture Alpha") },
  { kind: "gem", id: "FixGemC", name: "Gamma Fixture", entity: gem("FixGemC", "Gamma Fixture") },
  {
    kind: "mod",
    id: "FixModText",
    entity: mod("FixModText", "Fixture line one\nFixture line two"),
  },
  { kind: "mod", id: "FixModBare", entity: mod("FixModBare", undefined) },
  {
    kind: "passiveNode",
    id: "FixNodeA",
    name: "Fixture Notable",
    entity: node("FixNodeA", "Fixture Notable", "Fixture node line", "FixAsc"),
  },
  {
    kind: "passiveNode",
    id: "FixNodeB",
    name: "Fixture Small",
    entity: node("FixNodeB", "Fixture Small", "Other node line"),
  },
  {
    kind: "ascendancy",
    id: "FixAsc",
    name: "Fixture Ascendancy",
    entity: {
      id: "FixAsc",
      name: "Fixture Ascendancy",
      classId: "FixClass",
      nodeIds: ["FixNodeA"],
    },
  },
  {
    kind: "characterClass",
    id: "FixClass",
    name: "Fixture Class",
    entity: {
      id: "FixClass",
      name: "Fixture Class",
      baseAttributes: {},
      startNodeId: "FixNodeB",
      ascendancyIds: ["FixAsc"],
    },
  },
  // Readable by the catalog, but not as a gem: its card cannot be built.
  { kind: "gem", id: "FixBroken", name: "Fixture Broken", entity: { id: "FixBroken" } },
];

function gem(id: string, name: string) {
  return {
    id,
    name,
    kind: "fixture_attack",
    tags: [],
    description: `Fixture description of ${name}`,
    levels: [{ level: 1, requirements: { attributes: {} }, stats: { a: 1 } }],
  };
}
function mod(id: string, text: string | undefined) {
  return {
    id,
    groups: [],
    generationType: "fixture_prefix",
    domains: ["item"],
    requiredLevel: 0,
    stats: [{ statId: "fix_stat", min: 1, max: 2 }],
    spawnWeights: [],
    ...(text === undefined ? {} : { text }),
  };
}
function node(id: string, name: string, line: string, ascendancyId?: string) {
  return {
    id,
    name,
    kind: "notable",
    stats: [{ text: line }],
    position: { groupId: "g", orbit: 0, orbitIndex: 0 },
    connections: [],
    ...(ascendancyId === undefined ? {} : { ascendancyId }),
  };
}

const catalog = {
  dataReleaseId: DataReleaseId.parse("poe2-9.8.7+r1"),
  get: ({ kind, id }: { kind: EntityKind; id: string }) =>
    entries.find((e) => e.kind === kind && e.id === id),
  list: (kind: EntityKind) => entries.filter((e) => e.kind === kind),
  search: () => [],
  hasStat: () => false,
} as unknown as CatalogPort;

const browser = new CatalogBrowser(catalog);
const query = (q: Partial<{ q: string; kind: EntityKind; limit: number }> = {}) =>
  browser.search({ limit: 50, ...q });

describe("catalog browser search", () => {
  it("counts the kinds the release has and leaves out the others", () => {
    expect(browser.kinds()).toEqual([
      { kind: "gem", count: 4 },
      { kind: "passiveNode", count: 2 },
      { kind: "mod", count: 2 },
      { kind: "ascendancy", count: 1 },
      { kind: "characterClass", count: 1 },
    ]);
  });

  it("lists a kind in name order", () => {
    const list = query({ kind: "gem" });
    expect(list.hits.map((h) => h.label)).toEqual([
      "Fixture Alpha",
      "Fixture Beta",
      "Fixture Broken",
      "Gamma Fixture",
    ]);
    expect(list.truncated).toBe(false);
    expect(list.dataReleaseId).toBe("poe2-9.8.7+r1");
  });

  it("ranks the name that starts with the text before one that contains it", () => {
    const hits = query({ q: "fixture", kind: "gem" }).hits.map((h) => h.label);
    expect(hits).toEqual(["Fixture Alpha", "Fixture Beta", "Fixture Broken", "Gamma Fixture"]);
    expect(query({ q: "gamma", kind: "gem" }).hits.map((h) => h.id)).toEqual(["FixGemC"]);
  });

  it("finds an entity by its text lines and labels a mod with its first line", () => {
    const hits = query({ q: "line two" }).hits;
    expect(hits).toEqual([{ kind: "mod", id: "FixModText", label: "Fixture line one" }]);
    expect(query({ q: "node line" }).hits.map((h) => h.id)).toEqual(["FixNodeA", "FixNodeB"]);
  });

  it("leaves the label away for an entity the release has no text for, never the id", () => {
    const bare = query({ kind: "mod" }).hits.find((h) => h.id === "FixModBare");
    expect(bare).toEqual({ kind: "mod", id: "FixModBare" });
  });

  it("says when more entities match than it lists", () => {
    const list = query({ kind: "gem", limit: 2 });
    expect(list.hits).toHaveLength(2);
    expect(list.truncated).toBe(true);
  });

  it("finds nothing without making something up", () => {
    expect(query({ q: "no such thing" })).toMatchObject({ hits: [], truncated: false });
  });
});

describe("catalog browser entries", () => {
  it("gives a gem card at its first level", () => {
    const entry = browser.entry("gem", "FixGemA");
    expect(entry?.card).toMatchObject({ kind: "gem", name: "Fixture Alpha", level: 1 });
    expect(entry?.card).toMatchObject({ levelFromGuide: false });
  });

  it("gives the cards an ascendancy points at", () => {
    const entry = browser.entry("ascendancy", "FixAsc");
    expect(entry?.card).toMatchObject({ kind: "ascendancy", name: "Fixture Ascendancy" });
    expect(Object.keys(entry?.linked ?? {})).toEqual(["passiveNode:FixNodeA"]);
  });

  it("answers undefined for an entity the catalog does not have", () => {
    expect(browser.entry("gem", "Missing")).toBeUndefined();
    expect(browser.entry("passiveGroup", "FixNodeA")).toBeUndefined();
  });

  it("throws when the catalog has the entity but cannot read it", () => {
    expect(() => browser.entry("gem", "FixBroken")).toThrow(/gem FixBroken/);
  });
});
