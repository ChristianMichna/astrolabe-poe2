import { describe, expect, it } from "vitest";
import { entityCard, type CardContext } from "../src/guides/entity-cards.js";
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
  "uniqueItem:FixVariants": {
    id: "FixVariants",
    name: "Fixture Variants",
    baseItemId: "FixBow",
    mods: [
      { stats: [], text: "Shared line" },
      { stats: [], text: "Old line", variantIds: ["old"] },
      { stats: [], text: "New line", variantIds: ["new"] },
    ],
    variants: [
      { id: "old", name: "Old Fixture" },
      { id: "new", name: "New Fixture" },
    ],
  },
  "baseItem:FixOrbItem": {
    id: "FixOrbItem",
    name: "Fixture Orb",
    itemClass: "fixture_currency_class",
    tags: [],
    requirements: {},
    implicitModIds: [],
    properties: {},
  },
  "baseItem:FixBroken": {
    id: "FixBroken",
    name: "Fixture Broken Base",
    itemClass: "fixture_class",
    tags: [],
    requirements: {},
    implicitModIds: ["MissingImplicit"],
    properties: {},
  },
  "gem:FixBrokenGem": { id: "FixBrokenGem", name: "Fixture Broken Gem" },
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
  "gem:FixTextGem": {
    id: "FixTextGem",
    name: "Fixture Text Gem",
    kind: "fixture_attack",
    tags: [],
    description: "Fixture description",
    levels: [
      {
        level: 1,
        requirements: { attributes: {} },
        stats: { a: 1 },
        statSetTexts: [
          { label: "Fixture Part A", lines: ["Fixture line A"] },
          { label: "Fixture Part B", lines: ["Fixture line B"] },
          { label: "Fixture Empty", lines: [] },
        ],
      },
      {
        level: 2,
        requirements: { attributes: {} },
        stats: { a: 2 },
        statSetTexts: [{ label: "Fixture Text Gem", lines: ["Fixture only line"] }],
      },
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

const context = (over: Partial<CardContext> = {}): CardContext => ({
  gemLevels: new Map(),
  uniqueVariants: new Map(),
  actionOfItem: () => undefined,
  unresolved: new Set(),
  ...over,
});
const card = (
  kind: Parameters<typeof entityCard>[1],
  id: string,
  levels: ReadonlyMap<string, number> = new Map(),
) => entityCard(catalog, kind, id, context({ gemLevels: levels }));

describe("entity cards", () => {
  it("describes a base item with its properties, requirements and implicit lines", () => {
    const c = card("baseItem", "FixBow");
    expect(c).toMatchObject({
      kind: "item",
      item: {
        baseName: "Fixture Bow",
        baseProperties: { "weapon.PhysicalMin": 3, "weapon.PhysicalMax": 9 },
        baseRequirements: { level: 7, attributes: { fix_dex: 11 } },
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
    expect(c.item.baseRequirements).toBeUndefined();
  });

  it("shows a gem at the level the guide plans and counts stats without text", () => {
    expect(card("gem", "FixGem", new Map([["FixGem", 5]]))).toMatchObject({
      kind: "gem",
      level: 5,
      levelFromGuide: true,
      requirements: { level: 12, attributes: { fix_dex: 20 } },
      statSets: [],
      untranslated: 2,
    });
  });

  it("takes the gem's description and the texts of its stat sets at the planned level", () => {
    expect(card("gem", "FixTextGem")).toMatchObject({
      description: "Fixture description",
      statSets: [
        { label: "Fixture Part A", lines: ["Fixture line A"] },
        { label: "Fixture Part B", lines: ["Fixture line B"] },
      ],
      untranslated: 0,
    });
    // a set named after the gem itself has no caption
    expect(card("gem", "FixTextGem", new Map([["FixTextGem", 2]]))).toMatchObject({
      statSets: [{ lines: ["Fixture only line"] }],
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

  it("lists an ascendancy's nodes with their kinds and names its class", () => {
    expect(card("ascendancy", "FixAsc")).toEqual({
      kind: "ascendancy",
      name: "Fixture Ascendancy",
      className: "Fixture Class",
      nodes: [
        { id: "FixNode", name: "Fixture Notable", nodeKind: "notable" },
        { id: "FixSmall", name: "Fixture Small", nodeKind: "small" },
      ],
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

  it("shows a unique's planned variant, or only the shared lines when none is chosen", () => {
    const planned = entityCard(
      catalog,
      "uniqueItem",
      "FixVariants",
      context({ uniqueVariants: new Map([["FixVariants", "new"]]) }),
    );
    expect(planned).toMatchObject({
      item: {
        variantName: "New Fixture",
        explicits: [{ text: "Shared line" }, { text: "New line" }],
      },
    });
    const mentioned = card("uniqueItem", "FixVariants");
    expect(mentioned).toMatchObject({
      item: { variantLinesOmitted: true, explicits: [{ text: "Shared line" }] },
    });
  });

  it("gives the item of a crafting action the action's card", () => {
    const c = entityCard(
      catalog,
      "baseItem",
      "FixOrbItem",
      context({ actionOfItem: (id) => (id === "FixOrbItem" ? "FixOrb" : undefined) }),
    );
    expect(c).toMatchObject({ kind: "craftingAction", name: "Fixture Orb" });
  });

  it("lists what a card needed but could not read as unresolved", () => {
    const ctx = context();
    expect(entityCard(catalog, "baseItem", "FixBroken", ctx)?.kind).toBe("item");
    expect(entityCard(catalog, "gem", "FixBrokenGem", ctx)).toBeUndefined();
    expect([...ctx.unresolved].sort()).toEqual(["gem:FixBrokenGem", "mod:MissingImplicit"]);
  });

  it("makes no card for what the catalog does not have", () => {
    expect(card("gem", "Missing")).toBeUndefined();
    expect(card("uniqueItem", "Missing")).toBeUndefined();
    expect(card("statTranslation", "FixImplicit")).toBeUndefined();
  });
});

describe("guide view hover cards", () => {
  it("gives every resolved entity of a guide a card under its name key, and only those", async () => {
    const { buildGuideView } = await import("../src/guides/guide-view.js");
    const { guide } = await import("./guide-fixture.js");
    const { PublishedGuide } = await import("@astrolabe/contracts/guide");
    const published = PublishedGuide.parse({
      ...guide,
      validation: { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true },
    });
    const gem = (id: string, name: string) => ({
      entity: {
        id,
        name,
        kind: "fixture_kind",
        tags: [],
        levels: [{ level: 5, requirements: { attributes: {} }, stats: { a: 1 } }],
      },
      name,
    });
    const known: Record<string, { entity: unknown; name: string }> = {
      "gem:Fixture/Gems/Main": gem("Fixture/Gems/Main", "Fixture Main"),
      "gem:Fixture/Gems/Support": gem("Fixture/Gems/Support", "Fixture Support"),
    };
    const guideCatalog = {
      dataReleaseId: published.metadata.dataReleaseId,
      get: ({ kind, id }: { kind: string; id: string }) => known[`${kind}:${id}`],
      list: () => [],
    } as unknown as CatalogPort;
    const view = await buildGuideView(published, guideCatalog, {
      getResult: () => Promise.resolve(undefined),
    } as never);
    expect(Object.keys(view.names).sort()).toEqual([
      "gem:Fixture/Gems/Main",
      "gem:Fixture/Gems/Support",
    ]);
    expect(Object.keys(view.entities).sort()).toEqual(Object.keys(view.names).sort());
    expect(view.entities["gem:Fixture/Gems/Main"]).toMatchObject({
      kind: "gem",
      level: 5,
      levelFromGuide: true,
    });
  });

  it("adds the cards of an ascendancy's nodes, so the ascendancy card can open them", async () => {
    const { buildGuideView } = await import("../src/guides/guide-view.js");
    const { guide } = await import("./guide-fixture.js");
    const { PublishedGuide } = await import("@astrolabe/contracts/guide");
    const published = PublishedGuide.parse({
      ...guide,
      validation: { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true },
    });
    const node = (id: string, name: string) => ({
      entity: {
        id,
        name,
        kind: "notable",
        stats: [{ text: `${name} line` }],
        position: { groupId: "g", orbit: 0, orbitIndex: 0 },
        connections: [],
      },
      name,
    });
    const known: Record<string, { entity: unknown; name: string }> = {
      "ascendancy:fixture_asc": {
        entity: {
          id: "fixture_asc",
          name: "Fixture Asc",
          classId: "fixture_class",
          nodeIds: ["FixA", "FixB"],
        },
        name: "Fixture Asc",
      },
      "passiveNode:FixA": node("FixA", "Fixture A"),
      "passiveNode:FixB": node("FixB", "Fixture B"),
    };
    const view = await buildGuideView(
      published,
      {
        dataReleaseId: published.metadata.dataReleaseId,
        get: ({ kind, id }: { kind: string; id: string }) => known[`${kind}:${id}`],
        list: () => [],
      } as unknown as CatalogPort,
      { getResult: () => Promise.resolve(undefined) } as never,
    );
    expect(view.entities["ascendancy:fixture_asc"]).toMatchObject({
      nodes: [{ id: "FixA" }, { id: "FixB" }],
    });
    expect(view.names["passiveNode:FixA"]).toBe("Fixture A");
    expect(view.entities["passiveNode:FixB"]).toMatchObject({
      kind: "passiveNode",
      lines: ["Fixture B line"],
    });
    expect(view.unresolved).not.toContain("passiveNode:FixA");
    expect(view.unresolved).not.toContain("passiveNode:FixB");
  });
});

describe("cards of an ascendancy's nodes", () => {
  const node = (id: string, name: string) => ({
    entity: {
      id,
      name,
      kind: "notable",
      stats: [{ text: `${name} line` }],
      position: { groupId: "g", orbit: 0, orbitIndex: 0 },
      connections: [],
    },
    name,
  });
  const ascendancy = {
    entity: {
      id: "fixture_asc",
      name: "Fixture Asc",
      classId: "fixture_class",
      nodeIds: ["FixA", "FixMissing", "FixBroken"],
    },
    name: "Fixture Asc",
  };
  const build = async (releaseId?: string) => {
    const { buildGuideView } = await import("../src/guides/guide-view.js");
    const { guide } = await import("./guide-fixture.js");
    const { PublishedGuide } = await import("@astrolabe/contracts/guide");
    const published = PublishedGuide.parse({
      ...guide,
      validation: { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true },
    });
    const known: Record<string, { entity: unknown; name: string }> = {
      "ascendancy:fixture_asc": ascendancy,
      "passiveNode:FixA": node("FixA", "Fixture A"),
      // a node the catalog lists under a name but cannot describe
      "passiveNode:FixBroken": { entity: { id: "FixBroken" }, name: "Fixture Broken" },
    };
    return buildGuideView(
      published,
      {
        dataReleaseId: releaseId ?? published.metadata.dataReleaseId,
        get: ({ kind, id }: { kind: string; id: string }) => known[`${kind}:${id}`],
        list: () => [],
      } as unknown as CatalogPort,
      { getResult: () => Promise.resolve(undefined) } as never,
    );
  };

  it("lists a node the catalog lacks or cannot describe as unresolved, and keeps the guide", async () => {
    const view = await build();
    expect(view.entities["passiveNode:FixA"]).toBeDefined();
    expect(view.entities["passiveNode:FixMissing"]).toBeUndefined();
    expect(view.entities["passiveNode:FixBroken"]).toBeUndefined();
    expect(view.names["passiveNode:FixMissing"]).toBeUndefined();
    expect(view.unresolved).toEqual(
      expect.arrayContaining(["passiveNode:FixMissing", "passiveNode:FixBroken"]),
    );
  });

  it("gives a guide of another data release no node cards", async () => {
    const view = await build("fixture-other-release");
    expect(Object.keys(view.entities).filter((k) => k.startsWith("passiveNode:"))).toEqual([]);
    expect(Object.keys(view.names).filter((k) => k.startsWith("passiveNode:"))).toEqual([]);
  });

  it("links only the nodes of an ascendancy card that carry an id", async () => {
    const { linkedRefs } = await import("../src/guides/entity-cards.js");
    expect(
      linkedRefs({
        kind: "ascendancy",
        name: "Fixture Asc",
        nodes: [
          { id: "FixA", name: "Fixture A", nodeKind: "notable" },
          { name: "Fixture Small", nodeKind: "small" },
        ],
      } as never),
    ).toEqual([{ kind: "passiveNode", id: "FixA" }]);
    expect(linkedRefs({ kind: "mod", text: "Fixture mod" } as never)).toEqual([]);
  });
});

describe("cards of game mechanics (keywords)", () => {
  // Fantasy fixture words, not game data.
  const keyword = (id: string, name: string, definition: string, forms: string[]) => ({
    kind: "keyword" as const,
    id,
    name,
    entity: { id, name, definition, forms },
  });
  const keywords = [
    keyword("glimmer", "Glimmer", "A Glimmered foe takes Fixture Burn.", ["Glimmer", "Glimmered"]),
    keyword("burn", "Fixture Burn", "Fixture Burn deals fixture damage.", [
      "Fixture Burn",
      "Shared",
    ]),
    keyword("unused", "Unused", "Never named.", ["Unused", "Shared"]),
  ];
  const build = async (releaseId?: string) => {
    const { buildGuideView } = await import("../src/guides/guide-view.js");
    const { guide } = await import("./guide-fixture.js");
    const { PublishedGuide } = await import("@astrolabe/contracts/guide");
    const published = PublishedGuide.parse({
      ...guide,
      validation: { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true },
    });
    const node = {
      entity: {
        id: "fixture_node_1",
        name: "Fixture Node",
        kind: "notable",
        stats: [{ text: "Hits make enemies Glimmered and Shared" }],
        position: { groupId: "g", orbit: 0, orbitIndex: 0 },
        connections: [],
      },
      name: "Fixture Node",
    };
    const known: Record<string, { entity: unknown; name: string }> = {
      "passiveNode:fixture_node_1": node,
      ...Object.fromEntries(keywords.map((k) => [`keyword:${k.id}`, k])),
    };
    return buildGuideView(
      published,
      {
        dataReleaseId: releaseId ?? published.metadata.dataReleaseId,
        get: ({ kind, id }: { kind: string; id: string }) => known[`${kind}:${id}`],
        list: (kind: string) => (kind === "keyword" ? keywords : []),
      } as unknown as CatalogPort,
      { getResult: () => Promise.resolve(undefined) } as never,
    );
  };

  it("adds the keywords the cards name, and those their definitions name", async () => {
    const view = await build();
    expect(view.entities["passiveNode:fixture_node_1"]).toBeDefined();
    expect(view.entities["keyword:glimmer"]).toEqual({
      kind: "keyword",
      name: "Glimmer",
      definition: "A Glimmered foe takes Fixture Burn.",
    });
    // named only in Glimmer's definition
    expect(view.names["keyword:burn"]).toBe("Fixture Burn");
    expect(view.entities["keyword:unused"]).toBeUndefined();
    expect(view.keywordForms).toEqual({
      Glimmer: "glimmer",
      Glimmered: "glimmer",
      "Fixture Burn": "burn",
    });
  });

  it("links a form two keywords share to neither", async () => {
    const view = await build();
    expect(view.keywordForms["Shared"]).toBeUndefined();
  });

  it("gives a guide of another data release no keyword cards", async () => {
    const view = await build("fixture-other-release");
    expect(view.keywordForms).toEqual({});
    expect(Object.keys(view.entities).filter((k) => k.startsWith("keyword:"))).toEqual([]);
  });

  it("reads the modifier lines of an item card, where a keyword can stand", async () => {
    const { cardTexts } = await import("../src/guides/entity-cards.js");
    expect(
      cardTexts({
        kind: "item",
        item: {
          kind: "crafted",
          baseName: "Fixture Base",
          itemClass: "Fixture",
          implicits: [{ text: "Implicit Glimmer line" }, {}],
          explicits: [{ modId: "m", text: "Explicit line" }],
        },
      } as never),
    ).toEqual(["Implicit Glimmer line", "Explicit line"]);
  });
});
