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
        { id: "200", name: "Iron Oath" },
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
      gems: { "Metadata/Gem/Spark": { grantedEffectId: "SparkEffect" } },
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
    expect(warnings.some((w) => w.id === "Orphan")).toBe(true);
    expect(warnings.some((w) => w.id === "AffixA1" && w.message.includes("boom"))).toBe(true);
    expect(index.entities.find((e) => e.ref.id === "AffixA1")?.lines[0]?.support).toBe("none");
  });

  it("fails when a modifier kind is missing from the snapshot", async () => {
    const base = await input();
    const raw = Object.fromEntries(
      Object.entries(base.raw).filter(([kind]) => kind !== "modModifiers"),
    );
    expect(() => buildMechanicsIndex({ ...base, raw })).toThrow(/modModifiers/);
  });
});
