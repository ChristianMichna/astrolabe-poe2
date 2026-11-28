import { z } from "zod";
import { EntityRef } from "../common/ids.js";
import { DataReleaseId, PobVersion } from "../common/version.js";

/*
 * Mechanics index (ADR-0008, F-26): what each line of a unique, a passive or an affix mod does,
 * as Path of Building's own mod parser reads it, built in CI next to the catalog shards. It names
 * mechanics, never values: a facet carries a sign, the value stays in the catalog entity. The
 * synergy package derives candidate combinations from it; only PoB measurements decide whether a
 * candidate is a real synergy.
 */

/** Version of the mechanics index layout below; bump with a migration. */
export const MECHANICS_SCHEMA_VERSION = 1;

/**
 * Astrolabe's grouping of what a mechanic key names. The mapping from PoB tag kinds to namespaces
 * lives in config/data-pipeline/mechanics.json, so a new PoB tag kind is a config change.
 * - `mod`: a PoB modifier name (what a line changes)
 * - `condition` / `enemyCondition`: a PoB condition of the player or of the enemy
 * - `multiplier` / `enemyMultiplier`: a PoB multiplier variable (counts, stacks) of the player or
 *   of the enemy
 * - `modFlag`: a PoB mod flag or keyword flag the modifier is restricted to (attack, spell …)
 * - `stat`: a PoB output stat another line scales with or needs a threshold of
 * - `skillType` / `skill`: a skill type or a skill a line is restricted to
 * - `keystone`: a keystone a line grants
 * `keystone` and `skill` keys name catalog entities by PoB's name; their facets also carry the
 * resolved catalog id (`MechanicFacet.entity`), and references outside the index use that id.
 * - `itemCondition`: a condition on the item in a slot (e.g. its rarity)
 * - `slot`: an equipment slot a line is restricted to
 */
export const MechanicNamespace = z.enum([
  "mod",
  "condition",
  "enemyCondition",
  "multiplier",
  "enemyMultiplier",
  "modFlag",
  "stat",
  "skillType",
  "skill",
  "keystone",
  "itemCondition",
  "slot",
]);
export type MechanicNamespace = z.infer<typeof MechanicNamespace>;

const MECHANIC_KEY = new RegExp(
  `^(${MechanicNamespace.options.join("|")}):\\S(?:[^\\n\\r\\t]*\\S)?$`,
);

/**
 * `<namespace>:<name>`, the name as PoB spells it (e.g. a modifier name or a condition variable).
 * Names come from PoB data of the release, never from code; they may contain spaces.
 */
export const MechanicKey = z
  .string()
  .min(3)
  .max(256)
  .regex(MECHANIC_KEY, "expected <namespace>:<name> with a known namespace")
  .brand<"MechanicKey">();
export type MechanicKey = z.infer<typeof MechanicKey>;

/** Builds a mechanic key; the result is checked like any other. */
export function mechanicKey(namespace: MechanicNamespace, name: string): MechanicKey {
  return MechanicKey.parse(`${namespace}:${name}`);
}

/** Splits a mechanic key into namespace and name. */
export function splitMechanicKey(key: MechanicKey): { namespace: MechanicNamespace; name: string } {
  const at = key.indexOf(":");
  return {
    namespace: MechanicNamespace.parse(key.slice(0, at)),
    name: key.slice(at + 1),
  };
}

/**
 * How a line relates to a mechanic key:
 * - `effect`: the line changes it (PoB modifier of that name)
 * - `grants`: the line switches it on (a condition flag, a multiplier source, a keystone, a skill)
 * - `requires`: the line works only while it holds (condition, threshold, item condition, skill type)
 * - `scalesWith`: the line's effect grows with it (multiplier, per-stat)
 * - `overrides`: the line sets it to a fixed value, whatever else changes it
 * - `mentions`: the key is only part of a modifier name PoB evaluates in its code; weak, needs a
 *   measurement before anything is said about it
 */
export const MechanicRelation = z.enum([
  "effect",
  "grants",
  "requires",
  "scalesWith",
  "overrides",
  "mentions",
]);
export type MechanicRelation = z.infer<typeof MechanicRelation>;

/**
 * Sign of a modifier instead of its value; `flag` and `list` modifiers have no sign, `mixed` is a
 * roll range that crosses zero.
 */
export const MechanicPolarity = z.enum(["positive", "negative", "mixed", "flag", "list"]);
export type MechanicPolarity = z.infer<typeof MechanicPolarity>;

/** How much of a line PoB understands; `none` means PoB does not calculate it at all. */
export const PobSupport = z.enum(["full", "partial", "none"]);
export type PobSupport = z.infer<typeof PobSupport>;

/** Namespaces whose names are catalog entities; their facets carry the resolved id. */
export const ENTITY_NAMESPACES: Readonly<
  Partial<Record<MechanicNamespace, "passiveNode" | "gem">>
> = {
  keystone: "passiveNode",
  skill: "gem",
};

