import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  Ascendancy,
  BaseItem,
  Gem,
  CatalogDiff,
  CatalogManifest,
  CatalogShard,
  DataRelease,
  Mod,
  PassiveGroup,
  PassiveNode,
  StatRange,
  UniqueModLine,
  StatTranslation,
} from "../src/index.js";
import { without } from "./helpers.js";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/catalog-release.json", import.meta.url), "utf8"),
) as { manifest: unknown; shards: unknown[]; diff: unknown };

const validRelease = (fixture.manifest as { release: Record<string, unknown> }).release;

describe("catalog fixture release", () => {
  it("manifest, shards and diff validate", () => {
    expect(CatalogManifest.safeParse(fixture.manifest).error).toBeUndefined();
    for (const shard of fixture.shards) {
      expect(CatalogShard.safeParse(shard).error).toBeUndefined();
    }
    expect(CatalogDiff.safeParse(fixture.diff).error).toBeUndefined();
  });

  it("shard entities are typed by kind", () => {
    const shard = CatalogShard.parse(fixture.shards[1]);
    if (shard.kind !== "mod") throw new Error("expected mod shard");
    expect(shard.entities[0]?.tags).toEqual([]); // default applied
  });

  it("a shard with an entity of the wrong kind is rejected", () => {
    const [baseShard, modShard] = fixture.shards as [
      { entities: unknown[] },
      { entities: unknown[] },
    ];
    const mixed = { ...baseShard, entities: modShard.entities };
    expect(CatalogShard.safeParse(mixed).success).toBe(false);
  });
});

describe("DataRelease progression facts", () => {
  const facts = {
    maxCharacterLevel: { value: 50, origin: "game-data" },
    passivePoints: {
      mainTree: { perLevel: 1, fromLevel: 2, origin: "pob-code" },
      weaponSetByAct: {
        acts: [
          { act: 1, areaLevel: 5, points: 2 },
          { act: 2, areaLevel: 9, points: 2 },
        ],
        origin: "pob-data",
      },
    },
  };

  it("accepts a release without the facts (older pipelines)", () => {
    expect(DataRelease.safeParse(validRelease).success).toBe(true);
  });

  it("accepts the facts with their origin", () => {
    expect(DataRelease.safeParse({ ...validRelease, ...facts }).success).toBe(true);
  });

  it("rejects a zero level or zero points instead of treating them as data", () => {
    expect(
      DataRelease.safeParse({
        ...validRelease,
        maxCharacterLevel: { value: 0, origin: "game-data" },
      }).success,
    ).toBe(false);
    const zero = {
      ...facts.passivePoints,
      mainTree: { ...facts.passivePoints.mainTree, perLevel: 0 },
    };
    expect(DataRelease.safeParse({ ...validRelease, passivePoints: zero }).success).toBe(false);
  });

  it("accepts ascendancy points and rejects zero main points or an unknown origin", () => {
    const asc = { points: 8, secondaryPoints: 8, origin: "pob-code" };
    const withAsc = { ...validRelease, passivePoints: { ...facts.passivePoints, ascendancy: asc } };
    expect(DataRelease.safeParse(withAsc).success).toBe(true);
    for (const bad of [
      { ...asc, points: 0 },
      { ...asc, secondaryPoints: -1 },
      { ...asc, origin: "memory" },
    ])
      expect(
        DataRelease.safeParse({
          ...validRelease,
          passivePoints: { ...facts.passivePoints, ascendancy: bad },
        }).success,
      ).toBe(false);
  });

  it("rejects an unknown origin, duplicate acts and a start level above the maximum", () => {
    expect(
      DataRelease.safeParse({ ...validRelease, maxCharacterLevel: { value: 50, origin: "memory" } })
        .success,
    ).toBe(false);
    const dup = {
      ...facts.passivePoints,
      weaponSetByAct: {
        ...facts.passivePoints.weaponSetByAct,
        acts: [
          { act: 1, areaLevel: 5, points: 2 },
          { act: 1, areaLevel: 6, points: 2 },
        ],
      },
    };
    expect(DataRelease.safeParse({ ...validRelease, ...facts, passivePoints: dup }).success).toBe(
      false,
    );
    const late = {
      ...facts.passivePoints,
      mainTree: { ...facts.passivePoints.mainTree, fromLevel: 60 },
    };
    const r = DataRelease.safeParse({ ...validRelease, ...facts, passivePoints: late });
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain(
      "passivePoints.mainTree.fromLevel",
    );
  });
});

