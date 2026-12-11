import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Json } from "../json.ts";
import { modLines, resolveModStats } from "./mod-stats.ts";
import type { MatchResult, StatMatcher } from "./stat-matcher.ts";

/*
 * Raw PoB snapshot -> catalog entities (shape of @astrolabe/contracts/catalog).
 * Rules (Christian, 2026-11-24): ids only from PoB data. Bases and uniques use
 * PoB's names as ids, gems PoB's gameId, mods the game mod id, passive nodes
 * PoB's numeric skill id, ascendancies PoB's internalId.
 * Nothing is invented: optional values PoB does not have are left out, a
 * missing required value is an error, and every line whose stats cannot be
 * determined stays visible with its reason (in the entity where the contract
 * has room for it, otherwise in the findings). Whatever is dropped is counted
 * in the summary. Validation against the contract and referential integrity
 * run afterwards (validate.ts).
 */

const ruleSchema = z
  .object({ op: z.string().min(1), params: z.record(z.string(), z.unknown()) })
  .strict();
/** A pattern that compiles and is anchored at both ends, so it must match the whole description. */
const descriptionPattern = z
  .string()
  .min(1)
  .refine(
    (p) => {
      try {
        new RegExp(p);
      } catch {
        return false;
      }
      return p.startsWith("^") && p.endsWith("$");
    },
    { message: "must be a valid pattern anchored with ^ and $" },
  );
const currencyRuleSchema = z
  .object({
    description: descriptionPattern,
    preconditions: z.array(ruleSchema),
    effects: z.array(ruleSchema).min(1),
  })
  .strict();