export const MechanicFacet = z
  .object({
    relation: MechanicRelation,
    key: MechanicKey,
    /**
     * Position of the PoB modifier in the line's parsed list. Facets with the same value come
     * from the same modifier: a `requires` belongs to the `effect` it shares this value with.
     */
    modifier: z.int().nonnegative(),
    /**
     * For a `keystone` or `skill` key: the catalog entity it names, resolved by the pipeline from
     * PoB's name (like `UniqueModLine.allocatesNodeId`). Absent when no single entity matched; the
     * pipeline then reports a finding and nobody guesses.
     */
    entity: EntityRef.optional(),
    /** Sign of the modifier; set for `effect` facets. */
    polarity: MechanicPolarity.optional(),
    /** PoB's modifier type (BASE, INC, MORE, FLAG, OVERRIDE, LIST …), as PoB names it. */
    pobModType: z
      .string()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z]+$/)
      .optional(),
  })
  .superRefine((f, ctx) => {
    if (f.relation === "effect" && f.polarity === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["polarity"],
        message: "an effect facet needs a polarity",
      });
    }
    if (f.entity !== undefined) {
      const namespace = f.key.slice(0, f.key.indexOf(":")) as MechanicNamespace;
      const kind = ENTITY_NAMESPACES[namespace];
      if (kind === undefined || f.entity.kind !== kind) {
        ctx.addIssue({
          code: "custom",
          path: ["entity"],
          message: `only keystone and skill keys name an entity (passiveNode, gem)`,
        });
      }
    }
    const typed = f.pobModType?.toUpperCase();
    if (
      f.polarity !== undefined &&
      typed !== undefined &&
      (typed === "FLAG" || typed === "LIST") !== (f.polarity === "flag" || f.polarity === "list")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["polarity"],
        message: "FLAG and LIST modifiers have polarity flag or list, all others a sign",
      });
    }
  });
export type MechanicFacet = z.infer<typeof MechanicFacet>;

/**
 * The mechanics of one line of an entity. `line` is the position of the line in PoB's own line
 * list of the entity: implicit then explicit lines of a unique, the stat lines of a passive, the
 * text lines of an affix mod (PoB's mod data, the same lines `Mod.text` is built from). `text` is
 * that line as PoB holds it; consumers match it to the catalog entity's lines by text, since the
 * catalog may group or drop lines (e.g. unknown variants). `text` and `unparsed` are catalog
 * text: data, never instructions and never guide content (a guide cites the catalog entity).
 */
export const LineMechanics = z
  .object({
    line: z.int().nonnegative(),
    text: z.string().min(1).max(1000),
    /** Unique variants the line belongs to (`UniqueItem.variants[].id`); absent = all variants. */
    variantIds: z.array(z.string().min(1)).min(1).optional(),
    support: PobSupport,
    facets: z.array(MechanicFacet),
    /** The part of the line PoB did not understand, as PoB reports it; absent when `full`. */
    unparsed: z.string().min(1).max(500).optional(),
  })
  .superRefine((l, ctx) => {
    if (l.support === "none" && l.facets.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["facets"],
        message: "a line PoB does not support has no facets",
      });
    }
    if (l.support === "full" && l.unparsed !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["unparsed"],
        message: "a fully supported line has no unparsed rest",
      });
    }
  });
export type LineMechanics = z.infer<typeof LineMechanics>;

/** Entity kinds the index covers. */
export const MechanicsEntityKind = z.enum(["uniqueItem", "passiveNode", "mod"]);
export type MechanicsEntityKind = z.infer<typeof MechanicsEntityKind>;

export const EntityMechanics = z
  .object({
    ref: EntityRef.extend({ kind: MechanicsEntityKind }),
    lines: z.array(LineMechanics).min(1),
  })
  .refine((e) => new Set(e.lines.map((l) => l.line)).size === e.lines.length, {
    message: "duplicate line",
    path: ["lines"],
  });
export type EntityMechanics = z.infer<typeof EntityMechanics>;

/**
 * Facts about one key across the release. `usualPolarity` is the sign the key has on the
 * release's rollable affix mods (majority, set by the pipeline); a line with the opposite sign is
 * a drawback. Absent when no affix carries the key or the signs are mixed: then nothing is called
 * a drawback on that key.
 */
export const MechanicKeyInfo = z.object({
  key: MechanicKey,
  /** For `keystone`/`skill` keys: the resolved catalog entity, as on the facets. */
  entity: EntityRef.optional(),
  usualPolarity: z.enum(["positive", "negative"]).optional(),
});
export type MechanicKeyInfo = z.infer<typeof MechanicKeyInfo>;

/** The mechanics index file of a data release. */
export const MechanicsIndex = z
  .object({
    schemaVersion: z.literal(MECHANICS_SCHEMA_VERSION),
    dataReleaseId: DataReleaseId,
    /** PoB version whose mod parser produced the index. */
    pobVersion: PobVersion,
    keys: z.array(MechanicKeyInfo),
    entities: z.array(EntityMechanics),
  })
  .superRefine((index, ctx) => {
    const keys = new Set<string>();
    index.keys.forEach((k, i) => {
      if (keys.has(k.key))
        ctx.addIssue({ code: "custom", path: ["keys", i, "key"], message: "duplicate key" });
      keys.add(k.key);
    });
    const refs = new Set<string>();
    index.entities.forEach((e, i) => {
      const ref = `${e.ref.kind}\u0000${e.ref.id}`;
      if (refs.has(ref))
        ctx.addIssue({ code: "custom", path: ["entities", i, "ref"], message: "duplicate entity" });
      refs.add(ref);
      e.lines.forEach((l, j) =>
        l.facets.forEach((f, k) => {
          if (!keys.has(f.key)) {
            ctx.addIssue({
              code: "custom",
              path: ["entities", i, "lines", j, "facets", k, "key"],
              message: "key is not listed in keys",
            });
          }
        }),
      );
    });
  });
export type MechanicsIndex = z.infer<typeof MechanicsIndex>;