describe("DataRelease item slots", () => {
  const head = { id: "Fake Head", order: 1, label: "Fake Head", itemClasses: ["Fake Helm"] };
  const hand = {
    id: "Fake Hand",
    order: 2,
    label: "Fake Hand",
    weaponSet: 1,
    itemClasses: ["Fake Blade", "Fake Wand"],
    dependsOnSlot: "Fake Main",
    optional: true,
  };
  const slots = { origin: "pob-code", slots: [head, hand] };

  it("accepts release classifications and rejects duplicates and empty lists", () => {
    const ok = { origin: "pob-code", damageTypes: ["FakeA", "FakeB"], defenceLayers: ["FakeC"] };
    expect(DataRelease.safeParse({ ...validRelease, classifications: ok }).success).toBe(true);
    const dup = { ...ok, damageTypes: ["FakeA", "FakeA"] };
    expect(DataRelease.safeParse({ ...validRelease, classifications: dup }).success).toBe(false);
    const none = { ...ok, defenceLayers: [] };
    expect(DataRelease.safeParse({ ...validRelease, classifications: none }).success).toBe(false);
  });

  it("accepts slots with the item classes they take", () => {
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: slots }).success).toBe(true);
  });

  it("accepts a slot that takes only some bases of a class", () => {
    const flask = {
      id: "Fake Flask",
      order: 1,
      label: "F",
      itemClasses: [],
      partialBases: ["Fake Life Flask"],
    };
    expect(
      DataRelease.safeParse({ ...validRelease, itemSlots: { origin: "pob-code", slots: [flask] } })
        .success,
    ).toBe(true);
  });

  it("rejects duplicate slots, slots that take nothing and a bad weapon set", () => {
    const dup = { ...slots, slots: [head, head] };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: dup }).success).toBe(false);
    const none = { ...slots, slots: [{ ...head, itemClasses: [] }] };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: none }).success).toBe(false);
    const set4 = { ...slots, slots: [{ ...hand, weaponSet: 4 }] };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: set4 }).success).toBe(false);
  });

  it("accepts a third weapon set", () => {
    const set3 = { ...slots, slots: [{ ...hand, weaponSet: 3 }] };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: set3 }).success).toBe(true);
  });

  it("accepts a game id per slot, rejects a duplicate one", () => {
    const ok = {
      ...slots,
      slots: [
        { ...head, gameId: "Fantasy1" },
        { ...hand, gameId: "Fantasy2" },
      ],
    };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: ok }).success).toBe(true);
    const dup = {
      ...slots,
      slots: [
        { ...head, gameId: "Fantasy1" },
        { ...hand, gameId: "Fantasy1" },
      ],
    };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: dup }).success).toBe(false);
    const empty = { ...slots, slots: [{ ...head, gameId: "" }] };
    expect(DataRelease.safeParse({ ...validRelease, itemSlots: empty }).success).toBe(false);
  });

  it("accepts rarities with affix limits, rejects duplicates", () => {
    const rarities = {
      origin: "pob-code",
      rarities: [
        { id: "plain", name: "Plain" },
        { id: "fine", name: "Fine", maxAffixes: { left: 1, right: 1 } },
      ],
    };
    expect(DataRelease.safeParse({ ...validRelease, rarities }).success).toBe(true);
    const dup = { ...rarities, rarities: [rarities.rarities[0], rarities.rarities[0]] };
    expect(DataRelease.safeParse({ ...validRelease, rarities: dup }).success).toBe(false);
    const none = { ...rarities, rarities: [] };
    expect(DataRelease.safeParse({ ...validRelease, rarities: none }).success).toBe(false);
  });

  it("accepts affix limits per item class", () => {
    const withClass = {
      origin: "pob-code",
      rarities: [
        {
          id: "fine",
          name: "Fine",
          maxAffixes: { left: 3, right: 3 },
          maxAffixesByItemClass: { Gem: { left: 2, right: 2 } },
        },
      ],
    };
    expect(DataRelease.safeParse({ ...validRelease, rarities: withClass }).success).toBe(true);
    const bad = JSON.parse(JSON.stringify(withClass));
    bad.rarities[0].maxAffixesByItemClass.Gem.left = -1;
    expect(DataRelease.safeParse({ ...validRelease, rarities: bad }).success).toBe(false);
  });

  it("accepts the origin of the game ids", () => {
    expect(
      DataRelease.safeParse({ ...validRelease, gameIds: { origin: "game-data" } }).success,
    ).toBe(true);
    expect(DataRelease.safeParse({ ...validRelease, gameIds: { origin: "guess" } }).success).toBe(
      false,
    );
  });
});

