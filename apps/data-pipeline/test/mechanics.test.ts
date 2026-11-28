import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  buildMechanicsIndex,
  containsTokens,
  loadMechanicsConfig,
  nameTokens,
  type MechanicsInput,
} from "../src/normalize/mechanics.ts";
import type { Json } from "../src/json.ts";

// Fantasy entities and modifier names: the test checks the mapping, not game facts.
const CONFIG = resolve(import.meta.dirname, "../../../config/data-pipeline/mechanics.json");

const mod = (name: string, type: string, sign?: string, tags: Json[] = [], extra: Json = {}) => ({
  name,
  type,
  ...(sign === undefined ? {} : { sign }),
  flags: {},
  keywordFlags: {},
  tags,
  ...(extra as Record<string, Json>),
});

async function input(over: Partial<MechanicsInput["raw"]> = {}): Promise<MechanicsInput> {
  const { config } = await loadMechanicsConfig(CONFIG);
  return {
    releaseId: "poe2-0.1+r1",
    pobVersion: "0.1.0",
    config,
    catalog: {
      uniqueItem: [{ id: "Glass Idol, Plain Ring" }, { id: "Mirror Coat, Plain Vest" }],
      passiveNode: [
        { id: "100", name: "Quiet Mind" },
        { id: "200", name: "Iron Oath", kind: "keystone" },
      ],
      mod: [
        { id: "AffixA1", generationType: "Prefix" },
        { id: "AffixA2", generationType: "Suffix" },
        { id: "AffixA3", generationType: "Prefix" },
        { id: "AffixUnique", generationType: "Unique" },
      ],
      gem: [{ id: "Metadata/Gem/Spark", name: "Spark Gem" }],
    },
    raw: {
      // PoB's gem table key differs from the catalog id (gameId)
      gems: {
        SparkTableKey: { grantedEffectId: "SparkEffect", gameId: "Metadata/Gem/Spark" },
        StrayTableKey: { grantedEffectId: "StrayEffect", gameId: "Metadata/Gem/NotInCatalog" },
      },
      uniqueModifiers: {
        "Glass Idol, Plain Ring": {
          lines: [
            {
              line: 0,
              text: "-(10-5)% to Glow Resistance",
              mods: [mod("GlowResist", "BASE", "negative")],
            },
            {
              line: 1,
              text: "Grants Iron Oath",
              mods: [mod("Keystone", "LIST", undefined, [], { list: { name: "Iron Oath" } })],
            },
          ],
        },
        "Mirror Coat, Plain Vest": {
          lines: [
            {
              line: 0,
              text: "Enemies share your Glow Resistance",
              mods: [
                mod("EnemyGlowResistEqualToYours", "FLAG", undefined, [
                  { type: "Condition", var: "Near" },
                ]),
              ],
            },
            { line: 1, text: "Something PoB cannot read", extra: "Something PoB cannot read" },
            {
              line: 2,
              text: "Damage per Shard",
              mods: [
                mod("Damage", "INC", "positive", [
                  { type: "Multiplier", var: "Shard" },
                  { type: "Global" },
                ]),
              ],
              extra: "partly",
            },
          ],
        },
      },
      passiveModifiers: {
        "100": {
          lines: [
            {
              line: 0,
              text: "You are Calm",
              mods: [mod("Condition:Calm", "FLAG")],
            },
          ],
        },
        "200": {
          lines: [
            {
              line: 0,
              text: "More damage while Calm, with Spark",
              mods: [
                mod("Damage", "MORE", "positive", [
                  { type: "Condition", var: "Calm" },
                  { type: "SkillId", skillId: "SparkEffect" },
                  { type: "BrandNewTag" },
                ]),
              ],
            },
          ],
        },
      },
      modModifiers: {
        AffixA1: {
          lines: [
            { line: 0, text: "+5% Glow Resistance", mods: [mod("GlowResist", "BASE", "positive")] },
          ],
        },
        AffixA2: {
          lines: [
            { line: 0, text: "+6% Glow Resistance", mods: [mod("GlowResist", "BASE", "positive")] },
          ],
        },
        AffixA3: {
          lines: [
            { line: 0, text: "+7% Glow Resistance", mods: [mod("GlowResist", "BASE", "positive")] },
          ],
        },
        AffixUnique: {
          lines: [
            { line: 0, text: "-9% Glow Resistance", mods: [mod("GlowResist", "BASE", "negative")] },
          ],
        },
        Orphan: { lines: [{ line: 0, text: "x", mods: [mod("Life", "BASE", "positive")] }] },
      },
      ...over,
    },
  };
}

describe("name tokens", () => {
  it("splits PoB modifier names and finds whole-token runs", () => {
    expect(nameTokens("EnemyGlowResistEqualToYours")).toEqual([
      "Enemy",
      "Glow",
      "Resist",
      "Equal",
      "To",
      "Yours",
    ]);
    expect(
      containsTokens(nameTokens("EnemyGlowResistEqualToYours"), nameTokens("GlowResist")),
    ).toBe(true);
    expect(containsTokens(nameTokens("GlowResistance"), nameTokens("GlowResist"))).toBe(false);
    expect(containsTokens(nameTokens("GlowResist"), nameTokens("GlowResist"))).toBe(false);
  });
});

