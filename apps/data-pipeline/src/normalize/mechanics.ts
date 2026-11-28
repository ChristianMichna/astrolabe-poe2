import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  MECHANICS_SCHEMA_VERSION,
  MechanicKey,
  MechanicsIndex,
  type EntityMechanics,
  type LineMechanics,
  type MechanicFacet,
  type MechanicKeyInfo,
  type MechanicNamespace,
  MechanicNamespace as MechanicNamespaceSchema,
} from "@astrolabe/contracts/catalog";
import type { EntityRef } from "@astrolabe/contracts/common";
import type { Json } from "../json.ts";
import type { Finding } from "./catalog.ts";

/*
 * Mechanics index (ADR-0008, F-26): turns PoB's parsed modifiers of every unique, passive and
 * affix line (raw kinds uniqueModifiers, passiveModifiers, modModifiers, written by
 * lua/extract.lua) into facets on mechanic keys. Which PoB tag kind means what is read from
 * config/data-pipeline/mechanics.json; nothing here knows a game fact. Values never leave PoB:
 * only the sign of a modifier is kept.
 */

const relation = z.enum(["requires", "scalesWith"]);

export const mechanicsConfigSchema = z
  .object({
    $comment: z.string().optional(),
    version: z.string().min(1),
    /** PoB tag kind (with `/actor` when the tag names one) → facet. */
    tags: z.record(
      z.string().min(1),
      z
        .object({
          relation,
          namespace: MechanicNamespaceSchema,
          /** Tag fields holding the name: a single value first, then a list field. */
          name: z.array(z.string().min(1)).min(1),
          /** Field appended to the name as `<name>/<qualifier>` (e.g. a rarity). */
          qualifier: z.string().min(1).optional(),
        })
        .strict(),
    ),
    /** Tag kinds that carry no mechanic (scope markers, limits). */
    ignoredTags: z.array(z.string().min(1)),
    /** Modifier names that switch a mechanic on (PoB's `Condition:<var>` flags …). */
    grants: z.array(z.object({ pattern: z.string().min(1), namespace: MechanicNamespaceSchema })),
    /** LIST modifiers whose value names a granted mechanic. */
    listGrants: z.record(
      z.string().min(1),
      z.object({ namespace: MechanicNamespaceSchema, field: z.string().min(1) }),
    ),
    overrideTypes: z.array(z.string().min(1)),
    flagTypes: z.array(z.string().min(1)),
    listTypes: z.array(z.string().min(1)),
    /** Mod flags and keyword flags become `requires modFlag:<name>` facets. */
    modFlags: z.boolean(),
    mentions: z.object({
      $comment: z.string().optional(),
      fromTypes: z.array(z.string().min(1)),
      minTokens: z.int().positive(),
    }),
    usualPolarity: z.object({
      $comment: z.string().optional(),
      generationTypes: z.array(z.string().min(1)).min(1),
      minShare: z.number().gt(0.5).max(1),
      minMods: z.int().positive(),
    }),
    entityNames: z.object({
      $comment: z.string().optional(),
      keystone: z.literal("passiveNode"),
      skill: z.literal("gem"),
    }),
  })
  .strict();
export type MechanicsConfig = z.infer<typeof mechanicsConfigSchema>;

