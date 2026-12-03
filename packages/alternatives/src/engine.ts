import type {
  Alternative,
  AlternativeReason,
  AlternativeRef,
  AlternativesLookupInput,
} from "@astrolabe/contracts/alternatives";
import type {
  BaseItem,
  Gem,
  MechanicKey,
  MechanicsIndex,
  Mod,
  UniqueItem,
} from "@astrolabe/contracts/catalog";
import type { StatId } from "@astrolabe/contracts/common";
import type { AlternativesConfig, FeatureGroup } from "./config.js";
import { AlternativesInputError } from "./errors.js";

/*
 * Similarity of catalog entities by the evidence the release itself carries. Every feature group
 * is a set of tokens (stat ids, tags, mechanics keys, ...); two entities are as close in a group as
 * the weighted Jaccard of their sets, where a token weighs ln(N / df): a token every entity of the
 * kind has says nothing, a rare one a lot. The groups are combined with the weights of
 * config/alternatives/similarity.json. No game knowledge lives here.
 */

type Kind = AlternativeRef["kind"];

/** Groups whose shared tokens count as evidence (the others only shape the score). */
const EVIDENCE_GROUPS: readonly FeatureGroup[] = ["stat", "tag", "mechanic", "property"];

interface Features {
  ref: AlternativeRef;
  name: string;
  /** Pool the entity is compared in: the item class of items, `*` for gems. */
  pool: string;
  /** Gem kind or item class label for the `sameKind`/`sameItemClass` reasons. */
  classification: string;
  tokens: Partial<Record<FeatureGroup, ReadonlySet<string>>>;
  level?: number;
}

export interface AlternativesCatalog {
  uniques: readonly UniqueItem[];
  bases: readonly BaseItem[];
  /** Only needed for the stat ids of base implicits; absent mods = implicits do not count. */
  mods?: readonly Mod[];
  gems: readonly Gem[];
  /** The release's mechanics index; absent = `mechanics: "unavailable"`. */
  mechanics?: MechanicsIndex | undefined;
}

export interface PreparedAlternatives {
  readonly config: AlternativesConfig;
  readonly mechanics: "used" | "unavailable";
  readonly byKind: ReadonlyMap<Kind, readonly Features[]>;
  readonly byRef: ReadonlyMap<string, Features>;
  /** Token (`group\0token`) -> entities that have it, per pool (`poolKey`). */
  readonly postings: ReadonlyMap<string, ReadonlyMap<string, readonly Features[]>>;
  /** `ln(N / df)` per pool and token: rarity among the entities the subject is compared with. */
  readonly idf: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

export interface AlternativesResult {
  subject: AlternativeRef;
  name: string;
  alternatives: Alternative[];
  nextOffset?: number;
}

const refKey = (kind: Kind, id: string): string => `${kind}\u0000${id}`;
const poolKey = (f: Features): string => `${f.ref.kind}\u0000${f.pool}`;
const tokenKey = (group: FeatureGroup, token: string): string => `${group}\u0000${token}`;

function set(values: Iterable<string>): ReadonlySet<string> {
  return new Set(values);
}

function uniqueFeatures(
  unique: UniqueItem,
  base: BaseItem | undefined,
  mechanics: ReadonlyMap<string, ReadonlySet<string>>,
  currentVariantName: string | undefined,
): Features {
  const stats = new Set<string>();
  const currentVariantId =
    currentVariantName === undefined
      ? undefined
      : unique.variants.find((v) => v.name === currentVariantName)?.id;
  for (const line of unique.mods) {
    if (
      currentVariantId !== undefined &&
      line.variantIds !== undefined &&
      !line.variantIds.includes(currentVariantId)
    )
      continue;
    for (const s of line.stats) stats.add(s.statId);
  }
  const level = base?.requirements.level;
  return {
    ref: { kind: "uniqueItem", id: unique.id },
    name: unique.name,
    pool: base?.itemClass ?? "",
    classification: base?.itemClass ?? "",
    tokens: {
      base: set([unique.baseItemId]),
      stat: stats,
      tag: set(base?.tags ?? []),
      mechanic: mechanics.get(unique.id) ?? set([]),
    },
    ...(level === undefined ? {} : { level }),
  };
}

function baseFeatures(base: BaseItem, mods: ReadonlyMap<string, Mod>): Features {
  const implicit = new Set<string>();
  for (const modId of base.implicitModIds)
    for (const s of mods.get(modId)?.stats ?? []) implicit.add(s.statId);
  const property = new Set<string>(Object.keys(base.properties));
  for (const [attr, value] of Object.entries(base.requirements.attributes))
    if (value > 0) property.add(`requires:${attr}`);
  return {
    ref: { kind: "baseItem", id: base.id },
    name: base.name,
    pool: base.itemClass,
    classification: base.itemClass,
    tokens: { stat: implicit, tag: set(base.tags), property },
    ...(base.requirements.level === undefined ? {} : { level: base.requirements.level }),
  };
}

function gemFeatures(gem: Gem): Features {
  const stats = new Set<string>();
  for (const level of gem.levels) for (const statId of Object.keys(level.stats)) stats.add(statId);
  const level = gem.levels[0]?.requirements.level;
  return {
    ref: { kind: "gem", id: gem.id },
    name: gem.name,
    pool: "*",
    classification: gem.kind,
    tokens: { kind: set([gem.kind]), stat: stats, tag: set(gem.tags) },
    ...(level === undefined ? {} : { level }),
  };
}

function mechanicKeysOf(index: MechanicsIndex | undefined): Map<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  for (const entity of index?.entities ?? []) {
    if (entity.ref.kind !== "uniqueItem") continue;
    const keys = new Set<string>();
    for (const line of entity.lines)
      if (line.support !== "none") for (const facet of line.facets) keys.add(facet.key);
    out.set(entity.ref.id, keys);
  }
  return out;
}