describe("DataRelease", () => {
  it("rejects a gameVersion that does not match the id", () => {
    const r = DataRelease.safeParse({ ...validRelease, gameVersion: "9.8.6" });
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("gameVersion");
  });

  it("rejects a revision that does not match the id", () => {
    const r = DataRelease.safeParse({ ...validRelease, pipelineRevision: 4 });
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("pipelineRevision");
  });

  it("rejects a diff without previous release", () => {
    expect(DataRelease.safeParse(without(validRelease, "previousReleaseId")).success).toBe(false);
  });

  it("reports an invalid id as issue instead of throwing", () => {
    const r = DataRelease.safeParse({ ...validRelease, id: "bogus" });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("id");
  });

  it("rejects diff paths that escape the release", () => {
    expect(DataRelease.safeParse({ ...validRelease, diffPath: "../x.json" }).success).toBe(false);
  });

  it("rejects malformed source hashes", () => {
    const r = DataRelease.safeParse({ ...validRelease, sourceHashes: { x: "abc" } });
    expect(r.success).toBe(false);
  });
});

describe("CatalogManifest", () => {
  it("rejects duplicate shard kinds", () => {
    const m = fixture.manifest as { shards: unknown[] };
    const dup = { ...m, shards: [m.shards[0], m.shards[0]] };
    expect(CatalogManifest.safeParse(dup).success).toBe(false);
  });
});

