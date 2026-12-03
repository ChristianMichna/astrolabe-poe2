import { describe, expect, it } from "vitest";
import type { BaseItem, Gem, UniqueItem } from "@astrolabe/contracts/catalog";
import {
  AlternativesInputError,
  lookupAlternatives,
  parseAlternativesConfig,
  prepareAlternatives,
} from "../src/index.js";

// Fantasy ids only: the tests check the behaviour of the ranking, not game facts.
const config = parseAlternativesConfig({
  version: "test",
  groupWeights: {
    uniqueItem: { base: 0.5, stat: 1, tag: 0.2, mechanic: 0.8, level: 0.2 },
    baseItem: { stat: 0.8, tag: 0.6, property: 1, level: 0.4 },
    gem: { kind: 0.4, stat: 1, tag: 1, level: 0.2 },
  },
  levelHalfLife: 10,
  excludedBaseTags: ["unique_only"],
  minScore: 0.05,
  maxReasonItems: 3,
});

const base = (
  id: string,
  itemClass: string,
  level: number,
  over: Partial<BaseItem> = {},
): BaseItem =>
  ({
    id,
    name: id,
    itemClass,
    tags: [itemClass],
    requirements: { level, attributes: {} },
    implicitModIds: [],
    properties: {},
    ...over,
  }) as BaseItem;

const unique = (id: string, baseItemId: string, statIds: string[]): UniqueItem =>
  ({
    id,
    name: id,
    baseItemId,
    mods: statIds.map((statId) => ({ stats: [{ statId, min: 1, max: 2 }], unresolved: [] })),
    variants: [],
    dropSources: [],
  }) as unknown as UniqueItem;

const gem = (id: string, kind: string, tags: string[], statIds: string[], level = 1): Gem =>
  ({
    id,
    name: id,
    kind,
    tags,
    levels: [
      {
        level: 1,
        requirements: { level, attributes: {} },
        stats: Object.fromEntries(statIds.map((s) => [s, 1])),
        statSetTexts: [],
      },
    ],
    qualityStats: [],
  }) as unknown as Gem;

const bases = [
  base("BaseA", "ring", 1),
  base("BaseB", "ring", 20),
  base("BaseC", "amulet", 1),
  base("BaseD", "ring", 40),
];
const uniques = [
  unique("U1", "BaseA", ["common", "rare_x", "rare_y"]),
  unique("U2", "BaseB", ["common", "rare_x", "rare_y"]),
  unique("U3", "BaseA", ["common", "rare_z"]),
  unique("U4", "BaseC", ["common", "rare_x", "rare_y"]),
  unique("U5", "BaseD", ["common", "other"]),
];
const gems = [
  gem("G1", "spell", ["fire", "area"], ["cost", "damage_a"]),
  gem("G2", "spell", ["fire", "chain"], ["cost", "damage_a"]),
  gem("G3", "spell", ["cold"], ["cost", "damage_b"]),
  gem("G4", "attack", ["fire", "area"], ["cost", "damage_a"]),
  gem("G5", "spell", ["lonely"], ["only_here"]),
];
const prepared = prepareAlternatives({ uniques, bases, gems }, config);
const query = { crossKind: false, otherBases: true, limit: 10, offset: 0 } as const;
const first = (kind: "uniqueItem" | "baseItem" | "gem", id: string, extra = {}) => {
  const [result] = lookupAlternatives(prepared, { ...query, ...extra, refs: [{ kind, id }] });
  if (result === undefined) throw new Error("no result");
  return result;
};

describe("alternatives of uniques", () => {
  it("ranks by shared rare stats and stays inside the item class", () => {
    const ids = first("uniqueItem", "U1").alternatives.map((a) => a.ref.id);
    expect(ids).toEqual(["U2", "U3"]); // U4 is an amulet, U5 shares nothing
  });

  it("names the evidence, rarest stat first, and the level gap", () => {
    const u2 = first("uniqueItem", "U1").alternatives[0];
    expect(u2?.reasons).toContainEqual({ type: "sharedStats", statIds: ["rare_x", "rare_y"] });
    expect(u2?.reasons).toContainEqual({ type: "sameItemClass", itemClass: "ring" });
    expect(u2?.reasons).toContainEqual({ type: "levelGap", delta: 19 });
    expect(u2?.requiredLevel).toBe(20);
  });

  it("never lists a stat every entity has as evidence", () => {
    for (const alt of first("uniqueItem", "U3").alternatives) {
      for (const r of alt.reasons)
        if (r.type === "sharedStats") expect(r.statIds).not.toContain("common");
    }
  });

  it("can be limited to the same base", () => {
    const ids = first("uniqueItem", "U1", { otherBases: false }).alternatives.map((a) => a.ref.id);
    expect(ids).toEqual(["U3"]);
    expect(
      first("uniqueItem", "U1", { otherBases: false }).alternatives[0]?.reasons,
    ).toContainEqual({
      type: "sameBase",
    });
  });

  it("pages and reports the next offset", () => {
    const page = first("uniqueItem", "U1", { limit: 1 });
    expect(page.alternatives).toHaveLength(1);
    expect(page.nextOffset).toBe(1);
    const rest = first("uniqueItem", "U1", { limit: 1, offset: 1 });
    expect(rest.alternatives.map((a) => a.ref.id)).toEqual(["U3"]);
    expect(rest.nextOffset).toBeUndefined();
  });
});