export async function loadMechanicsConfig(
  path: string,
): Promise<{ config: MechanicsConfig; text: string }> {
  const text = await readFile(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON`, { cause: error });
  }
  const parsed = mechanicsConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${path} is invalid: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  return { config: parsed.data, text };
}

type Obj = Record<string, Json>;
/** A validated catalog entity seen as a plain record (fields read here are checked below). */
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const obj = (v: Json | undefined): Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
/** Lua writes empty tables as {}; lists come as arrays. */
const list = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);
const str = (v: Json | undefined): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;

export interface MechanicsInput {
  releaseId: string;
  pobVersion: string;
  raw: Readonly<Record<string, Readonly<Record<string, Json>>>>;
  /** Catalog entities by kind, as normalised (ids, names, generation types). */
  catalog: {
    uniqueItem: readonly unknown[];
    passiveNode: readonly unknown[];
    mod: readonly unknown[];
    gem: readonly unknown[];
  };
  config: MechanicsConfig;
}

export interface MechanicsSummary {
  entities: Record<"uniqueItem" | "passiveNode" | "mod", number>;
  lines: Record<"full" | "partial" | "none", number>;
  keys: number;
  keysWithUsualPolarity: number;
  unresolvedEntityNames: number;
  unknownTags: Record<string, number>;
}

export interface MechanicsResult {
  index: MechanicsIndex;
  warnings: Finding[];
  summary: MechanicsSummary;
}

const RAW_KIND = {
  uniqueItem: "uniqueModifiers",
  passiveNode: "passiveModifiers",
  mod: "modModifiers",
} as const;
type IndexedKind = keyof typeof RAW_KIND;

/** CamelCase tokens of a PoB modifier name ("EnemyFireResist" → Enemy, Fire, Resist). */
export function nameTokens(name: string): string[] {
  return name.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g) ?? [];
}

/** True when `inner` is a run of whole tokens inside `outer` (and not all of it). */
export function containsTokens(outer: readonly string[], inner: readonly string[]): boolean {
  if (inner.length === 0 || inner.length >= outer.length) return false;
  for (let i = 0; i + inner.length <= outer.length; i++) {
    if (inner.every((t, j) => outer[i + j] === t)) return true;
  }
  return false;
}

interface RawMod {
  name: string;
  type: string;
  sign?: "positive" | "negative" | "zero";
  list: Obj;
  flags: string[];
  keywordFlags: string[];
  tags: Obj[];
}

function rawMods(line: Obj): RawMod[] | undefined {
  if (!Array.isArray(line.mods)) return line.mods === undefined ? undefined : [];
  return line.mods.map((m) => {
    const o = obj(m);
    const sign = str(o.sign);
    return {
      name: str(o.name) ?? "",
      type: str(o.type) ?? "",
      ...(sign === "positive" || sign === "negative" || sign === "zero" ? { sign } : {}),
      list: obj(o.list),
      flags: list(o.flags).filter((f): f is string => typeof f === "string"),
      keywordFlags: list(o.keywordFlags).filter((f): f is string => typeof f === "string"),
      tags: list(o.tags).map(obj),
    };
  });
}

/** Builds the mechanics index of a release from the raw modifier kinds. */
export function buildMechanicsIndex(input: MechanicsInput): MechanicsResult {
  const { config } = input;
  const warnings: Finding[] = [];
  const summary: MechanicsSummary = {
    entities: { uniqueItem: 0, passiveNode: 0, mod: 0 },
    lines: { full: 0, partial: 0, none: 0 },
    keys: 0,
    keysWithUsualPolarity: 0,
    unresolvedEntityNames: 0,
    unknownTags: {},
  };
  const grants = config.grants.map((g) => ({ re: new RegExp(g.pattern), namespace: g.namespace }));
  const ignored = new Set(config.ignoredTags);

  // names → ids for keystone/skill keys; several matches stay unresolved, never picked
  const idsByName = (entities: readonly unknown[]) => {
    const map = new Map<string, string[]>();
    for (const e of entities.map(rec)) {
      if (typeof e.name !== "string" || typeof e.id !== "string") continue;
      map.set(e.name, [...(map.get(e.name) ?? []), e.id]);
    }
    return map;
  };
  const nodeIdsByName = idsByName(input.catalog.passiveNode);
  const gemIdsByName = idsByName(input.catalog.gem);
  const gemIdsByEffect = new Map<string, string[]>();
  for (const [gemId, g] of Object.entries(input.raw.gems ?? {})) {
    const effect = str(obj(g).grantedEffectId);
    if (effect) gemIdsByEffect.set(effect, [...(gemIdsByEffect.get(effect) ?? []), gemId]);
  }
  const known: Record<IndexedKind, Set<string>> = {
    uniqueItem: new Set(input.catalog.uniqueItem.map((e) => String(rec(e).id))),
    passiveNode: new Set(input.catalog.passiveNode.map((e) => String(rec(e).id))),
    mod: new Set(input.catalog.mod.map((e) => String(rec(e).id))),
  };

  const resolveEntity = (
    namespace: MechanicNamespace,
    name: string,
    byId: boolean,
    where: { kind: string; id: string },
  ): EntityRef | undefined => {
    const ids =
      namespace === "keystone"
        ? nodeIdsByName.get(name)
        : byId
          ? gemIdsByEffect.get(name)
          : gemIdsByName.get(name);
    if (ids?.length === 1 && ids[0] !== undefined) {
      return {
        kind: config.entityNames[namespace === "keystone" ? "keystone" : "skill"],
        id: ids[0],
      };
    }
    summary.unresolvedEntityNames++;
    warnings.push({
      ...where,
      message: `${namespace} "${name}" matches ${String(ids?.length ?? 0)} catalog entities; the facet has no entity id`,
    });
    return undefined;
  };

  const keyOf = (namespace: MechanicNamespace, name: string): MechanicKey | undefined => {
    const parsed = MechanicKey.safeParse(`${namespace}:${name}`);
    return parsed.success ? parsed.data : undefined;
  };

  /** Facets of one PoB modifier (position `index` in its line). */
  const facetsOf = (
    mod: RawMod,
    index: number,
    where: { kind: string; id: string },
  ): MechanicFacet[] => {
    const out: MechanicFacet[] = [];
    const push = (
      rel: MechanicFacet["relation"],
      namespace: MechanicNamespace,
      name: string,
      extra: Partial<MechanicFacet> = {},
    ) => {
      const key = keyOf(namespace, name);
      if (key === undefined) {
        warnings.push({ ...where, message: `unusable ${namespace} name ${JSON.stringify(name)}` });
        return;
      }
      out.push({ relation: rel, key, modifier: index, ...extra });
    };
    if (mod.name === "") {
      warnings.push({ ...where, message: "PoB modifier without name skipped" });
      return out;
    }
    const pobModType = /^[A-Za-z]+$/.test(mod.type) ? { pobModType: mod.type } : {};
    const isFlag = config.flagTypes.includes(mod.type);
    const isList = config.listTypes.includes(mod.type);
    const granted = grants
      .map((g) => ({ g, m: g.re.exec(mod.name) }))
      .find((x) => x.m?.[1] !== undefined);
    const listGrant = isList ? config.listGrants[mod.name] : undefined;
    if (granted?.m?.[1] !== undefined && mod.sign !== "negative") {
      push("grants", granted.g.namespace, granted.m[1], pobModType);
    } else if (listGrant !== undefined) {
      const name = str(mod.list[listGrant.field]);
      if (name === undefined) {
        warnings.push({ ...where, message: `${mod.name} without ${listGrant.field}` });
      } else {
        const entity =
          listGrant.namespace === "keystone" || listGrant.namespace === "skill"
            ? resolveEntity(listGrant.namespace, name, listGrant.field === "skillId", where)
            : undefined;
        push("grants", listGrant.namespace, name, {
          ...pobModType,
          ...(entity === undefined ? {} : { entity }),
        });
      }
    } else if (config.overrideTypes.includes(mod.type)) {
      push("overrides", "mod", mod.name, pobModType);
    } else {
      const polarity = isFlag
        ? "flag"
        : isList
          ? "list"
          : mod.sign === "positive" || mod.sign === "negative"
            ? mod.sign
            : undefined;
      if (polarity === undefined) {
        // a zero or missing value changes nothing PoB would show; the line keeps its other facets
        warnings.push({
          ...where,
          message: `${mod.name} (${mod.type}) has no sign; no effect facet`,
        });
      } else {
        push("effect", "mod", mod.name, { ...pobModType, polarity });
      }
    }
    for (const tag of mod.tags) {
      const type = str(tag.type);
      if (type === undefined) continue;
      const actor = str(tag.actor);
      const label = actor === undefined ? type : `${type}/${actor}`;
      // a tag naming the player is the plain tag; any other actor needs its own config entry
      const rule =
        config.tags[label] ??
        (actor === undefined || actor === "player" ? config.tags[type] : undefined);
      if (rule === undefined) {
        if (!ignored.has(label) && !ignored.has(type)) {
          summary.unknownTags[label] = (summary.unknownTags[label] ?? 0) + 1;
        }
        continue;
      }
      const names = rule.name.flatMap((field) => {
        const v = tag[field];
        return typeof v === "string"
          ? [v]
          : list(v).filter((x): x is string => typeof x === "string");
      });
      const qualifier = rule.qualifier === undefined ? undefined : str(tag[rule.qualifier]);
      for (const raw of names) {
        const name = qualifier === undefined ? raw : `${raw}/${qualifier}`;
        const entity =
          rule.namespace === "skill"
            ? resolveEntity("skill", raw, rule.name[0] === "skillId", where)
            : undefined;
        push(rule.relation, rule.namespace, name, entity === undefined ? {} : { entity });
      }
    }
    if (config.modFlags) {
      for (const flag of [...mod.flags, ...mod.keywordFlags]) push("requires", "modFlag", flag);
    }
    return out;
  };

  const entities: EntityMechanics[] = [];
  for (const kind of Object.keys(RAW_KIND) as IndexedKind[]) {
    const raw = input.raw[RAW_KIND[kind]];
    if (raw === undefined) throw new Error(`snapshot has no ${RAW_KIND[kind]} shard`);
    for (const id of Object.keys(raw).sort()) {
      if (!known[kind].has(id)) {
        warnings.push({ kind, id, message: "modifiers for an entity the catalog does not have" });
        continue;
      }
      const lines: LineMechanics[] = [];
      for (const l of list(obj(raw[id]).lines).map(obj)) {
        const text = str(l.text);
        const line = l.line;
        if (text === undefined || typeof line !== "number") continue;
        const where = { kind, id };
        const parseError = str(l.parseError);
        if (parseError !== undefined) {
          warnings.push({
            ...where,
            message: `PoB's mod parser failed on line ${String(line)}: ${parseError}`,
          });
        }
        const mods = parseError === undefined ? rawMods(l) : undefined;
        const facets = (mods ?? []).flatMap((m, i) => facetsOf(m, i, where));
        const unparsed = str(l.extra);
        const support =
          mods === undefined || (mods.length === 0 && unparsed !== undefined)
            ? "none"
            : unparsed !== undefined
              ? "partial"
              : "full";
        summary.lines[support]++;
        const variants = list(l.variants).map(String);
        lines.push({
          line,
          text: text.slice(0, 1000),
          ...(variants.length > 0 ? { variantIds: variants } : {}),
          support,
          facets: support === "none" ? [] : dedupe(facets),
          ...(support !== "full" && unparsed !== undefined
            ? { unparsed: unparsed.slice(0, 500) }
            : {}),
        });
      }
      if (lines.length === 0) continue;
      summary.entities[kind]++;
      entities.push({ ref: { kind, id }, lines });
    }
  }

  addMentions(entities, config);

  const keys = keyInfos(entities, input.catalog.mod, config);
  summary.keys = keys.length;
  summary.keysWithUsualPolarity = keys.filter((k) => k.usualPolarity !== undefined).length;
  const parsed = MechanicsIndex.safeParse({
    schemaVersion: MECHANICS_SCHEMA_VERSION,
    dataReleaseId: input.releaseId,
    pobVersion: input.pobVersion,
    keys,
    entities,
  });
  if (!parsed.success) {
    throw new Error(`mechanics index violates the contract: ${z.prettifyError(parsed.error)}`, {
      cause: parsed.error,
    });
  }
  return { index: parsed.data, warnings, summary };
}

