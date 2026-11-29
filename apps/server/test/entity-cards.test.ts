import { describe, expect, it } from "vitest";
import { entityCard } from "../src/guides/entity-cards.js";
import type { CatalogPort } from "../src/ports/catalog.js";

/* Fantasy entities; only the shape matters. */
const entities: Record<string, unknown> = {
  "baseItem:FixBow": {
    id: "FixBow",
    name: "Fixture Bow",
    itemClass: "fixture_bow",
    tags: [],
    requirements: { level: 7, attributes: { fix_dex: 11 } },
    implicitModIds: ["FixImplicit"],
    properties: { "weapon.PhysicalMin": 3, "weapon.PhysicalMax": 9 },
    icon: "assets/items/Fixture_Bow.png",
  },
  "mod:FixImplicit": {
    id: "FixImplicit",
    groups: [],
    generationType: "fixture_implicit",
    domains: ["item"],
    requiredLevel: 2,
    stats: [{ statId: "fix_stat", min: 1, max: 2 }],
    spawnWeights: [],
    text: "Fixture line one\nFixture line two",
  },
  "mod:FixNoText": {
    id: "FixNoText",
    groups: [],
    generationType: "fixture_prefix",
    domains: ["item"],
    tier: 3,
    requiredLevel: 0,
    stats: [{ statId: "fix_stat", min: 1, max: 2 }],
    spawnWeights: [],
  },
  "uniqueItem:FixUnique": {
    id: "FixUnique",
    name: "Fixture Unique",
    baseItemId: "FixBow",
    mods: [{ stats: [], text: "Fixture unique line" }],
  },
  "gem:FixGem": {
    id: "FixGem",
    name: "Fixture Gem",
    kind: "fixture_attack",
    tags: ["fix_tag"],
    levels: [
      { level: 1, requirements: { level: 1, attributes: {} }, stats: { a: 1 } },
      { level: 5, requirements: { level: 12, attributes: { fix_dex: 20 } }, stats: { a: 2, b: 3 } },
    ],
  },
  "passiveNode:FixNode": {
    id: "FixNode",
    pobNodeId: 42,
    name: "Fixture Notable",
    kind: "notable",
    stats: [{ text: "Fixture node line" }],
    position: { groupId: "g", orbit: 0, orbitIndex: 0 },
    connections: [],
    ascendancyId: "FixAsc",
  },
  "passiveNode:FixSmall": {
    id: "FixSmall",
    name: "Fixture Small",
    kind: "small",
    stats: [{ text: "Fixture small line" }],
    position: { groupId: "g", orbit: 0, orbitIndex: 1 },
    connections: [],
  },
  "ascendancy:FixAsc": {
    id: "FixAsc",
    name: "Fixture Ascendancy",
    classId: "FixClass",
    nodeIds: ["FixNode", "FixSmall"],
  },
  "characterClass:FixClass": {
    id: "FixClass",
    name: "Fixture Class",
    baseAttributes: {},
    startNodeId: "FixSmall",
    ascendancyIds: ["FixAsc"],
  },
  "craftingAction:FixOrb": {
    id: "FixOrb",
    name: "Fixture Orb",
    kind: "fixture_currency",
    itemId: "FixBow",
    effects: [{ op: "fixture" }],
  },
};
const catalog = {
  get: ({ kind, id }: { kind: string; id: string }) => {
    const entity = entities[`${kind}:${id}`];
    return entity === undefined ? undefined : { entity };
  },
  release: undefined,
} as unknown as CatalogPort;

const card = (kind: Parameters<typeof entityCard>[1], id: string, levels = new Map()) =>
  entityCard(catalog, kind, id, levels);

describe("entity cards", () => {
  it("describes a base item with its properties, requirements and implicit lines", () => {
    const c = card("baseItem", "FixBow");
    expect(c).toMatchObject({
      kind: "item",
      item: {
        baseName: "Fixture Bow",
        baseProperties: { "weapon.PhysicalMin": 3, "weapon.PhysicalMax": 9 },
        requirements: { level: 7, attributes: { fix_dex: 11 } },
        icon: "assets/items/Fixture_Bow.png",
        implicits: [{ modId: "FixImplicit", text: "Fixture line one\nFixture line two" }],
        explicits: [],
      },
    });
  });

  it("gives a unique its lines and the base's properties but not the base's requirements", () => {
    const c = card("uniqueItem", "FixUnique");
    expect(c?.kind).toBe("item");
    if (c?.kind !== "item") return;
    expect(c.item.name).toBe("Fixture Unique");
    expect(c.item.explicits).toEqual([{ text: "Fixture unique line" }]);
    expect(c.item.baseProperties).toEqual({ "weapon.PhysicalMin": 3, "weapon.PhysicalMax": 9 });
    expect(c.item.requirements).toBeUndefined();
  });

  it("shows a gem at the level the guide plans and counts stats without text", () => {
    expect(card("gem", "FixGem", new Map([["FixGem", 5]]))).toMatchObject({
      kind: "gem",
      level: 5,
      levelFromGuide: true,
      requirements: { level: 12, attributes: { fix_dex: 20 } },
      lines: [],
      untranslated: 2,
    });
  });

  it("falls back to the first level, marked as such, when the plan sets none or an unknown one", () => {
    for (const levels of [new Map(), new Map([["FixGem", 3]])]) {
      expect(card("gem", "FixGem", levels)).toMatchObject({ level: 1, levelFromGuide: false });
    }
  });

  it("describes passive nodes with their ascendancy and PoB node id", () => {
    expect(card("passiveNode", "FixNode")).toEqual({
      kind: "passiveNode",
      name: "Fixture Notable",
      nodeKind: "notable",
      lines: ["Fixture node line"],
      ascendancyName: "Fixture Ascendancy",
      pobNodeId: 42,
    });
  });

  it("splits mod text into lines and counts a mod without text as untranslated", () => {
    expect(card("mod", "FixImplicit")).toMatchObject({
      lines: ["Fixture line one", "Fixture line two"],
      untranslated: 0,
      requiredLevel: 2,
    });
    expect(card("mod", "FixNoText")).toMatchObject({ lines: [], untranslated: 1, tier: 3 });
  });

  it("lists only an ascendancy's notables and names its class", () => {
    expect(card("ascendancy", "FixAsc")).toEqual({
      kind: "ascendancy",
      name: "Fixture Ascendancy",
      className: "Fixture Class",
      notables: ["Fixture Notable"],
    });
  });

  it("gives a crafting action the image of its item", () => {
    expect(card("craftingAction", "FixOrb")).toEqual({
      kind: "craftingAction",
      name: "Fixture Orb",
      actionKind: "fixture_currency",
      icon: "assets/items/Fixture_Bow.png",
    });
  });

  it("makes no card for what the catalog does not have", () => {
    expect(card("gem", "Missing")).toBeUndefined();
    expect(card("uniqueItem", "Missing")).toBeUndefined();
    expect(card("statTranslation", "FixImplicit")).toBeUndefined();
  });
});
