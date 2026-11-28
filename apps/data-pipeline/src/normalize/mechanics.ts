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
  splitMechanicKey,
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
    /** Boolean switches of a tag that change its meaning, as a name prefix (neg → "Not"). */
    tagFlags: z.record(z.string().min(1), z.string().regex(/^[A-Za-z]+$/)),
    /** Switches that do not change what a tag names (e.g. how PoB rounds). */
    ignoredTagFlags: z.array(z.string().min(1)),
    /** LIST modifiers whose value names a granted mechanic. */
    listGrants: z.record(
      z.string().min(1),
      z.object({ namespace: MechanicNamespaceSchema, field: z.string().min(1) }),
    ),
    /**
     * LIST modifiers that wrap another modifier (PoB applies it to someone else, e.g. enemies).
     * The wrapped modifier's facets replace the wrapper's effect; their names get `prefix/`
     * in the `prefixNamespaces`, unless `namespaces` moves the facet to another namespace.
     */
    wrappers: z
      .object({
        $comment: z.string().optional(),
        modifiers: z.record(
          z.string().min(1),
          z
            .object({
              prefix: z.string().regex(/^[A-Za-z]+$/),
              namespaces: z
                .partialRecord(MechanicNamespaceSchema, MechanicNamespaceSchema)
                .default({}),
            })
            .strict(),
        ),
      })
      .strict(),
    prefixNamespaces: z.array(MechanicNamespaceSchema),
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
      /** Passive node kinds (`PassiveNode.kind`) a keystone name may resolve to. */
      keystoneNodeKinds: z.array(z.string().min(1)).min(1),
      skill: z.literal("gem"),
    }),
    /** Limits that make the release fail instead of shipping a hollow index. */
    gate: z.object({
      $comment: z.string().optional(),
      /** Largest share of lines PoB does not calculate at all. */
      maxNoneShare: z.number().min(0).max(1),
      /** Largest share of lines with a PoB part the config could not map (unknown tag …). */
      maxUnmappedShare: z.number().min(0).max(1),
      /** Smallest share of catalog entities of each indexed kind that have an index entry. */
      minCoverage: z.number().min(0).max(1),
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
  /** Catalog entities of each kind without any index entry (no PoB lines). */
  missing: Record<"uniqueItem" | "passiveNode" | "mod", number>;
  lines: Record<"full" | "partial" | "none", number>;
  /** Lines where part of PoB's parse could not be mapped to facets (see warnings). */
  linesWithUnmappedParts: number;
  /** Lines PoB parses completely that still carry no facet. */
  fullLinesWithoutFacets: number;
  keys: number;
  keysWithUsualPolarity: number;
  unresolvedEntityNames: number;
  unknownTags: Record<string, number>;
}

export interface MechanicsResult {
  index: MechanicsIndex;
  warnings: Finding[];
  /** Gate failures (config `gate`); the release must not ship with them. */
  errors: Finding[];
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
  /** Fields the extractor could not carry over (lua/extract.lua `dropped`). */
  dropped: string[];
  name: string;
  type: string;
  sign?: "positive" | "negative" | "zero" | "mixed";
  list: Obj;
  flags: string[];
  keywordFlags: string[];
  tags: Obj[];
}

/** Raw mods of a line; `undefined` = PoB has no parse, `"invalid"` = not what the extractor writes. */
function rawMods(line: Obj): RawMod[] | undefined | "invalid" {
  if (line.mods === undefined) return undefined;
  // Lua writes an empty list as {}
  if (!Array.isArray(line.mods)) {
    return typeof line.mods === "object" &&
      line.mods !== null &&
      Object.keys(line.mods).length === 0
      ? []
      : "invalid";
  }
  return line.mods.map(rawMod);
}

function rawMod(m: Json | undefined): RawMod {
  const o = obj(m);
  const sign = str(o.sign);
  return {
    dropped: list(o.dropped).map(String),
    name: str(o.name) ?? "",
    type: str(o.type) ?? "",
    ...(sign === "positive" || sign === "negative" || sign === "zero" || sign === "mixed"
      ? { sign }
      : {}),
    list: obj(o.list),
    flags: list(o.flags).filter((f): f is string => typeof f === "string"),
    keywordFlags: list(o.keywordFlags).filter((f): f is string => typeof f === "string"),
    tags: list(o.tags).map(obj),
  };
}

/** Builds the mechanics index of a release from the raw modifier kinds. */
export function buildMechanicsIndex(input: MechanicsInput): MechanicsResult {
  const { config } = input;
  const warnings: Finding[] = [];
  const summary: MechanicsSummary = {
    entities: { uniqueItem: 0, passiveNode: 0, mod: 0 },
    missing: { uniqueItem: 0, passiveNode: 0, mod: 0 },
    lines: { full: 0, partial: 0, none: 0 },
    linesWithUnmappedParts: 0,
    fullLinesWithoutFacets: 0,
    keys: 0,
    keysWithUsualPolarity: 0,
    unresolvedEntityNames: 0,
    unknownTags: {},
  };
  // problems are aggregated per kind of problem, with a few example entities each
  const issues = new Map<string, { count: number; examples: string[] }>();
  const note = (problem: string, where: { kind: string; id: string }) => {
    const entry = issues.get(problem) ?? { count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 5) entry.examples.push(`${where.kind} ${where.id}`);
    issues.set(problem, entry);
  };
  let unmappedCount = 0;
  const unmapped = (problem: string, where: { kind: string; id: string }) => {
    unmappedCount++;
    note(problem, where);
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
  const keystoneKinds = new Set(config.entityNames.keystoneNodeKinds);
  const nodeIdsByName = idsByName(
    input.catalog.passiveNode.filter((n) => keystoneKinds.has(String(rec(n).kind))),
  );
  const gemIdsByName = idsByName(input.catalog.gem);
  const gemIdsByEffect = new Map<string, string[]>();
  const rawGems = input.raw.gems;
  if (rawGems === undefined) throw new Error("snapshot has no gems shard (needed for skill ids)");
  // the catalog id of a gem is PoB's gameId, not the key of PoB's gem table
  const catalogGemIds = new Set(
    input.catalog.gem.map((e) => rec(e).id).filter((id): id is string => typeof id === "string"),
  );
  for (const [pobKey, g] of Object.entries(rawGems)) {
    const effect = str(obj(g).grantedEffectId);
    const gameId = str(obj(g).gameId);
    if (effect === undefined) continue;
    if (gameId === undefined || !catalogGemIds.has(gameId)) {
      note("PoB gem without a catalog gameId; its granted effect stays unresolved", {
        kind: "gem",
        id: pobKey,
      });
      continue;
    }
    gemIdsByEffect.set(effect, [...(gemIdsByEffect.get(effect) ?? []), gameId]);
  }
  const idsOf = (entities: readonly unknown[]): Set<string> =>
    new Set(entities.map((e) => rec(e).id).filter((id): id is string => typeof id === "string"));
  const known: Record<IndexedKind, Set<string>> = {
    uniqueItem: idsOf(input.catalog.uniqueItem),
    passiveNode: idsOf(input.catalog.passiveNode),
    mod: idsOf(input.catalog.mod),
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
    note(
      `${namespace} "${name}" matches ${String(ids?.length ?? 0)} catalog entities; the facet has no entity id`,
      where,
    );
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
        unmapped(`unusable ${namespace} name ${JSON.stringify(name)}`, where);
        return;
      }
      out.push({ relation: rel, key, modifier: index, ...extra });
    };
    if (mod.name === "") {
      unmapped("PoB modifier without name skipped", where);
      return out;
    }
    for (const field of mod.dropped) {
      // "tag.<kind>.<field>": fields of ignored tag kinds are not needed
      const tagKind = /^tag\.([^.]+)\./.exec(field)?.[1];
      if (tagKind !== undefined && ignored.has(tagKind)) continue;
      unmapped(`extractor could not carry ${field}`, where);
    }
    const pobModType = /^[A-Za-z]+$/.test(mod.type) ? { pobModType: mod.type } : {};
    if (mod.type !== "" && pobModType.pobModType === undefined) {
      note(`PoB modifier type ${JSON.stringify(mod.type)} is not a plain name; left out`, where);
    }
    const isFlag = config.flagTypes.includes(mod.type);
    const isList = config.listTypes.includes(mod.type);
    const granted = grants
      .map((g) => ({ g, m: g.re.exec(mod.name) }))
      .find((x) => x.m?.[1] !== undefined);
    const listGrant = isList ? config.listGrants[mod.name] : undefined;
    const wrapper = isList ? config.wrappers.modifiers[mod.name] : undefined;
    const wrapped = isList && mod.list.mod !== undefined ? rawMod(mod.list.mod) : undefined;
    if (wrapped !== undefined && wrapper === undefined) {
      unmapped(`LIST ${mod.name} wraps a modifier but is not in config wrappers`, where);
    }
    if (wrapper !== undefined && wrapped === undefined) {
      unmapped(`LIST ${mod.name} without the wrapped modifier`, where);
    }
    if (wrapper !== undefined && wrapped !== undefined) {
      for (const inner of facetsOf(wrapped, index, where)) {
        const { namespace, name } = splitMechanicKey(inner.key);
        const moved = wrapper.namespaces[namespace];
        const key =
          moved !== undefined
            ? keyOf(moved, name)
            : config.prefixNamespaces.includes(namespace)
              ? keyOf(namespace, `${wrapper.prefix}/${name}`)
              : inner.key;
        if (key === undefined) unmapped(`unusable wrapped key for ${inner.key}`, where);
        else out.push({ ...inner, key });
      }
    } else if (granted?.m?.[1] !== undefined && mod.sign !== "negative") {
      push("grants", granted.g.namespace, granted.m[1], pobModType);
    } else if (listGrant !== undefined) {
      const name = str(mod.list[listGrant.field]);
      if (name === undefined) {
        unmapped(`${mod.name} without ${listGrant.field}`, where);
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
          : mod.sign === "positive" || mod.sign === "negative" || mod.sign === "mixed"
            ? mod.sign
            : undefined;
      if (polarity === undefined) {
        // a zero or missing value: the line keeps its other facets, the gap is counted
        unmapped(`${mod.type} modifier without sign: no effect facet`, where);
      } else {
        push("effect", "mod", mod.name, { ...pobModType, polarity });
      }
    }
    for (const tag of mod.tags) {
      const type = str(tag.type);
      if (type === undefined) {
        unmapped("PoB tag without type", where);
        continue;
      }
      const actor = str(tag.actor);
      const label = actor === undefined ? type : `${type}/${actor}`;
      // a tag naming the player is the plain tag; any other actor needs its own config entry
      const rule =
        config.tags[label] ??
        (actor === undefined || actor === "player" ? config.tags[type] : undefined);
      if (rule === undefined) {
        if (!ignored.has(label) && !ignored.has(type)) {
          summary.unknownTags[label] = (summary.unknownTags[label] ?? 0) + 1;
          unmapped(`PoB tag kind ${label} is not in config/data-pipeline/mechanics.json`, where);
        }
        continue;
      }
      // boolean switches of a tag: a known one changes the name (neg → "Not/X"), any other
      // true switch is reported, because it may change what the tag means
      let prefix = "";
      for (const [field, value] of Object.entries(tag)) {
        if (value !== true) continue;
        const flagPrefix = config.tagFlags[field];
        if (flagPrefix !== undefined) prefix += `${flagPrefix}/`;
        else if (!config.ignoredTagFlags.includes(field)) {
          unmapped(`PoB tag ${label} with unknown switch ${field}`, where);
        }
      }
      const names = rule.name.flatMap((field) => {
        const v = tag[field];
        const found =
          typeof v === "string" ? [v] : list(v).filter((x): x is string => typeof x === "string");
        return found.map((name) => ({ field, name }));
      });
      if (names.length === 0) unmapped(`PoB tag ${label} without ${rule.name.join("/")}`, where);
      const qualifier = rule.qualifier === undefined ? undefined : str(tag[rule.qualifier]);
      for (const { field, name: raw } of names) {
        const name = `${prefix}${qualifier === undefined ? raw : `${raw}/${qualifier}`}`;
        // a negated requirement names no entity: it asks for anything but that skill
        const entity =
          rule.namespace === "skill" && prefix === ""
            ? resolveEntity("skill", raw, field === "skillId", where)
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
    const indexed = new Set<string>();
    for (const id of Object.keys(raw).sort()) {
      if (!known[kind].has(id)) {
        note("modifiers for an entity the catalog does not have", { kind, id });
        continue;
      }
      const lines: LineMechanics[] = [];
      for (const l of list(obj(raw[id]).lines).map(obj)) {
        const where = { kind, id };
        const text = str(l.text);
        const line = l.line;
        if (text === undefined || typeof line !== "number" || !Number.isInteger(line) || line < 0) {
          note("raw line without text or line number (extractor contract broken)", where);
          continue;
        }
        const parseError = str(l.parseError);
        if (parseError !== undefined) note(`PoB's mod parser failed: ${parseError}`, where);
        let mods = parseError === undefined ? rawMods(l) : undefined;
        if (mods === "invalid") {
          note("raw mods are neither a list nor empty (extractor contract broken)", where);
          mods = undefined;
        }
        const rangeIssue = str(l.rangeIssue);
        if (rangeIssue !== undefined) note(`sign check over the roll range: ${rangeIssue}`, where);
        const before = unmappedCount;
        const facets = (mods ?? []).flatMap((m, i) => facetsOf(m, i, where));
        if (unmappedCount > before) summary.linesWithUnmappedParts++;
        if (text.length > MAX_TEXT)
          note(`line text longer than ${String(MAX_TEXT)} characters cut`, where);
        // a parser failure is PoB's own message: kept with the line so it is found there
        const unparsed =
          str(l.extra) ?? (parseError === undefined ? undefined : `parser error: ${parseError}`);
        if (unparsed !== undefined && unparsed.length > MAX_UNPARSED)
          note(`unparsed rest longer than ${String(MAX_UNPARSED)} characters cut`, where);
        const support =
          mods === undefined || (mods.length === 0 && unparsed !== undefined)
            ? "none"
            : unparsed !== undefined
              ? "partial"
              : "full";
        summary.lines[support]++;
        // PoB understood the line but it yields no facet (e.g. a choice PoB resolves later)
        if (support === "full" && facets.length === 0) summary.fullLinesWithoutFacets++;
        const variants = list(l.variants).map(String);
        lines.push({
          line,
          text: text.slice(0, MAX_TEXT),
          ...(variants.length > 0 ? { variantIds: variants } : {}),
          support,
          facets: support === "none" ? [] : dedupe(facets),
          ...(support !== "full" && unparsed !== undefined
            ? { unparsed: unparsed.slice(0, MAX_UNPARSED) }
            : {}),
        });
      }
      if (lines.length === 0) continue;
      summary.entities[kind]++;
      indexed.add(id);
      entities.push({ ref: { kind, id }, lines });
    }
    // entities without PoB lines are expected (e.g. a passive without stats); counted and gated
    summary.missing[kind] = [...known[kind]].filter((id) => !indexed.has(id)).length;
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
  for (const [problem, { count, examples }] of [...issues].sort(([a], [b]) => a.localeCompare(b))) {
    warnings.push({
      kind: "mechanics",
      id: problem,
      message: `${String(count)}x, e.g. ${examples.join("; ")}`,
    });
  }
  return { index: parsed.data, warnings, errors: gateErrors(summary, config), summary };
}

const MAX_TEXT = 1000;
const MAX_UNPARSED = 500;

/** Gate of config `gate`: a hollow index fails the release instead of shipping. */
function gateErrors(summary: MechanicsSummary, config: MechanicsConfig): Finding[] {
  const out: Finding[] = [];
  const lines = summary.lines.full + summary.lines.partial + summary.lines.none;
  const share = (n: number) => (lines === 0 ? 1 : n / lines);
  if (lines === 0) out.push({ kind: "mechanics", id: "lines", message: "the index has no lines" });
  if (share(summary.lines.none) > config.gate.maxNoneShare) {
    out.push({
      kind: "mechanics",
      id: "gate.maxNoneShare",
      message: `${String(summary.lines.none)} of ${String(lines)} lines are not calculated by PoB, above the limit ${String(config.gate.maxNoneShare)}`,
    });
  }
  if (share(summary.linesWithUnmappedParts) > config.gate.maxUnmappedShare) {
    out.push({
      kind: "mechanics",
      id: "gate.maxUnmappedShare",
      message: `${String(summary.linesWithUnmappedParts)} of ${String(lines)} lines have parts the config cannot map (see warnings), above the limit ${String(config.gate.maxUnmappedShare)}`,
    });
  }
  for (const kind of Object.keys(summary.entities) as (keyof MechanicsSummary["entities"])[]) {
    const total = summary.entities[kind] + summary.missing[kind];
    if (total > 0 && summary.entities[kind] / total < config.gate.minCoverage) {
      out.push({
        kind: "mechanics",
        id: `gate.minCoverage.${kind}`,
        message: `only ${String(summary.entities[kind])} of ${String(total)} ${kind} entities are in the index, below ${String(config.gate.minCoverage)}`,
      });
    }
  }
  return out;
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
  // a mod whose roll range crosses zero votes for neither sign
  const signs = new Map<string, { positive: number; negative: number; mixed: number }>();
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
          (f.polarity === "positive" || f.polarity === "negative" || f.polarity === "mixed") &&
          !counted.has(f.key)
        ) {
          counted.add(f.key); // one vote per mod
          const s = signs.get(f.key) ?? { positive: 0, negative: 0, mixed: 0 };
          s[f.polarity]++;
          signs.set(f.key, s);
        }
      }
  }
  return [...all].sort().map((key) => {
    const s = signs.get(key);
    const total = s === undefined ? 0 : s.positive + s.negative + s.mixed;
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