export const normalizeConfigSchema = z
  .object({
    $comment: z.string().optional(),
    lang: z.string().min(2),
    statScopes: z.object({ mod: z.string().min(1), passiveNode: z.string().min(1) }).strict(),
    uniqueLines: z
      .object({
        $comment: z.string().optional(),
        /** Regular expression with one capture group: the name of the allocated node. */
        allocatesPattern: z.string().refine((p) => {
          try {
            // "|" adds an empty alternative, so exec("") succeeds and shows the group count
            return (new RegExp(`${p}|`).exec("")?.length ?? 0) >= 2;
          } catch {
            return false;
          }
        }, "must be a valid regular expression with a capture group"),
        /** Regular expression with one capture group: the name of the granted skill. */
        grantsPattern: z.string().refine((p) => {
          try {
            // "|" adds an empty alternative, so exec("") succeeds and shows the group count
            return (new RegExp(`${p}|`).exec("")?.length ?? 0) >= 2;
          } catch {
            return false;
          }
        }, "must be a valid regular expression with a capture group"),
      })
      .strict(),
    passiveNodeKinds: z
      .object({
        flags: z.array(z.tuple([z.string().min(1), z.string().min(1)])),
        default: z.string().min(1),
      })
      .strict(),
    modTiers: z
      .object({ $comment: z.string().optional(), generationTypes: z.array(z.string().min(1)) })
      .strict(),
    modGenerationTypeFallback: z.string().min(1),
    baseItemPropertyGroups: z.array(z.string().min(1)),
    classAttributePrefix: z.string().min(1),
    essence: z
      .object({
        $comment: z.string().optional(),
        /** CraftingAction.kind of an essence. */
        kind: z.string().min(1),
        /** Op of crafting-sim that sets the mod belonging to the item's class (its vocabulary is owned there). */
        op: z.string().min(1),
      })
      .strict(),
    currency: z
      .object({
        $comment: z.string().optional(),
        /** CurrencyItems rows of these item classes become catalog base items. */
        itemClasses: z.array(z.string().min(1)).min(1),
        /** Also take every item the game's currency exchange lists, whatever its class. */
        includeExchangeItems: z.boolean(),
        /** Tag vocabulary; prefixed tags are followed by a game id. */
        tags: z
          .object({
            action: z.string().min(1),
            exchangeCategory: z.string().min(1),
            lowerTier: z.string().min(1),
            essence: z.string().min(1),
            perfect: z.string().min(1),
            omen: z.string().min(1),
          })
          .strict(),
      })
      .strict(),
    gameIds: z
      .object({
        $comment: z.string().optional(),
        /** Passive nodes: the table row with the node's id and name gives `PassiveNode.gameId`. */
        passives: z
          .object({
            table: z.string().min(1),
            idColumn: z.string().min(1),
            nameColumn: z.string().min(1),
            /** Column holding the numeric node id PoB uses (`PassiveNode.pobNodeId`). */
            nodeIdColumn: z.string().min(1),
          })
          .strict(),
        /**
         * Slots: PoB slot name -> id in the inventory table. A slot that is not
         * listed gets no game id (counted in the findings); a listed id that the
         * table lacks is an error.
         */
        slots: z
          .object({
            table: z.string().min(1),
            idColumn: z.string().min(1),
            map: z.record(z.string().min(1), z.string().min(1)),
          })
          .strict(),
      })
      .strict(),
    currencyActions: z
      .object({
        $comment: z.string().optional(),
        /** CraftingAction.kind of these currencies. */
        kind: z.string().min(1),
        /** Which texts of currencies without a rule are quoted in the findings (see the config's $comment). */
        evidence: z
          .object({
            $comment: z.string().optional(),
            keyword: z.string().min(1),
            maxChars: z.int().positive(),
            maxEntries: z.int().positive(),
          })
          .strict(),
        /**
         * Rules by `CurrencyItems.Action`. `description` must match the game's description
         * (markup removed) or the currency is left out; rules are ops of crafting-sim, and
         * `limitsByRarity: true` in an add effect makes the simulator take the affix limits from the release.
         */
        rules: z.record(z.string().min(1), currencyRuleSchema),
        /**
         * Rules added to the essences, by the essence's own description: `preconditions` are
         * added, `effects` run before the essence's own effect. An essence whose description
         * matches none keeps no rule (counted in the findings).
         */
        essence: z
          .array(
            z
              .object({
                description: descriptionPattern,
                /** Set `limitsByRarity` on the essence's own `add-specific-mod`. */
                limitsByRarity: z.literal(true).optional(),
                preconditions: z.array(ruleSchema),
                effects: z.array(ruleSchema).min(1),
              })
              .strict(),
          )
          .min(1),
      })
      .strict(),
    releaseFacts: z
      .object({
        $comment: z.string().optional(),
        /** Game-data table whose highest Level is the maximum character level. */
        maxLevelTable: z.string().min(1),
        /** A rule PoB hard-codes in its code, not a data value (origin pob-code). */
        mainTree: z
          .object({ perLevel: z.int().positive(), fromLevel: z.int().positive() })
          .strict(),
        /** Ascendancy point limits PoB hard-codes in its code (origin pob-code). */
        ascendancy: z
          .object({ points: z.int().positive(), secondaryPoints: z.int().nonnegative() })
          .strict(),
        /**
         * Lists PoB hard-codes in its code (origin pob-code), by PoB's names. The release id
         * is the name in snake case; it must exist in the release's mod tags.
         */
        rarities: z
          .object({
            /** Generation types that share an item's affixes evenly (PoB: prefixes and suffixes). */
            affixGenerationTypes: z.array(z.string().min(1)).min(1),
            /** In PoB's order; `affixLimit` is the total number of affixes (absent: none through crafting). */
            list: z
              .array(
                z
                  .object({
                    name: z.string().min(1),
                    affixLimit: z.int().positive().optional(),
                    /** Totals that replace `affixLimit` for base items of an item class (catalog class id). */
                    affixLimitByItemClass: z
                      .record(z.string().min(1), z.int().positive())
                      .optional(),
                  })
                  .strict(),
              )
              .min(1),
          })
          .strict(),
        classifications: z
          .object({
            damageTypes: z.array(z.string().min(1)).min(1),
            defenceLayers: z.array(z.string().min(1)).min(1),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();
export type NormalizeConfig = z.infer<typeof normalizeConfigSchema>;

/** The parsed config and the SHA-256 of exactly the bytes it was parsed from. */
export async function loadNormalizeConfig(
  path: string,
): Promise<{ config: NormalizeConfig; sha256: string }> {
  let bytes: Buffer;
  let raw: unknown;
  try {
    bytes = await readFile(path);
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (cause) {
    throw new Error(`cannot read normalize config ${path}`, { cause });
  }
  const parsed = normalizeConfigSchema.safeParse(raw);
  if (!parsed.success)
    throw new Error(`invalid normalize config ${path}: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  return { config: parsed.data, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export type UnresolvedReason = "unmatched" | "ambiguous" | "lossy" | "hidden";
export interface Unresolved {
  text: string;
  reason: UnresolvedReason;
}

/** Entities per contract kind, as plain JSON objects (validated in validate.ts). */
export type CatalogEntities = Record<
  | "baseItem"
  | "craftingAction"
  | "mod"
  | "uniqueItem"
  | "gem"
  | "passiveNode"
  | "passiveGroup"
  | "characterClass"
  | "ascendancy"
  | "statTranslation"
  | "keyword",
  Record<string, unknown>[]
>;

/** A problem found while normalising. */
export interface Finding {
  kind: string;
  id: string;
  message: string;
}

/** A line whose stats stay open and that the contract has no field for. */
export interface UnresolvedFinding extends Unresolved {
  kind: string;
  id: string;
}

/** Counts of everything that is not fully represented in the entities. */
export interface NormalizeSummary {
  /** lines with undetermined stats, per entity kind and reason */
  unresolved: Record<string, Record<UnresolvedReason, number>>;
  /** mods without generation type in PoB (written as the configured fallback) */
  modsWithoutGenerationType: number;
  /** mods with stats whose description renders no text (see `hiddenStatGroups`) */
  modsWithHiddenStatGroups: number;
  /** unique lines whose ambiguous text was decided by spawn evidence of the base */
  uniqueLinesDisambiguated: number;
  /** crafting actions derived from currency descriptions; absent without game data */
  currencyActions?: {
    currencyActions: number;
    higherTierActions: number;
    essencesWithRule: number;
  };
  /** game ids matched to passive nodes and slots; absent when no game data was given */
  gameIds?: {
    passivesWithGameId: number;
    passivesWithoutGameId: number;
    slotsWithGameId: number;
    slotsWithoutGameId: number;
  };
  /** unique lines resolved to one passive node by its name ("Allocates <node>") */
  uniqueLinesAllocatingNode: number;
  /** unique lines resolved to one gem by the skill name ("Grants Skill: <skill>") */
  uniqueLinesGrantingSkill: number;
  /** PoB per-level gem fields the contract has no place for, by field */
  gemLevelFieldsNotInContract: Record<string, number>;
  /** per-level gem stat values PoB interpolates at run time (not literal data) */
  gemInterpolatedStatValues: number;
  /** gem stat sets after the first (alternate modes), not mapped */
  gemAdditionalStatSets: number;
  statTranslations: {
    descriptions: number;
    withoutStats: number;
    withoutVariants: number;
    gemQualityVariantsSkipped: number;
    emptyVariantsSkipped: number;
  };
}

export interface NormalizeResult {
  entities: CatalogEntities;
  /** missing required source values: block the release */
  errors: Finding[];
  /** source data PoB does not give unambiguously; visible, non-blocking */
  warnings: Finding[];
  /** every open line of all kinds, for findings.json (entities with the field carry theirs too) */
  unresolved: UnresolvedFinding[];
  /** mod id + trade hash of stat groups that render no text */
  hiddenStatGroups: { modId: string; tradeHash: string }[];
  summary: NormalizeSummary;
}

type Obj = Record<string, Json>;
type RawKinds = Readonly<Record<string, Readonly<Record<string, Json>>>>;

function obj(v: Json | undefined): Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
}
/** Lua writes empty tables as {}; list values come as arrays. */
function list(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}
function str(v: Json | undefined): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function num(v: Json | undefined): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
function trueKeys(v: Json | undefined): string[] {
  return Object.entries(obj(v))
    .filter(([, x]) => x === true)
    .map(([k]) => k)
    .sort();
}
function kindOf(raw: RawKinds, kind: string): Readonly<Record<string, Json>> {
  const k = raw[kind];
  if (!k) throw new Error(`raw snapshot has no kind ${kind}`);
  return k;
}

class Context {
  readonly errors: Finding[] = [];
  readonly warnings: Finding[] = [];
  readonly unresolved: UnresolvedFinding[] = [];
  readonly hiddenStatGroups: { modId: string; tradeHash: string }[] = [];
  readonly summary: NormalizeSummary = {
    unresolved: {},
    modsWithoutGenerationType: 0,
    modsWithHiddenStatGroups: 0,
    uniqueLinesDisambiguated: 0,
    uniqueLinesAllocatingNode: 0,
    uniqueLinesGrantingSkill: 0,
    gemLevelFieldsNotInContract: {},
    gemInterpolatedStatValues: 0,
    gemAdditionalStatSets: 0,
    statTranslations: {
      descriptions: 0,
      withoutStats: 0,
      withoutVariants: 0,
      gemQualityVariantsSkipped: 0,
      emptyVariantsSkipped: 0,
    },
  };

  warn(kind: string, id: string, message: string): void {
    this.warnings.push({ kind, id, message });
  }
  error(kind: string, id: string, message: string): void {
    this.errors.push({ kind, id, message });
  }
  /** A required value is missing: error finding; the placeholder never reaches a release. */
  requireStr(kind: string, id: string, field: string, v: Json | undefined): string {
    const s = str(v);
    if (s === undefined) this.error(kind, id, `source has no ${field}`);
    return s ?? "";
  }
  requireNum(kind: string, id: string, field: string, v: Json | undefined): number {
    const n = num(v);
    if (n === undefined) this.error(kind, id, `source has no ${field}`);
    return n ?? -1;
  }
  countUnresolved(kind: string, reason: UnresolvedReason): void {
    const byReason = (this.summary.unresolved[kind] ??= {
      unmatched: 0,
      ambiguous: 0,
      lossy: 0,
      hidden: 0,
    });
    byReason[reason]++;
  }
}

function unresolvedOf(res: MatchResult, lines: string[]): Unresolved | undefined {
  if (res.status === "matched") return undefined;
  return { text: lines.join("\n"), reason: res.status };
}

// ---------------------------------------------------------------- mods

function normalizeMods(
  raw: RawKinds,
  matcher: StatMatcher,
  cfg: NormalizeConfig,
  ctx: Context,
): Record<string, unknown>[] {
  const mods = kindOf(raw, "mods");
  const { results } = resolveModStats(mods, matcher, cfg.statScopes.mod);
  const byId = new Map(results.map((r) => [r.modId, r]));

  // tiers: 1 = highest required level in its family
  const families = new Map<string, { id: string; level: number }[]>();
  for (const [id, m] of Object.entries(mods)) {
    const o = obj(m);
    const type = str(o.type);
    const level = num(o.level);
    const group = str(o.group);
    if (!type || !cfg.modTiers.generationTypes.includes(type) || level === undefined || !group)
      continue;
    const key = JSON.stringify([group, type, list(o.domains)]);
    const fam = families.get(key) ?? [];
    fam.push({ id, level });
    families.set(key, fam);
  }
  const tiers = new Map<string, number>();
  for (const fam of families.values()) {
    const levels = [...new Set(fam.map((f) => f.level))].sort((a, b) => b - a);
    for (const f of fam) tiers.set(f.id, levels.indexOf(f.level) + 1);
  }

  return Object.keys(mods)
    .sort()
    .map((id) => {
      const o = obj(mods[id]);
      const res = byId.get(id);
      if (!res) throw new Error(`internal: no stat result for mod ${id}`);
      const keys = list(o.weightKey);
      const vals = list(o.weightVal);
      if (keys.length !== vals.length)
        throw new Error(`mod ${id}: weightKey and weightVal differ in length`);
      const text = modLines(o).join("\n");
      const tier = tiers.get(id);
      const group = str(o.group);
      const type = str(o.type);
      if (!type) ctx.summary.modsWithoutGenerationType++;
      if (res.emptyGroupHashes.length > 0) {
        ctx.summary.modsWithHiddenStatGroups++;
        for (const tradeHash of res.emptyGroupHashes)
          ctx.hiddenStatGroups.push({ modId: id, tradeHash });
      }
      const unresolved = res.unresolved.map((u) => ({
        text: u.lines.join("\n"),
        // a line without trade hash that text matching could not place is simply unmatched
        reason: u.reason === "no-trade-hash" ? ("unmatched" as const) : u.reason,
      }));
      for (const u of unresolved) ctx.countUnresolved("mod", u.reason);
      return {
        id,
        groups: group ? [group] : [],
        generationType: type ?? cfg.modGenerationTypeFallback,
        domains: list(o.domains).filter((d): d is string => typeof d === "string"),
        ...(tier !== undefined ? { tier } : {}),
        requiredLevel: ctx.requireNum("mod", id, "level", o.level),
        stats: res.stats,
        spawnWeights: keys.map((k, i) => ({
          tag: String(k),
          weight: ctx.requireNum("mod", id, `weightVal[${String(i)}]`, vals[i]),
        })),
        tags: list(o.modTags).filter((t): t is string => typeof t === "string"),
        ...(text ? { text } : {}),
        ...(unresolved.length > 0 ? { unresolved } : {}),
        ...(res.tradeFilters.length > 0 ? { tradeFilters: res.tradeFilters } : {}),
      };
    });
}

// ---------------------------------------------------------------- base items

/**
 * Catalog id of every base in PoB's data, by the key PoB stores it under. Up to PoB 0.23 the key is
 * the display name. Since PoB 0.25 (PoE2 1.0) it is the game's metadata path and the display name
 * is `name`, which several bases share (runeforged and runemastered variants with other stats).
 * Items name their base by display name, and PoB resolves such a name to one default base
 * (Data.lua: itemBasesByName, shown bases first, then lower level, then key), so that base keeps
 * the display name as its id and the others keep their metadata path. Ids of earlier releases
 * stay valid that way.
 */
export function baseIdsByKey(bases: Record<string, Json>): Map<string, string> {
  const byName = new Map<string, string[]>();
  for (const key of Object.keys(bases).sort()) {
    const b = obj(bases[key]);
    const name = str(b.name) || key;
    byName.set(name, [...(byName.get(name) ?? []), key]);
  }
  const ids = new Map<string, string>();
  for (const [name, keys] of byName) {
    const rank = (key: string): [number, number] => {
      const b = obj(bases[key]);
      return [b.hidden === true ? 1 : 0, num(obj(b.req).level) ?? 1];
    };
    const [first] = [...keys].sort((a, b) => {
      const [ha, la] = rank(a);
      const [hb, lb] = rank(b);
      return ha - hb || la - lb || (a < b ? -1 : a > b ? 1 : 0);
    });
    for (const key of keys) ids.set(key, key === first ? name : key);
  }
  return ids;
}

function normalizeBaseItems(
  raw: RawKinds,
  cfg: NormalizeConfig,
  ctx: Context,
): Record<string, unknown>[] {
  const bases = kindOf(raw, "itemBases");
  const mods = kindOf(raw, "mods");
  // implicit text -> mod ids with exactly that text
  const byText = new Map<string, string[]>();
  for (const [id, m] of Object.entries(mods)) {
    const text = modLines(obj(m)).join("\n");
    if (!text) continue;
    byText.set(text, [...(byText.get(text) ?? []), id]);
  }
  const idOfKey = baseIdsByKey(bases);
  return Object.keys(bases)
    .sort()
    .map((key) => {
      const id = idOfKey.get(key) as string;
      const b = obj(bases[key]);
      const req = obj(b.req);
      const attributes: Record<string, number> = {};
      for (const [k, v] of Object.entries(req)) {
        if (k !== "level" && typeof v === "number") attributes[k] = v;
      }
      const properties: Record<string, number> = {};
      for (const group of cfg.baseItemPropertyGroups) {
        for (const [k, v] of Object.entries(obj(b[group]))) {
          if (typeof v === "number") properties[`${group}.${k}`] = v;
        }
      }
      const implicitModIds: string[] = [];
      const implicit = str(b.implicit);
      if (implicit) {
        const candidates = byText.get(implicit) ?? [];
        if (candidates.length === 1) implicitModIds.push(candidates[0] as string);
        else
          ctx.warn(
            "baseItem",
            id,
            `implicit "${implicit}" matches ${String(candidates.length)} mods`,
          );
      }
      const level = num(req.level);
      const socketCapacity = num(b.socketLimit);
      return {
        id,
        name: str(b.name) || key,
        itemClass: ctx.requireStr("baseItem", id, "type", b.type),
        tags: trueKeys(b.tags),
        requirements: { ...(level !== undefined ? { level } : {}), attributes },
        implicitModIds,
        properties,
        ...(socketCapacity !== undefined ? { socketCapacity } : {}),
      };
    });
}

// ---------------------------------------------------------------- uniques

/**
 * Decides between descriptions that render the same text (typically a local
 * and a global stat) from evidence in the data: a candidate counts when a mod
 * with one of its stats can spawn on a tag of the item's base. Only a single
 * candidate with evidence is taken; none or several stay ambiguous.
 */
/** Array view of a normalized (already typed) field. */
const rows = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Spawn weights of the mods that carry a stat, in PoB's order (first matching tag decides). */
export type SpawnIndex = ReadonlyMap<
  string,
  readonly (readonly { tag: string; weight: number }[])[]
>;

export function spawnIndexOf(mods: readonly Record<string, unknown>[]): SpawnIndex {
  const index = new Map<string, { tag: string; weight: number }[][]>();
  for (const m of mods) {
    const weights = rows(m.spawnWeights)
      .map(obj)
      .map((w) => ({ tag: String(w.tag), weight: Number(w.weight) }));
    for (const st of rows(m.stats).map(obj)) {
      const key = String(st.statId);
      const list = index.get(key) ?? [];
      list.push(weights);
      index.set(key, list);
    }
  }
  return index;
}

/**
 * Whether PoB would let the mod spawn on a base with these tags
 * (Item.lua GetModSpawnWeight: the first listed tag the base has gives the weight).
 */
const spawnsOn = (
  weights: readonly { tag: string; weight: number }[],
  baseTags: ReadonlySet<string>,
) => (weights.find((w) => baseTags.has(w.tag))?.weight ?? 0) > 0;

/**
 * Decides between descriptions that render the same text (typically a local
 * and a global stat) from evidence in the data: a candidate counts when a mod
 * with one of its stats can spawn on the item's base by PoB's weight rule.
 * Only a single candidate with evidence is taken; none or several stay
 * ambiguous. The evidence is indirect (a unique-only stat has none), so every
 * decision is counted in the summary.
 */
export function disambiguate(
  res: Extract<MatchResult, { status: "ambiguous" }>,
  baseTags: ReadonlySet<string> | undefined,
  spawn: SpawnIndex,
): MatchResult | undefined {
  if (!baseTags || !res.candidates) return undefined;
  const withEvidence = res.candidates.filter((c) =>
    c.stats.some((st) => (spawn.get(st.statId) ?? []).some((w) => spawnsOn(w, baseTags))),
  );
  const [only] = withEvidence;
  if (withEvidence.length !== 1 || !only) return undefined;
  return { status: "matched", descriptionId: only.descriptionId, stats: only.stats };
}

function normalizeUniques(
  raw: RawKinds,
  matcher: StatMatcher,
  cfg: NormalizeConfig,
  ctx: Context,
  bases: ReadonlyMap<string, ReadonlySet<string>>,
  spawn: SpawnIndex,
  nodeIdsByName: ReadonlyMap<string, readonly string[]>,
  gemIdsByName: ReadonlyMap<string, readonly string[]>,
): Record<string, unknown>[] {
  // lines that name another catalog entity; they never go through the stat matcher
  const named = [
    {
      pattern: new RegExp(cfg.uniqueLines.allocatesPattern),
      ids: nodeIdsByName,
      field: "allocatesNodeId",
      what: "nodes",
      count: () => ctx.summary.uniqueLinesAllocatingNode++,
    },
    {
      pattern: new RegExp(cfg.uniqueLines.grantsPattern),
      ids: gemIdsByName,
      field: "grantsGemId",
      what: "gems",
      count: () => ctx.summary.uniqueLinesGrantingSkill++,
    },
  ] as const;
  const uniques = kindOf(raw, "uniques");
  return Object.keys(uniques)
    .sort()
    .map((id) => {
      const u = obj(uniques[id]);
      const variantNames = list(u.variants).filter((v): v is string => typeof v === "string");
      const variants = variantNames.map((name, i) => ({ id: String(i + 1), name }));
      const variantIds = new Set(variants.map((v) => v.id));
      const lines = [...list(u.implicitModLines), ...list(u.explicitModLines)].map(obj);
      // PoB keeps one display line per entry; each is matched on its own
      const mods: Record<string, unknown>[] = [];
      for (const line of lines) {
        const text = str(line.line);
        if (!text) continue;
        const listed = list(line.variants).map(String);
        const known = listed.filter((v) => variantIds.has(v));
        for (const v of listed.filter((x) => !variantIds.has(x)))
          ctx.warn("uniqueItem", id, `line "${text}": unknown variant ${v} dropped`);
        if (listed.length > 0 && known.length === 0) {
          // only for variants the item does not have: PoB never shows it
          ctx.warn("uniqueItem", id, `line "${text}" dropped: none of its variants exist`);
          continue;
        }
        const hit = named
          .map((n) => ({ n, name: n.pattern.exec(text)?.[1] }))
          .find((h) => h.name !== undefined);
        const reference = hit?.n;
        const refName = hit?.name?.trim();
        const refIds = reference && refName !== undefined ? reference.ids.get(refName) : undefined;
        if (reference && refName !== undefined && refIds && refIds.length > 1) {
          // several entities share the name: say so, never pick one
          ctx.warn(
            "uniqueItem",
            id,
            `line "${text}": ${refIds.length} ${reference.what} named "${refName}" (${refIds.join(", ")})`,
          );
          ctx.countUnresolved("uniqueItem", "ambiguous");
          mods.push({
            stats: [],
            text,
            unresolved: [{ text, reason: "ambiguous" }],
            ...(known.length > 0 ? { variantIds: known } : {}),
          });
          continue;
        }
        if (reference && refIds?.length === 1) {
          // names one entity: nothing to measure, the entity is the fact
          reference.count();
          mods.push({
            stats: [],
            text,
            [reference.field]: refIds[0],
            ...(known.length > 0 ? { variantIds: known } : {}),
          });
          continue;
        }
        let [res] = matcher.matchLines([text], cfg.statScopes.mod) as [MatchResult];
        if (res.status === "ambiguous") {
          const decided = disambiguate(res, bases.get(str(u.baseName) ?? ""), spawn);
          if (decided) {
            res = decided;
            ctx.summary.uniqueLinesDisambiguated++;
          }
        }
        const unresolved = unresolvedOf(res, [text]);
        if (unresolved) ctx.countUnresolved("uniqueItem", unresolved.reason);
        mods.push({
          stats: res.status === "matched" ? res.stats : [],
          text,
          ...(known.length > 0 ? { variantIds: known } : {}),
          ...(unresolved ? { unresolved: [unresolved] } : {}),
        });
      }
      return {
        id,
        name: ctx.requireStr("uniqueItem", id, "title", u.title),
        baseItemId: ctx.requireStr("uniqueItem", id, "baseName", u.baseName),
        mods,
        variants,
      };
    });
}

// ---------------------------------------------------------------- gems

/** PoB marks a per-level stat value that is stored literally (not interpolated). */
const LITERAL_INTERPOLATION = 1;

/**
 * Per-level stats of a gem: the literal values of its first stat set, keyed
 * by stat id, plus the set's constant stats. Values PoB interpolates at run
 * time and further stat sets (alternate modes) are counted, not mapped.
 */
function gemLevelStats(
  statSet: Obj | undefined,
  level: number,
  gemId: string,
  ctx: Context,
): Record<string, number> {
  const stats: Record<string, number> = {};
  if (!statSet) return stats;
  for (const c of list(statSet.constantStats)) {
    const [statId, value] = list(c);
    if (typeof statId === "string" && typeof value === "number") stats[statId] = value;
  }
  const statIds = list(statSet.stats);
  if (statIds.length === 0) return stats;
  const lv = list(statSet.levels)[level - 1];
  if (lv === undefined) {
    ctx.warn("gem", gemId, `stat set has no level ${String(level)}`);
    return stats;
  }
  const values = obj(lv);
  const interpolation = list(values.statInterpolation);
  statIds.forEach((statId, i) => {
    const value = num(values[String(i + 1)]);
    // stats after the valued ones are flags and carry no per-level value
    if (typeof statId !== "string" || value === undefined) return;
    if (interpolation[i] === LITERAL_INTERPOLATION) stats[statId] = value;
    else ctx.summary.gemInterpolatedStatValues++;
  });
  return stats;
}

/**
 * The texts PoB rendered for a gem level's stat sets. A text with line breaks holds several
 * lines of the game's tooltip and is split into them; empty lines are dropped.
 */
function gemStatSetTexts(texts: Json | undefined): { label?: string; lines: string[] }[] {
  return list(texts).map((t) => {
    const o = obj(t);
    const label = str(o.label);
    return {
      ...(label !== undefined ? { label } : {}),
      lines: list(o.lines).flatMap((l) =>
        typeof l === "string" ? l.split("\n").flatMap((part) => str(part.trim()) ?? []) : [],
      ),
    };
  });
}

function normalizeGems(raw: RawKinds, ctx: Context): Record<string, unknown>[] {
  const gems = kindOf(raw, "gems");
  const gemLevels = kindOf(raw, "gemLevels");
  const skills = kindOf(raw, "skills");
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const pobId of Object.keys(gems).sort()) {
    const g = obj(gems[pobId]);
    const id = ctx.requireStr("gem", pobId, "gameId", g.gameId);
    if (seen.has(id)) {
      ctx.warn("gem", id, `duplicate gameId (PoB gem ${pobId}); later entry skipped`);
      continue;
    }
    seen.add(id);
    const lv = obj(gemLevels[pobId]);
    const effectId = str(lv.grantedEffectId);
    const skill = effectId !== undefined ? skills[effectId] : undefined;
    if (effectId !== undefined && skill === undefined)
      ctx.error("gem", id, `granted effect ${effectId} missing from skills`);
    const [statSet, ...otherSets] = list(obj(skill).statSets).map(obj);
    ctx.summary.gemAdditionalStatSets += otherSets.length;
    const levels = list(lv.levels).map((l) => {
      const o = obj(l);
      const level = ctx.requireNum("gem", id, "level number", o.level);
      const fields = ctx.summary.gemLevelFieldsNotInContract;
      for (const field of Object.keys(obj(o.values))) fields[field] = (fields[field] ?? 0) + 1;
      const attributes: Record<string, number> = {};
      for (const [k, v] of Object.entries(obj(o.attributes)))
        if (typeof v === "number") attributes[k] = v;
      const reqLevel = num(o.levelRequirement);
      const textErrors = list(o.textErrors);
      for (const error of textErrors)
        ctx.warn("gem", id, `level ${String(level)}: PoB cannot render ${String(error)}`);
      return {
        level,
        requirements: { ...(reqLevel !== undefined ? { level: reqLevel } : {}), attributes },
        stats: gemLevelStats(statSet, level, id, ctx),
        // a level with a set PoB cannot render has no texts at all: a card never shows part of
        // a gem as if it were all of it
        statSetTexts: textErrors.length > 0 ? [] : gemStatSetTexts(o.texts),
      };
    });
    if (levels.length === 0) ctx.error("gem", id, `no level data for PoB gem ${pobId}`);
    const description = str(lv.description);
    // PoB writes Tier = 0 for gems without a tier (e.g. skills granted by items)
    const tier = num(g.Tier);
    out.push({
      id,
      name: ctx.requireStr("gem", id, "name", g.name),
      kind: ctx.requireStr("gem", id, "gemType", g.gemType),
      tags: trueKeys(g.tags),
      ...(description !== undefined ? { description } : {}),
      levels,
      ...(tier !== undefined && Number.isInteger(tier) && tier > 0 ? { gemTier: tier } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------- passive tree

interface RawNode {
  skill: number;
  data: Obj;
}

function normalizeTree(
  raw: RawKinds,
  matcher: StatMatcher,
  cfg: NormalizeConfig,
  ctx: Context,
): Pick<CatalogEntities, "passiveNode" | "passiveGroup" | "characterClass" | "ascendancy"> {
  const tree = kindOf(raw, "passiveTree");
  const nodes: RawNode[] = [];
  const classes: { name: string; data: Obj }[] = [];
  const rawGroups = new Map<string, Obj>();
  let constants: Obj | undefined;
  for (const [key, entry] of Object.entries(tree)) {
    const e = obj(entry);
    const data = obj(e.data);
    if (e.kind === "group") {
      rawGroups.set(key.replace(/^group:/, ""), data);
    } else if (e.kind === "constants") {
      constants = data;
    } else if (e.kind === "node") {
      const skill = num(data.skill);
      if (skill === undefined) throw new Error(`passive tree entry ${key}: node without skill id`);
      nodes.push({ skill, data });
    } else if (e.kind === "class") {
      classes.push({ name: ctx.requireStr("characterClass", key, "name", data.name), data });
    }
  }
  nodes.sort((a, b) => a.skill - b.skill);
  const nodeIds = new Set(nodes.map((n) => n.skill));
  const imageOnly = new Set(nodes.filter((n) => n.data.isOnlyImage === true).map((n) => n.skill));
  const geometry = treeGeometry(rawGroups, constants, ctx);
  const nodeBySkill = new Map(nodes.map((n) => [n.skill, n.data]));
  const classNames = new Set(classes.map((c) => c.name));

  // nodes name their ascendancy by display name, so names must be unique
  const ascByName = new Map<string, { id: string; classId: string; name: string }>();
  for (const c of classes) {
    for (const a of list(c.data.ascendancies).map(obj)) {
      const id = ctx.requireStr("ascendancy", c.name, "internalId", a.internalId);
      const name = ctx.requireStr("ascendancy", id, "name", a.name);
      const other = ascByName.get(name);
      if (other)
        ctx.error("ascendancy", id, `name "${name}" also used by ${other.id}; nodes are ambiguous`);
      else ascByName.set(name, { id, classId: c.name, name });
    }
  }

  // a decoration without a name (PoB 1.0 has one, a mastery pattern) is no passive: reported, left out
  const unnamedImages = new Set(
    nodes
      .filter((n) => n.data.isOnlyImage === true && str(n.data.name) === undefined)
      .map((n) => n.skill),
  );
  for (const skill of unnamedImages)
    ctx.warn(
      "passiveNode",
      String(skill),
      "image-only node without a name left out of the catalog",
    );
  const passiveNode = nodes
    .filter(({ skill }) => !unnamedImages.has(skill))
    .map(({ skill, data }) => {
      const id = String(skill);
      const flags = cfg.passiveNodeKinds.flags.find(([flag]) => data[flag] === true);
      const statLines = list(data.stats).filter((s): s is string => typeof s === "string");
      const stats: { statId?: string; text: string }[] = [];
      const unresolvedLines: NonNullable<ReturnType<typeof unresolvedOf>>[] = [];
      for (const group of matcher.matchLineGroups(statLines, cfg.statScopes.passiveNode)) {
        const text = group.lines.join("\n");
        const res = group.result;
        if (res.status === "matched" && res.stats.length > 0) {
          for (const st of res.stats) stats.push({ statId: st.statId, text });
        } else {
          stats.push({ text });
          const u = unresolvedOf(res, group.lines);
          if (u) {
            unresolvedLines.push(u);
            ctx.unresolved.push({ kind: "passiveNode", id, ...u });
            ctx.countUnresolved("passiveNode", u.reason);
          }
        }
      }
      // PoB itself skips connections to nodes missing from the tree data
      // ("missing node" on load); they are dropped here too, each one reported.
      // Image-only nodes (PoB type "OnlyImage") are never linked in PoB, so
      // their connections are dropped silently, as PoB does.
      const connections: string[] = [];
      for (const c of list(data.connections)) {
        const target = num(obj(c).id);
        if (target === undefined) continue;
        if (imageOnly.has(skill) || imageOnly.has(target)) continue;
        if (nodeIds.has(target)) connections.push(String(target));
        else ctx.warn("passiveNode", id, `connection to missing node ${String(target)} dropped`);
      }
      const placed = geometry.place(data);
      if ("reason" in placed && geometry.ready)
        ctx.warn("passiveNode", id, `no tree position: ${placed.reason}`);
      const point = "x" in placed ? placed : undefined;
      const arcs: { to: string; center: { x: number; y: number }; radius: number }[] = [];
      for (const c of list(data.connections)) {
        const target = num(obj(c).id);
        const orbit = num(obj(c).orbit);
        if (target === undefined || orbit === undefined || !point) continue;
        if (!connections.includes(String(target))) continue;
        const other = nodeBySkill.get(target);
        const otherPlaced = other ? geometry.place(other) : undefined;
        if (!other || !otherPlaced || !("x" in otherPlaced)) continue;
        const arc = geometry.arc(data, point, other, otherPlaced, orbit);
        if (arc) arcs.push({ to: String(target), ...arc });
      }
      const classStartFor: string[] = [];
      for (const c of list(data.classesStart)) {
        if (typeof c !== "string") continue;
        if (classNames.has(c)) classStartFor.push(c);
        else ctx.warn("passiveNode", id, `start node for unknown class "${c}" dropped`);
      }
      const asc = str(data.ascendancyName);
      const ascendancy = asc ? ascByName.get(asc) : undefined;
      if (asc && !ascendancy) ctx.warn("passiveNode", id, `unknown ascendancy "${asc}"`);
      // PoB's `unlockConstraint`: the node can only be allocated while these nodes are allocated
      let unlockedBy: { ascendancyId?: string; nodeIds: string[] } | undefined;
      if (data.unlockConstraint !== undefined) {
        const lock = obj(data.unlockConstraint);
        // PoB names the ascendancy only for some constraints; if it does, it must be known
        const lockAscName = lock.ascendancy === undefined ? undefined : str(lock.ascendancy);
        const lockAsc = lockAscName ? ascByName.get(lockAscName) : undefined;
        const rawLockNodes = list(lock.nodes);
        const lockNodes = rawLockNodes.flatMap((n) => {
          const nodeId = num(n);
          return nodeId === undefined ? [] : [nodeId];
        });
        const missing = lockNodes.filter((n) => !nodeIds.has(n));
        const problem =
          lock.ascendancy !== undefined && !lockAsc
            ? `unlockConstraint names an unknown ascendancy ${JSON.stringify(lock.ascendancy)}`
            : lockNodes.length === 0 || lockNodes.length !== rawLockNodes.length
              ? "unlockConstraint has no readable node list"
              : missing.length > 0
                ? `unlockConstraint names nodes missing from the tree: ${missing.join(", ")}`
                : lockNodes.includes(skill)
                  ? "unlockConstraint names the node itself"
                  : undefined;
        if (problem)
          ctx.error(
            "passiveNode",
            id,
            `${problem}; the node would be offered without its condition`,
          );
        else
          unlockedBy = {
            ...(lockAsc ? { ascendancyId: lockAsc.id } : {}),
            nodeIds: lockNodes.map(String),
          };
      }
      const group = num(data.group);
      return {
        id,
        pobNodeId: skill,
        name: ctx.requireStr("passiveNode", id, "name", data.name),
        kind: flags ? flags[1] : cfg.passiveNodeKinds.default,
        stats,
        unresolved: unresolvedLines,
        position: {
          groupId:
            group !== undefined
              ? String(group)
              : ctx.requireStr("passiveNode", id, "group", undefined),
          orbit: ctx.requireNum("passiveNode", id, "orbit", data.orbit),
          orbitIndex: ctx.requireNum("passiveNode", id, "orbitIndex", data.orbitIndex),
          ...(point ? { point: roundPoint(point) } : {}),
        },
        connections,
        arcs,
        classStartFor,
        ...(ascendancy ? { ascendancyId: ascendancy.id } : {}),
        ...(unlockedBy ? { unlockedBy } : {}),
      };
    });

  const characterClass = classes
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => {
      const baseAttributes: Record<string, number> = {};
      for (const [k, v] of Object.entries(c.data)) {
        if (k.startsWith(cfg.classAttributePrefix) && typeof v === "number") {
          baseAttributes[k.slice(cfg.classAttributePrefix.length)] = v;
        }
      }
      const starts = nodes.filter((n) => list(n.data.classesStart).includes(c.name));
      if (starts.length === 0) ctx.error("characterClass", c.name, "no start node");
      if (starts.length > 1)
        ctx.warn(
          "characterClass",
          c.name,
          `${String(starts.length)} start nodes; the lowest id is used`,
        );
      return {
        id: c.name,
        name: c.name,
        baseAttributes,
        startNodeId: starts[0] ? String(starts[0].skill) : "",
        ascendancyIds: list(c.data.ascendancies)
          .map((a) => str(obj(a).internalId))
          .filter((x): x is string => x !== undefined),
      };
    });

  const ascendancy = [...ascByName.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => {
      const own = nodes.filter((n) => n.data.ascendancyName === a.name);
      const start = own.find((n) => n.data.isAscendancyStart === true);
      if (own.length === 0) ctx.warn("ascendancy", a.id, "no passive nodes in the tree");
      return {
        id: a.id,
        name: a.name,
        classId: a.classId,
        ...(start ? { startNodeId: String(start.skill) } : {}),
        nodeIds: own.map((n) => String(n.skill)),
      };
    });

  return { passiveNode, passiveGroup: geometry.groups, characterClass, ascendancy };
}

/** Tree units are rounded so snapshots and diffs stay byte-stable. */
function roundUnit(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function roundPoint(p: Point): Point {
  return { x: roundUnit(p.x), y: roundUnit(p.y) };
}

interface Point {
  x: number;
  y: number;
}

/**
 * Tree geometry as PoB computes it (Classes/PassiveTree.lua). Radii and
 * angles come from the tree's `constants`; nothing here is a game value.
 * Intermediate values stay unrounded; only stored values are rounded.
 */
function treeGeometry(
  rawGroups: ReadonlyMap<string, Obj>,
  constants: Obj | undefined,
  ctx: Context,
): {
  /** false when the constants are missing (one error instead of one warning per node) */
  ready: boolean;
  groups: Record<string, unknown>[];
  /** ProcessNode: group centre plus orbit radius towards the orbit angle, y downwards */
  place(node: Obj): Point | { reason: string };
  /** BuildConnector: the arc PoB draws for a connection, if any */
  arc(
    node: Obj,
    point: Point,
    other: Obj,
    otherPoint: Point,
    connectionOrbit: number,
  ): { center: Point; radius: number } | undefined;
} {
  if (!constants) ctx.error("passiveGroup", "constants", "source has no tree constants");
  const radii = list(constants?.orbitRadii).map((r) => num(r));
  const angles = list(constants?.orbitAnglesByOrbit).map((a) => list(a).map((x) => num(x)));
  if (constants && radii.length === 0)
    ctx.error("passiveGroup", "constants", "source has no orbitRadii");
  if (constants && angles.length === 0)
    ctx.error("passiveGroup", "constants", "source has no orbitAnglesByOrbit");
  const ready = radii.length > 0 && angles.length > 0;
  const radius = (orbit: number) => radii[orbit];

  const centers = new Map<string, Point>();
  const groups: Record<string, unknown>[] = [];
  const ids = [...rawGroups.keys()].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  for (const id of ids) {
    const g = rawGroups.get(id) ?? {};
    const x = num(g.x);
    const y = num(g.y);
    if (x === undefined || y === undefined) {
      ctx.error("passiveGroup", id, "source has no x/y");
      continue;
    }
    centers.set(id, { x, y });
    const orbitRadii: number[] = [];
    for (const o of list(g.orbits)) {
      const r = typeof o === "number" ? radius(o) : undefined;
      if (r === undefined) ctx.error("passiveGroup", id, `unknown orbit ${JSON.stringify(o)}`);
      else orbitRadii.push(r);
    }
    groups.push({ id, center: roundPoint({ x, y }), orbitRadii });
  }

  const place = (node: Obj): Point | { reason: string } => {
    const group = num(node.group);
    const orbit = num(node.orbit);
    const orbitIndex = num(node.orbitIndex);
    if (group === undefined) return { reason: "source has no group" };
    if (orbit === undefined || orbitIndex === undefined)
      return { reason: "source has no orbit/orbitIndex" };
    const c = centers.get(String(group));
    if (!c) return { reason: `group ${String(group)} has no centre` };
    const r = radius(orbit);
    const angle = angles[orbit]?.[orbitIndex];
    if (r === undefined || angle === undefined)
      return {
        reason: `orbit ${String(orbit)} index ${String(orbitIndex)} not in the tree constants`,
      };
    return { x: c.x + Math.sin(angle) * r, y: c.y - Math.cos(angle) * r };
  };

  const arc = (
    node: Obj,
    point: Point,
    other: Obj,
    otherPoint: Point,
    connectionOrbit: number,
  ): { center: Point; radius: number } | undefined => {
    if (connectionOrbit !== 0) {
      // Unknown orbits (e.g. a placeholder value) are drawn straight by PoB.
      const r = radius(Math.abs(connectionOrbit));
      if (r === undefined || r <= 0) return undefined;
      const dx = otherPoint.x - point.x;
      const dy = otherPoint.y - point.y;
      const dist = Math.hypot(dx, dy);
      if (dist === 0 || dist >= r * 2) return undefined;
      const perp = Math.sqrt(r * r - (dist * dist) / 4) * (connectionOrbit > 0 ? 1 : -1);
      return {
        center: roundPoint({
          x: point.x + dx / 2 + perp * (dy / dist),
          y: point.y + dy / 2 - perp * (dx / dist),
        }),
        radius: r,
      };
    }
    // Same group and same orbit: arc around the group centre.
    const group = num(node.group);
    const orbit = num(node.orbit);
    if (group === undefined || orbit === undefined) return undefined;
    if (num(other.group) !== group || num(other.orbit) !== orbit) return undefined;
    const r = radius(orbit);
    const c = centers.get(String(group));
    if (r === undefined || r <= 0 || !c) return undefined;
    return { center: roundPoint(c), radius: r };
  };

  return { ready, groups, place, arc };
}

// ---------------------------------------------------------------- stat translations

/** {n} or {n:format}; the format code is kept as the placeholder's formatter. */
const PLACEHOLDER = /\{(\d*)(?::([^{}]*))?\}/g;
const DEFAULT_FORMAT = "d";

function normalizeStatTranslations(
  raw: RawKinds,
  cfg: NormalizeConfig,
  ctx: Context,
): Record<string, unknown>[] {
  const descriptions = kindOf(raw, "statDescriptions");
  const counts = ctx.summary.statTranslations;
  return Object.keys(descriptions)
    .sort()
    .flatMap((id) => {
      counts.descriptions++;
      const d = obj(descriptions[id]);
      const statIds = list(d.stats).filter((s): s is string => typeof s === "string");
      const all = list(d.variants).map(obj);
      const own = all.filter((v) => v.gemQuality !== true);
      counts.gemQualityVariantsSkipped += all.length - own.length;
      const variants = own
        .map((v) => {
          const limits = list(v.limit).map(list);
          const conditions = statIds.map((_, i) => {
            // PoB: a stat without limit entry accepts any value
            const [lo, hi] = limits[i] ?? [];
            if (lo === "!")
              return { ...(typeof hi === "number" ? { min: hi, max: hi } : {}), negated: true };
            return {
              ...(typeof lo === "number" ? { min: lo } : {}),
              ...(typeof hi === "number" ? { max: hi } : {}),
              negated: false,
            };
          });
          const handlersByStat = new Map<number, string[]>();
          for (const h of list(v.handlers).map(obj)) {
            const k = str(h.k);
            const idx = num(h.v);
            if (k && idx !== undefined)
              handlersByStat.set(idx - 1, [...(handlersByStat.get(idx - 1) ?? []), k]);
          }
          const formatters: string[] = [];
          const text = str(v.text) ?? "";
          const template = text.replace(PLACEHOLDER, (_m, n: string, fmt: string | undefined) => {
            const statIndex = n === "" ? 0 : Number(n);
            const format = fmt !== undefined && fmt.length > 0 ? fmt : DEFAULT_FORMAT;
            formatters.push([format, ...(handlersByStat.get(statIndex) ?? [])].join("|"));
            return `{${String(statIndex)}}`;
          });
          return { conditions, template, formatters };
        })
        .filter((v) => {
          if (v.template.length > 0) return true;
          counts.emptyVariantsSkipped++;
          return false;
        });
      if (statIds.length === 0) {
        counts.withoutStats++;
        return [];
      }
      if (variants.length === 0) {
        counts.withoutVariants++;
        return [];
      }
      return [{ id, statIds, lang: cfg.lang, variants }];
    });
}

// ---------------------------------------------------------------- entry

export function normalizeCatalog(
  raw: RawKinds,
  matchers: { mod: StatMatcher; passiveNode: StatMatcher },
  cfg: NormalizeConfig,
): NormalizeResult {
  const ctx = new Context();
  const tree = normalizeTree(raw, matchers.passiveNode, cfg, ctx);
  const baseItem = normalizeBaseItems(raw, cfg, ctx);
  const mod = normalizeMods(raw, matchers.mod, cfg, ctx);
  const bases = new Map(
    baseItem.map((b) => [String(b.id), new Set(rows(b.tags).map(String))] as const),
  );
  const spawn = spawnIndexOf(mod);
  const nodeIdsByName = new Map<string, string[]>();
  for (const n of tree.passiveNode) {
    if (typeof n.name !== "string") continue; // requireStr already reported it
    const ids = nodeIdsByName.get(String(n.name)) ?? [];
    ids.push(String(n.id));
    nodeIdsByName.set(String(n.name), ids);
  }
  const gem = normalizeGems(raw, ctx);
  const gemIdsByName = new Map<string, string[]>();
  for (const g of gem) {
    if (typeof g.name !== "string") continue; // requireStr already reported it
    const ids = gemIdsByName.get(g.name) ?? [];
    ids.push(String(g.id));
    gemIdsByName.set(g.name, ids);
  }
  const entities: CatalogEntities = {
    baseItem,
    mod,
    craftingAction: [],
    uniqueItem: normalizeUniques(
      raw,
      matchers.mod,
      cfg,
      ctx,
      bases,
      spawn,
      nodeIdsByName,
      gemIdsByName,
    ),
    gem,
    ...tree,
    statTranslation: normalizeStatTranslations(raw, cfg, ctx),
    // from the game data, added with the release (see keywords.ts)
    keyword: [],
  };
  return {
    entities,
    errors: ctx.errors,
    warnings: ctx.warnings,
    unresolved: ctx.unresolved,
    hiddenStatGroups: ctx.hiddenStatGroups,
    summary: ctx.summary,
  };
}