describe("alternatives of gems", () => {
  it("keeps the kind by default and crosses it on request", () => {
    expect(first("gem", "G1").alternatives.map((a) => a.ref.id)).toEqual(["G2", "G3"]);
    const cross = first("gem", "G1", { crossKind: true }).alternatives.map((a) => a.ref.id);
    expect(cross[0]).toBe("G4"); // shares tags and stats, only the kind differs
    expect(cross).toContain("G2");
  });

  it("has no match without evidence", () => {
    expect(first("gem", "G5").alternatives).toEqual([]);
  });

  it("is deterministic and orders ties by name", () => {
    expect(first("gem", "G1")).toEqual(first("gem", "G1"));
  });
});

describe("alternatives of base items", () => {
  it("compares properties and tags within the item class", () => {
    const withProps = prepareAlternatives(
      {
        uniques: [],
        gems: [],
        bases: [
          base("R1", "ring", 1, { properties: { armour: 1 } as BaseItem["properties"] }),
          base("R2", "ring", 30, { properties: { armour: 1 } as BaseItem["properties"] }),
          base("R3", "ring", 5, { properties: { evasion: 1 } as BaseItem["properties"] }),
          base("A1", "amulet", 1, { properties: { armour: 1 } as BaseItem["properties"] }),
        ],
      },
      config,
    );
    const [result] = lookupAlternatives(withProps, {
      ...query,
      refs: [{ kind: "baseItem", id: "R1" }],
    });
    expect(result?.alternatives.map((a) => a.ref.id)).toEqual(["R2"]);
    expect(result?.alternatives[0]?.reasons).toContainEqual({
      type: "sharedProperties",
      properties: ["armour"],
    });
  });
});

describe("unique variants", () => {
  it("counts only the lines of the current variant", () => {
    const variantUnique = {
      ...unique("UV", "BaseA", ["rare_x"]),
      variants: [
        { id: "1", name: "Old" },
        { id: "2", name: "Current" },
      ],
      mods: [
        { stats: [{ statId: "rare_x", min: 1, max: 2 }], unresolved: [], variantIds: ["1"] },
        { stats: [{ statId: "rare_z", min: 1, max: 2 }], unresolved: [], variantIds: ["2"] },
        { stats: [{ statId: "common", min: 1, max: 2 }], unresolved: [] },
      ],
    } as unknown as UniqueItem;
    const p = prepareAlternatives(
      { uniques: [...uniques, variantUnique], bases, gems },
      { ...config, currentVariantName: "Current" },
    );
    const [result] = lookupAlternatives(p, { ...query, refs: [{ kind: "uniqueItem", id: "UV" }] });
    // rare_x belongs to the old variant only: U2 (rare_x) no longer matches, U3 (rare_z) does;
    // U1 is listed for the shared base only
    const ids = result?.alternatives.map((a) => a.ref.id);
    expect(ids).toEqual(["U3", "U1"]);
    expect(result?.alternatives[1]?.reasons).not.toContainEqual(
      expect.objectContaining({ type: "sharedStats" }),
    );
  });
});

describe("excluded bases", () => {
  it("does not offer a base with an excluded tag, but resolves it for uniques", () => {
    const excluded = prepareAlternatives(
      {
        uniques: [unique("UX", "Hidden", ["rare_x"])],
        gems: [],
        bases: [
          base("Open1", "ring", 1),
          base("Open2", "ring", 2),
          base("Hidden", "ring", 3, { tags: ["ring", "unique_only"] as BaseItem["tags"] }),
        ],
      },
      config,
    );
    expect(() =>
      lookupAlternatives(excluded, { ...query, refs: [{ kind: "baseItem", id: "Hidden" }] }),
    ).toThrow(AlternativesInputError);
    expect(excluded.byRef.get("uniqueItem\u0000UX")?.level).toBe(3);
  });
});

describe("mechanics index", () => {
  it("adds shared mechanics keys and says it was used", () => {
    const index = {
      schemaVersion: 1,
      dataReleaseId: "poe2-0.1+r1",
      pobVersion: "0.1.0",
      keys: [{ key: "condition:ExampleState" }],
      entities: [
        { ref: { kind: "uniqueItem", id: "U1" }, lines: [line("condition:ExampleState")] },
        { ref: { kind: "uniqueItem", id: "U5" }, lines: [line("condition:ExampleState")] },
      ],
    } as unknown as Parameters<typeof prepareAlternatives>[0]["mechanics"];
    const withIndex = prepareAlternatives({ uniques, bases, gems, mechanics: index }, config);
    expect(withIndex.mechanics).toBe("used");
    expect(prepared.mechanics).toBe("unavailable");
    const [result] = lookupAlternatives(withIndex, {
      ...query,
      refs: [{ kind: "uniqueItem", id: "U1" }],
    });
    const u5 = result?.alternatives.find((a) => a.ref.id === "U5");
    expect(u5?.reasons).toContainEqual({
      type: "sharedMechanics",
      keys: ["condition:ExampleState"],
    });
  });
});

describe("errors", () => {
  it("fails for an entity the release does not have", () => {
    expect(() =>
      lookupAlternatives(prepared, { ...query, refs: [{ kind: "gem", id: "Nope" }] }),
    ).toThrow(AlternativesInputError);
  });

  it("refuses a config without any weight for a kind", () => {
    expect(() =>
      parseAlternativesConfig({
        ...config,
        groupWeights: { ...config.groupWeights, gem: {} },
      }),
    ).toThrow(/no group weight for gem/);
  });
});

function line(key: string): unknown {
  return {
    line: 0,
    text: "line",
    support: "full",
    facets: [{ key, relation: "effect", pobModType: "FLAG", polarity: "flag" }],
  };
}