function dedupe(facets: MechanicFacet[]): MechanicFacet[] {
  const seen = new Set<string>();
  return facets.filter((f) => {
    const k = JSON.stringify([f.relation, f.key, f.modifier, f.polarity ?? null]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * `mentions`: a rule modifier (flag or list) whose name contains, as whole tokens, the name of an
 * effect key elsewhere in the release. PoB evaluates such modifiers in code; the link is a hint.
 */
function addMentions(entities: EntityMechanics[], config: MechanicsConfig): void {
  const effectNames = new Map<string, string[]>();
  for (const e of entities)
    for (const l of e.lines)
      for (const f of l.facets)
        if (f.relation === "effect" && f.key.startsWith("mod:")) {
          const name = f.key.slice(4);
          const tokens = nameTokens(name);
          if (tokens.length >= config.mentions.minTokens) effectNames.set(name, tokens);
        }
  const from = new Set(config.mentions.fromTypes);
  for (const e of entities)
    for (const l of e.lines) {
      const extra: MechanicFacet[] = [];
      for (const f of l.facets) {
        if (f.relation !== "effect" || f.pobModType === undefined || !from.has(f.pobModType))
          continue;
        const own = f.key.slice(4);
        const tokens = nameTokens(own);
        for (const [name, inner] of effectNames) {
          if (name !== own && containsTokens(tokens, inner)) {
            extra.push({
              relation: "mentions",
              key: MechanicKey.parse(`mod:${name}`),
              modifier: f.modifier,
            });
          }
        }
      }
      if (extra.length > 0) l.facets.push(...extra.sort((a, b) => a.key.localeCompare(b.key)));
    }
}

/** Every key used, with its usual sign over the rollable affix mods. */
function keyInfos(
  entities: readonly EntityMechanics[],
  mods: readonly unknown[],
  config: MechanicsConfig,
): MechanicKeyInfo[] {
  const rollable = new Set(
    mods
      .map(rec)
      .filter((m) => config.usualPolarity.generationTypes.includes(String(m.generationType)))
      .map((m) => String(m.id)),
  );
  const signs = new Map<string, { positive: number; negative: number }>();
  const entityOf = new Map<string, EntityRef>();
  const all = new Set<string>();
  for (const e of entities) {
    const counted = new Set<string>();
    for (const l of e.lines)
      for (const f of l.facets) {
        all.add(f.key);
        if (f.entity !== undefined) entityOf.set(f.key, f.entity);
        if (
          e.ref.kind === "mod" &&
          rollable.has(e.ref.id) &&
          f.relation === "effect" &&
          (f.polarity === "positive" || f.polarity === "negative") &&
          !counted.has(f.key)
        ) {
          counted.add(f.key); // one vote per mod
          const s = signs.get(f.key) ?? { positive: 0, negative: 0 };
          s[f.polarity]++;
          signs.set(f.key, s);
        }
      }
  }
  return [...all].sort().map((key) => {
    const s = signs.get(key);
    const total = s === undefined ? 0 : s.positive + s.negative;
    let usualPolarity: "positive" | "negative" | undefined;
    if (s !== undefined && total >= config.usualPolarity.minMods) {
      if (s.positive / total >= config.usualPolarity.minShare) usualPolarity = "positive";
      else if (s.negative / total >= config.usualPolarity.minShare) usualPolarity = "negative";
    }
    const entity = entityOf.get(key);
    return {
      key: MechanicKey.parse(key),
      ...(usualPolarity === undefined ? {} : { usualPolarity }),
      ...(entity === undefined ? {} : { entity }),
    };
  });
}