/** Builds the feature sets and weights of one release; call once per release and share. */
export function prepareAlternatives(
  catalog: AlternativesCatalog,
  config: AlternativesConfig,
): PreparedAlternatives {
  const baseById = new Map(catalog.bases.map((b) => [b.id as string, b]));
  const modById = new Map((catalog.mods ?? []).map((m) => [m.id as string, m]));
  const mechanics = mechanicKeysOf(catalog.mechanics);
  const byKind = new Map<Kind, Features[]>([
    [
      "uniqueItem",
      catalog.uniques.map((u) =>
        uniqueFeatures(u, baseById.get(u.baseItemId), mechanics, config.currentVariantName),
      ),
    ],
    [
      "baseItem",
      catalog.bases
        .filter((b) => !b.tags.some((t) => config.excludedBaseTags.includes(t)))
        .map((b) => baseFeatures(b, modById)),
    ],
    ["gem", catalog.gems.map(gemFeatures)],
  ]);
  const byRef = new Map<string, Features>();
  const postings = new Map<string, Map<string, Features[]>>();
  for (const [kind, entities] of byKind) {
    for (const entity of entities) {
      byRef.set(refKey(kind, entity.ref.id), entity);
      const pool = postings.get(poolKey(entity)) ?? new Map<string, Features[]>();
      postings.set(poolKey(entity), pool);
      for (const [group, tokens] of Object.entries(entity.tokens) as [
        FeatureGroup,
        ReadonlySet<string>,
      ][]) {
        for (const token of tokens) {
          const key = tokenKey(group, token);
          const list = pool.get(key) ?? [];
          list.push(entity);
          pool.set(key, list);
        }
      }
    }
  }
  const poolSizes = new Map<string, number>();
  for (const entities of byKind.values())
    for (const entity of entities)
      poolSizes.set(poolKey(entity), (poolSizes.get(poolKey(entity)) ?? 0) + 1);
  const idf = new Map<string, Map<string, number>>();
  for (const [pool, tokens] of postings) {
    const n = poolSizes.get(pool) ?? 0;
    idf.set(pool, new Map([...tokens].map(([key, list]) => [key, Math.log(n / list.length)])));
  }
  return {
    config,
    mechanics: catalog.mechanics === undefined ? "unavailable" : "used",
    byKind,
    byRef,
    postings,
    idf,
  };
}

interface Scored {
  entity: Features;
  score: number;
  reasons: AlternativeReason[];
}

function groupSimilarity(
  group: FeatureGroup,
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
  idf: ReadonlyMap<string, number>,
): { sim: number; shared: string[] } {
  const weigh = (token: string): number => idf.get(tokenKey(group, token)) ?? 0;
  let shared = 0;
  let union = 0;
  const sharedTokens: string[] = [];
  for (const token of a) {
    union += weigh(token);
    if (b.has(token)) {
      shared += weigh(token);
      sharedTokens.push(token);
    }
  }
  for (const token of b) if (!a.has(token)) union += weigh(token);
  sharedTokens.sort((x, y) => weigh(y) - weigh(x) || (x < y ? -1 : x > y ? 1 : 0));
  const informative = sharedTokens.filter((t) => weigh(t) > 0);
  return { sim: union === 0 ? 0 : shared / union, shared: informative };
}