describe("mechanics index", () => {
  it("turns modifiers into facets with signs, never values", async () => {
    const { index } = buildMechanicsIndex(await input());
    const ring = index.entities.find((e) => e.ref.id === "Glass Idol, Plain Ring");
    expect(ring?.lines[0]?.facets).toEqual([
      {
        relation: "effect",
        key: "mod:GlowResist",
        modifier: 0,
        polarity: "negative",
        pobModType: "BASE",
      },
    ]);
    expect(JSON.stringify(index)).not.toMatch(/"value"/);
  });

  it("resolves keystone and skill names to catalog ids", async () => {
    const { index } = buildMechanicsIndex(await input());
    const ring = index.entities.find((e) => e.ref.id === "Glass Idol, Plain Ring");
    expect(ring?.lines[1]?.facets[0]).toMatchObject({
      relation: "grants",
      key: "keystone:Iron Oath",
      entity: { kind: "passiveNode", id: "200" },
    });
    const node = index.entities.find((e) => e.ref.id === "200");
    expect(node?.lines[0]?.facets).toContainEqual({
      relation: "requires",
      key: "skill:SparkEffect",
      modifier: 0,
      entity: { kind: "gem", id: "Metadata/Gem/Spark" },
    });
    expect(index.keys.find((k) => k.key === "keystone:Iron Oath")?.entity).toEqual({
      kind: "passiveNode",
      id: "200",
    });
  });

  it("links granted and required conditions through the same key", async () => {
    const { index } = buildMechanicsIndex(await input());
    const facets = index.entities.flatMap((e) => e.lines.flatMap((l) => l.facets));
    expect(facets).toContainEqual({
      relation: "grants",
      key: "condition:Calm",
      modifier: 0,
      pobModType: "FLAG",
    });
    expect(facets).toContainEqual({ relation: "requires", key: "condition:Calm", modifier: 0 });
    expect(facets).toContainEqual({ relation: "scalesWith", key: "multiplier:Shard", modifier: 0 });
  });

  it("marks support and keeps PoB's unparsed rest", async () => {
    const { index, summary } = buildMechanicsIndex(await input());
    const coat = index.entities.find((e) => e.ref.id === "Mirror Coat, Plain Vest");
    expect(coat?.lines.map((l) => l.support)).toEqual(["full", "none", "partial"]);
    expect(coat?.lines[1]?.facets).toEqual([]);
    expect(coat?.lines[2]?.unparsed).toBe("partly");
    expect(summary.lines).toEqual({ full: 9, partial: 1, none: 1 });
  });

  it("adds a mentions facet when a rule modifier names another effect key", async () => {
    const { index } = buildMechanicsIndex(await input());
    const coat = index.entities.find((e) => e.ref.id === "Mirror Coat, Plain Vest");
    expect(coat?.lines[0]?.facets).toContainEqual({
      relation: "mentions",
      key: "mod:GlowResist",
      modifier: 0,
    });
  });

  it("moves wrapped enemy modifiers to enemy keys so granted and required conditions meet", async () => {
    const base = await input();
    const wrapped = (inner: Json) =>
      mod("EnemyModifier", "LIST", undefined, [], { list: { mod: inner } });
    const passiveModifiers = {
      ...base.raw.passiveModifiers,
      "100": {
        lines: [
          {
            line: 0,
            text: "Nearby enemies are Dazzled",
            mods: [wrapped(mod("Condition:Dazzled", "FLAG"))],
          },
          {
            line: 1,
            text: "Nearby enemies take more Glow",
            mods: [wrapped(mod("GlowResist", "BASE", "negative"))],
          },
          {
            line: 2,
            text: "Minion Glow",
            mods: [
              mod("MinionModifier", "LIST", undefined, [], {
                list: { mod: mod("GlowResist", "BASE", "positive") },
              }),
            ],
          },
        ],
      },
    };
    const { index, warnings } = buildMechanicsIndex({
      ...base,
      raw: { ...base.raw, passiveModifiers },
    });
    const node = index.entities.find((e) => e.ref.id === "100");
    expect(node?.lines[0]?.facets).toEqual([
      { relation: "grants", key: "enemyCondition:Dazzled", modifier: 0, pobModType: "FLAG" },
    ]);
    expect(node?.lines[1]?.facets).toEqual([
      {
        relation: "effect",
        key: "mod:Enemy/GlowResist",
        modifier: 0,
        polarity: "negative",
        pobModType: "BASE",
      },
    ]);
    expect(node?.lines[2]?.facets[0]?.key).toBe("mod:Minion/GlowResist");
    expect(warnings.some((w) => w.id.includes("wraps a modifier"))).toBe(false);
  });

  it("names negated and upper-bound requirements apart and reports unknown switches", async () => {
    const base = await input();
    const passiveModifiers = {
      ...base.raw.passiveModifiers,
      "100": {
        lines: [
          {
            line: 0,
            text: "Damage while not Calm",
            mods: [
              mod("Damage", "INC", "positive", [
                { type: "Condition", var: "Calm", neg: true },
                { type: "SkillId", skillId: "SparkEffect", neg: true },
                { type: "MultiplierThreshold", var: "Shard", upper: true },
                { type: "Condition", var: "Glowing", brandNewSwitch: true },
              ]),
            ],
          },
        ],
      },
    };
    const { index, warnings } = buildMechanicsIndex({
      ...base,
      raw: { ...base.raw, passiveModifiers },
    });
    const facets = index.entities.find((e) => e.ref.id === "100")?.lines[0]?.facets ?? [];
    expect(facets).toContainEqual({ relation: "requires", key: "condition:Not/Calm", modifier: 0 });
    expect(facets).toContainEqual({
      relation: "requires",
      key: "skill:Not/SparkEffect",
      modifier: 0,
    });
    expect(facets).toContainEqual({
      relation: "requires",
      key: "multiplier:AtMost/Shard",
      modifier: 0,
    });
    expect(facets.some((f) => f.key === "condition:Calm")).toBe(false);
    expect(warnings.some((w) => w.id.includes("unknown switch brandNewSwitch"))).toBe(true);
  });

  it("keeps a roll range that crosses zero as mixed, and never as a drawback", async () => {
    const base = await input();
    const modModifiers = {
      ...base.raw.modModifiers,
      AffixA3: {
        lines: [
          { line: 0, text: "(-7-7)% Glow Resistance", mods: [mod("GlowResist", "BASE", "mixed")] },
        ],
      },
    };
    const { index } = buildMechanicsIndex({ ...base, raw: { ...base.raw, modModifiers } });
    const affix = index.entities.find((e) => e.ref.id === "AffixA3");
    expect(affix?.lines[0]?.facets[0]?.polarity).toBe("mixed");
    // two positive votes of three are below the share: no usual sign any more
    expect(index.keys.find((k) => k.key === "mod:GlowResist")?.usualPolarity).toBeUndefined();
  });

  it("derives the usual sign from rollable affixes only", async () => {
    const { index } = buildMechanicsIndex(await input());
    expect(index.keys.find((k) => k.key === "mod:GlowResist")?.usualPolarity).toBe("positive");
    expect(index.keys.find((k) => k.key === "mod:Damage")?.usualPolarity).toBeUndefined();
  });

  it("reports unknown tags, unknown entities and parser failures instead of dropping them", async () => {
    const base = await input();
    const raw = {
      ...base.raw,
      modModifiers: {
        ...base.raw.modModifiers,
        AffixA1: { lines: [{ line: 0, text: "+5% Glow", parseError: "boom" }] },
      },
    };
    const { index, warnings, summary } = buildMechanicsIndex({ ...base, raw });
    expect(summary.unknownTags).toEqual({ BrandNewTag: 1 });
    expect(warnings).toContainEqual({
      kind: "mechanics",
      id: "modifiers for an entity the catalog does not have",
      message: "1x, e.g. mod Orphan",
    });
    expect(warnings.some((w) => w.id.includes("boom") && w.message.includes("AffixA1"))).toBe(true);
    const affix = index.entities.find((e) => e.ref.id === "AffixA1")?.lines[0];
    expect(affix?.support).toBe("none");
    expect(affix?.unparsed).toBe("parser error: boom");
    expect(summary.linesWithUnmappedParts).toBe(1);
  });

  it("does not resolve keystone names against ordinary passives", async () => {
    const base = await input();
    const passiveNode = [
      { id: "100", name: "Quiet Mind" },
      { id: "200", name: "Iron Oath", kind: "notable" },
    ];
    const { index, summary } = buildMechanicsIndex({
      ...base,
      catalog: { ...base.catalog, passiveNode },
    });
    const ring = index.entities.find((e) => e.ref.id === "Glass Idol, Plain Ring");
    expect(ring?.lines[1]?.facets[0]?.entity).toBeUndefined();
    expect(summary.unresolvedEntityNames).toBeGreaterThan(0);
  });

  it("counts catalog entities without lines and gates a hollow index", async () => {
    const base = await input();
    const uniqueItem = [
      ...base.catalog.uniqueItem,
      { id: "Unread A, Plain Ring" },
      { id: "Unread B, Plain Ring" },
      { id: "Unread C, Plain Ring" },
    ];
    const { summary, errors } = buildMechanicsIndex({
      ...base,
      catalog: { ...base.catalog, uniqueItem },
    });
    expect(summary.missing.uniqueItem).toBe(3);
    expect(errors.map((e) => e.id)).toContain("gate.minCoverage.uniqueItem");
    // the fixture's unknown tag alone is above the unmapped share of a real release
    expect(buildMechanicsIndex(base).errors.map((e) => e.id)).toEqual(["gate.maxUnmappedShare"]);
  });

  it("fails when a modifier kind is missing from the snapshot", async () => {
    const base = await input();
    const raw = Object.fromEntries(
      Object.entries(base.raw).filter(([kind]) => kind !== "modModifiers"),
    );
    expect(() => buildMechanicsIndex({ ...base, raw })).toThrow(/modModifiers/);
  });
});