describe("entities", () => {
  const base = (fixture.shards[0] as { entities: Record<string, unknown>[] }).entities[0];

  it("strip unknown fields so older apps can read newer releases", () => {
    const parsed = BaseItem.parse({ ...base, futureField: true });
    expect(parsed).not.toHaveProperty("futureField");
  });

  it("reject icon paths that escape the release", () => {
    expect(BaseItem.safeParse({ ...base, icon: "../secret.png" }).success).toBe(false);
    expect(BaseItem.safeParse({ ...base, icon: "/abs.png" }).success).toBe(false);
  });

  it("property ranges require min <= max", () => {
    const props = { fixture_range: { min: 3, max: 1 } };
    expect(BaseItem.safeParse({ ...base, properties: props }).success).toBe(false);
  });

  it("StatTranslation needs one condition per stat", () => {
    const t = {
      id: "fixture_translation",
      statIds: ["fixture_stat_a", "fixture_stat_b"],
      lang: "en",
      variants: [{ conditions: [{}], template: "Fixture {0} {1}" }],
    };
    expect(StatTranslation.safeParse(t).success).toBe(false);
    const ok = { ...t, variants: [{ conditions: [{}, {}], template: "Fixture {0} {1}" }] };
    expect(StatTranslation.safeParse(ok).success).toBe(true);
  });

  it("mods need at least one domain and keep unresolved lines visible", () => {
    const mod = (fixture.shards[1] as { entities: Record<string, unknown>[] }).entities[0];
    expect(Mod.safeParse({ ...mod, domains: [] }).success).toBe(false);
    const withUnresolved = {
      ...mod,
      unresolved: [{ text: "Fixture unresolved line", reason: "ambiguous" }],
    };
    expect(Mod.parse(withUnresolved).unresolved).toHaveLength(1);
    const badReason = { ...mod, unresolved: [{ text: "x", reason: "guessed" }] };
    expect(Mod.safeParse(badReason).success).toBe(false);
  });

  it("unresolved defaults to [] and also exists on unique mod lines", () => {
    const mod = (fixture.shards[1] as { entities: Record<string, unknown>[] }).entities[0];
    expect(Mod.parse(mod).unresolved).toEqual([]);
    const line = { stats: [], unresolved: [{ text: "Fixture line", reason: "lossy" }] };
    expect(UniqueModLine.parse(line).unresolved).toHaveLength(1);
    const bad = { stats: [], unresolved: [{ text: "Fixture line", reason: "guessed" }] };
    expect(UniqueModLine.safeParse(bad).success).toBe(false);
  });

  it("a unique mod line may name the passive node it allocates", () => {
    const line = { stats: [], text: "Allocates Fixture Node", allocatesNodeId: "4711" };
    expect(UniqueModLine.parse(line).allocatesNodeId).toBe("4711");
    expect(UniqueModLine.parse({ stats: [] }).allocatesNodeId).toBeUndefined();
    expect(UniqueModLine.safeParse({ stats: [], allocatesNodeId: "" }).success).toBe(false);
  });

  it("a unique mod line may name the gem of the skill it grants", () => {
    const line = { stats: [], text: "Grants Skill: Fixture Skill", grantsGemId: "Fixture/Gem" };
    expect(UniqueModLine.parse(line).grantsGemId).toBe("Fixture/Gem");
    expect(UniqueModLine.parse({ stats: [] }).grantsGemId).toBeUndefined();
    expect(UniqueModLine.safeParse({ stats: [], grantsGemId: "" }).success).toBe(false);
  });

  it("passive nodes default to no unresolved lines and accept some", () => {
    const node = {
      id: "1",
      name: "Fixture Node",
      kind: "small",
      stats: [],
      position: { groupId: "1", orbit: 0, orbitIndex: 0 },
      connections: [],
    };
    expect(PassiveNode.parse(node).unresolved).toEqual([]);
    const withLine = { ...node, unresolved: [{ text: "Fixture line", reason: "hidden" }] };
    expect(PassiveNode.parse(withLine).unresolved).toHaveLength(1);
    expect(
      PassiveNode.safeParse({ ...node, unresolved: [{ text: "x", reason: "guessed" }] }).success,
    ).toBe(false);
  });

  it("passive nodes may carry a game id, never an empty one", () => {
    const node = {
      id: "passive.fixture",
      name: "Fixture node",
      kind: "small",
      stats: [],
      position: { groupId: "1", orbit: 0, orbitIndex: 0 },
      connections: [],
    };
    expect(PassiveNode.parse({ ...node, gameId: "fixture1" }).gameId).toBe("fixture1");
    expect(PassiveNode.parse(node).gameId).toBeUndefined();
    expect(PassiveNode.safeParse({ ...node, gameId: "" }).success).toBe(false);
  });

  it("passive nodes may name the nodes that unlock them, at least one", () => {
    const node = {
      id: "passive.fixture",
      name: "Fixture node",
      kind: "small",
      stats: [],
      position: { groupId: "1", orbit: 0, orbitIndex: 0 },
      connections: [],
    };
    const unlockedBy = { ascendancyId: "Asc1", nodeIds: ["passive.unlock"] };
    expect(PassiveNode.parse({ ...node, unlockedBy }).unlockedBy).toEqual(unlockedBy);
    expect(PassiveNode.parse(node).unlockedBy).toBeUndefined();
    expect(
      PassiveNode.safeParse({ ...node, unlockedBy: { ...unlockedBy, nodeIds: [] } }).success,
    ).toBe(false);
  });

  it("ascendancy point unlocks may be absent", () => {
    const asc = {
      id: "fixture_asc",
      name: "Fixture Ascendancy",
      classId: "fixture_class",
      nodeIds: ["fixture_node_1"],
    };
    expect(Ascendancy.safeParse(asc).error).toBeUndefined();
  });

  it("passive nodes carry an optional point and arcs defaulting to []", () => {
    const node = {
      id: "1",
      name: "Made-up Node",
      kind: "small",
      stats: [],
      position: { groupId: "g1", orbit: 0, orbitIndex: 0 },
      connections: ["2"],
    };
    const parsed = PassiveNode.parse(node);
    expect(parsed.arcs).toEqual([]);
    expect(parsed.position).not.toHaveProperty("point");
    const withGeometry = PassiveNode.parse({
      ...node,
      position: { ...node.position, point: { x: -1.5, y: 2 } },
      arcs: [{ to: "2", center: { x: 0, y: 5 }, radius: 10 }],
    });
    expect(withGeometry.position.point).toEqual({ x: -1.5, y: 2 });
    expect(
      PassiveNode.safeParse({ ...node, arcs: [{ to: "2", center: { x: 0, y: 0 }, radius: 0 }] })
        .success,
    ).toBe(false);
    expect(PassiveNode.safeParse({ ...node, arcs: [{ to: "2", radius: 5 }] }).success).toBe(false);
  });

  it("passive groups need a centre and non-negative orbit radii", () => {
    const group = { id: "g1", center: { x: 0, y: 0 }, orbitRadii: [0, 10] };
    expect(PassiveGroup.parse(group)).toEqual(group);
    expect(PassiveGroup.safeParse({ ...group, orbitRadii: [-1] }).success).toBe(false);
    expect(PassiveGroup.safeParse({ id: "g1", orbitRadii: [] }).success).toBe(false);
  });

  it("drop level may be absent instead of guessed", () => {
    expect(BaseItem.safeParse(without(base ?? {}, "dropLevel")).success).toBe(true);
  });

  it("StatRange requires min <= max", () => {
    expect(StatRange.safeParse({ statId: "s", min: 2, max: 1 }).success).toBe(false);
    expect(StatRange.safeParse({ statId: "s", min: 1, max: 1 }).success).toBe(true);
  });
});