function reasonsAndScore(
  subject: Features,
  candidate: Features,
  prepared: PreparedAlternatives,
): Scored | undefined {
  const { config } = prepared;
  const kind = subject.ref.kind;
  const weights = config.groupWeights[kind];
  const idf = prepared.idf.get(poolKey(subject)) ?? new Map<string, number>();
  const cap = config.maxReasonItems;
  let total = 0;
  let weightSum = 0;
  let evidence = false;
  const reasons: AlternativeReason[] = [];
  const add = (group: FeatureGroup, sim: number): void => {
    const w = weights[group] ?? 0;
    total += w * sim;
    weightSum += w;
  };
  for (const group of ["base", "kind", "stat", "tag", "mechanic", "property"] as const) {
    if ((weights[group] ?? 0) === 0) continue;
    const a = subject.tokens[group] ?? new Set<string>();
    const b = candidate.tokens[group] ?? new Set<string>();
    if (a.size === 0) continue;
    if (group === "base" || group === "kind") {
      const same = b.size > 0 && [...a].every((t) => b.has(t));
      add(group, same ? 1 : 0);
      if (same && group === "base") {
        evidence = true;
        reasons.push({ type: "sameBase" });
      }
      if (same && group === "kind")
        reasons.push({ type: "sameKind", kind: subject.classification });
      continue;
    }
    const { sim, shared } = groupSimilarity(group, a, b, idf);
    add(group, sim);
    if (shared.length === 0) continue;
    evidence = true;
    // the tokens come from validated catalog data, so the brands hold
    const top = shared.slice(0, cap);
    if (group === "stat") reasons.push({ type: "sharedStats", statIds: top as StatId[] });
    else if (group === "tag") reasons.push({ type: "sharedTags", tags: top });
    else if (group === "mechanic")
      reasons.push({ type: "sharedMechanics", keys: top as MechanicKey[] });
    else reasons.push({ type: "sharedProperties", properties: top });
  }
  if (!evidence) return undefined;
  if (subject.level !== undefined && candidate.level !== undefined && (weights.level ?? 0) > 0) {
    const delta = candidate.level - subject.level;
    add("level", 1 / (1 + Math.abs(delta) / config.levelHalfLife));
    if (delta !== 0) reasons.push({ type: "levelGap", delta });
  }
  if (weightSum === 0) return undefined;
  const score = Math.round((total / weightSum) * 10000) / 10000;
  if (score < config.minScore) return undefined;
  if (kind !== "gem" && subject.classification !== "")
    reasons.unshift({ type: "sameItemClass", itemClass: subject.classification });
  return { entity: candidate, score, reasons };
}

/** Candidates that share at least one informative evidence token (or the base) with the subject. */
function candidatesOf(subject: Features, prepared: PreparedAlternatives): Set<Features> {
  const idf = prepared.idf.get(poolKey(subject));
  const postings = prepared.postings.get(poolKey(subject));
  const out = new Set<Features>();
  if (idf === undefined || postings === undefined) return out;
  const groups: FeatureGroup[] = [...EVIDENCE_GROUPS, "base"];
  for (const group of groups) {
    for (const token of subject.tokens[group] ?? []) {
      const key = tokenKey(group, token);
      if (group !== "base" && (idf.get(key) ?? 0) <= 0) continue;
      for (const entity of postings.get(key) ?? []) out.add(entity);
    }
  }
  return out;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The alternatives of every subject of the question, ranked; throws for an unknown subject. */
export function lookupAlternatives(
  prepared: PreparedAlternatives,
  query: Pick<AlternativesLookupInput, "refs" | "crossKind" | "otherBases" | "limit" | "offset">,
): AlternativesResult[] {
  return query.refs.map((ref) => {
    const subject = prepared.byRef.get(refKey(ref.kind, ref.id));
    if (subject === undefined) {
      throw new AlternativesInputError(
        `No ${ref.kind} "${ref.id}" with alternatives in the loaded data release (it is missing, or a base reserved for uniques)`,
      );
    }
    const scored: Scored[] = [];
    for (const candidate of candidatesOf(subject, prepared)) {
      if (candidate === subject) continue;
      if (candidate.pool !== subject.pool) continue;
      if (
        ref.kind === "gem" &&
        !query.crossKind &&
        candidate.classification !== subject.classification
      )
        continue;
      if (
        ref.kind === "uniqueItem" &&
        !query.otherBases &&
        candidate.tokens.base?.values().next().value !== subject.tokens.base?.values().next().value
      )
        continue;
      const result = reasonsAndScore(subject, candidate, prepared);
      if (result !== undefined) scored.push(result);
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        compare(a.entity.name, b.entity.name) ||
        compare(a.entity.ref.id, b.entity.ref.id),
    );
    const page = scored.slice(query.offset, query.offset + query.limit);
    const next = query.offset + query.limit;
    return {
      subject: subject.ref,
      name: subject.name,
      alternatives: page.map(({ entity, score, reasons }) => ({
        ref: entity.ref,
        name: entity.name,
        score,
        reasons,
        ...(entity.level === undefined ? {} : { requiredLevel: entity.level }),
      })),
      ...(next < scored.length ? { nextOffset: next } : {}),
    };
  });
}