describe("CatalogDiff", () => {
  it("rejects field paths that are not JSON pointers", () => {
    const d = structuredClone(fixture.diff) as {
      kinds: { mod: { changed: { fields: { path: string }[] }[] } };
    };
    const field = d.kinds.mod.changed[0]?.fields[0];
    if (!field) throw new Error("fixture changed");
    field.path = "stats.0.max";
    expect(CatalogDiff.safeParse(d).success).toBe(false);
  });

  it("rejects a diff of a release against itself", () => {
    const d = { ...(fixture.diff as object), to: "poe2-9.8.7+r2" };
    expect(CatalogDiff.safeParse(d).success).toBe(false);
  });

  it("rejects unknown entity kinds", () => {
    const d = {
      ...(fixture.diff as object),
      kinds: { weapon: { added: [], removed: [], changed: [] } },
    };
    expect(CatalogDiff.safeParse(d).success).toBe(false);
  });
});

describe("Gem texts", () => {
  // Fantasy fixture: shape only, no game data.
  const gem = {
    id: "Fixture/Gem",
    name: "Fixture Gem",
    kind: "fixture_kind",
    tags: [],
    levels: [{ level: 1, requirements: { attributes: {} }, stats: {} }],
  };

  it("reads a release without texts: no description, empty stat set texts", () => {
    const parsed = Gem.parse(gem);
    expect(parsed.description).toBeUndefined();
    expect(parsed.levels[0]?.statSetTexts).toEqual([]);
  });

  it("keeps the description and the texts of each stat set, with or without a label", () => {
    const texts = [{ label: "Fixture Part", lines: ["Fixture line"] }, { lines: [] }];
    const parsed = Gem.parse({
      ...gem,
      description: "Fixture description",
      levels: [{ ...gem.levels[0], statSetTexts: texts }],
    });
    expect(parsed.description).toBe("Fixture description");
    expect(parsed.levels[0]?.statSetTexts).toEqual(texts);
  });

  it("rejects empty texts instead of carrying them as data", () => {
    expect(Gem.safeParse({ ...gem, description: "" }).success).toBe(false);
    const emptyLine = [{ lines: [""] }];
    expect(
      Gem.safeParse({ ...gem, levels: [{ ...gem.levels[0], statSetTexts: emptyLine }] }).success,
    ).toBe(false);
  });
});
