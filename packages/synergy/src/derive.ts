import { SynergyCandidate, splitMechanicKey } from "@astrolabe/contracts";
import type {
  DataReleaseId,
  EntityRef,
  MechanicKey,
  MechanicsIndex,
  SynergyNote,
  SynergyNoteId,
} from "@astrolabe/contracts";
import type { SynergyCatalog } from "./catalog.js";
import type { SynergyConfig } from "./config.js";
import { SynergyInputError } from "./errors.js";
import { candidateId, compareStrings } from "./id.js";
import {
  buildLinks,
  buildTables,
  entityKey,
  entityOf,
  lineOf,
  modifierOf,
  weakestSupport,
} from "./links.js";
import { candidateMatcher } from "./select.js";
import type { SynergyFilter } from "./select.js";
import type { EntityKey, Link, ModifierRef, SkippedKey, Tables } from "./links.js";

/** What the caller knows about the build; every field is optional, unknown is never "absent". */
export interface SynergyBuildContext {
  /**
   * Keys the build already satisfies (its skill types and skills, conditions it sets …). When
   * given, a modifier restricted to a key outside this list (config `buildRestrictionNamespaces`) drops
   * its candidate, and an `enables` candidate through keys the build already has is dropped.
   * When absent, nothing is filtered on keys.
   */
  satisfiedKeys?: readonly MechanicKey[] | undefined;
  /** The build's ascendancy: passives of other ascendancies drop their candidates. */
  ascendancyId?: string | undefined;
  /** Entities the build already has (allocated passives, equipped uniques, mods on its items). */
  present?: readonly EntityRef[] | undefined;
}

export type FilterReason =
  "allPresent" | "otherAscendancy" | "restrictedToOtherBuild" | "alreadyEnabled" | "belowMinScore";

export interface SynergyDerivation {
  dataReleaseId: DataReleaseId;
  /** Ranked: best first; ties by id. */
  candidates: SynergyCandidate[];
  /** More candidates matched (after build filter and `filter`) than `maxCandidates`. */
  truncated: boolean;
  /** Keys whose links were not made (too common, incomplete item condition). */
  skipped: readonly SkippedKey[];
  /** Index entities missing from the catalog (G1): never part of a candidate. */
  unknownEntities: readonly EntityRef[];
  /** Unique-only mods left to their unique (never a member next to it). */
  representedByUnique: readonly EntityRef[];
  /**
   * Notes none of whose entities link through the index. They, and notes the index links only in
   * part, also became a `noted` candidate with all their entities.
   */
  unlinkedNotes: readonly SynergyNoteId[];
  /** Notes naming an entity the catalog does not have (G1): not used. */
  invalidNotes: readonly SynergyNoteId[];
  /** How many candidates each build filter removed. */
  filtered: Readonly<Partial<Record<FilterReason, number>>>;
}

/** Index, catalog and config turned into links once per data release. */
export interface PreparedSynergyIndex {
  readonly dataReleaseId: DataReleaseId;
  readonly tables: Tables;
  readonly links: readonly Link[];
  readonly skipped: readonly SkippedKey[];
  readonly catalog: SynergyCatalog;
  readonly config: SynergyConfig;
}

/**
 * Prepares the build-independent part. The index must already be validated against
 * `MechanicsIndex` (and its manifest hash) by whoever loaded it.
 */
export function prepareSynergyIndex(
  index: MechanicsIndex,
  catalog: SynergyCatalog,
  config: SynergyConfig,
): PreparedSynergyIndex {
  if (index.dataReleaseId !== catalog.dataReleaseId) {
    throw new SynergyInputError(
      `mechanics index is for ${index.dataReleaseId}, catalog for ${catalog.dataReleaseId}`,
    );
  }
  const tables = buildTables(index, catalog);
  const { links, skipped } = buildLinks(tables, catalog, config);
  return { dataReleaseId: index.dataReleaseId, tables, links, skipped, catalog, config };
}

export interface DeriveOptions {
  build?: SynergyBuildContext | undefined;
  /** Research notes of the same data release (valid and stale). */
  notes?: readonly SynergyNote[] | undefined;
  /** Applied before `maxCandidates`, so a narrow lookup is never cut by unrelated candidates. */
  filter?: SynergyFilter | undefined;
}

/** Ranked candidates for a build (or for the whole release without `build`). */
export function deriveCandidates(
  prepared: PreparedSynergyIndex,
  options: DeriveOptions = {},
): SynergyDerivation {
  const { tables, config, catalog } = prepared;
  const assembled = new Map<string, Assembled>();
  /** relation + provider + consumer → id of the index candidate of that pair */
  const byPair = new Map<string, string>();
  const pairOf = (l: Link) =>
    `${l.relation}\u0000${l.provider?.entity ?? ""}\u0000${l.consumer.entity}`;
  for (const link of prepared.links) {
    const a = assemble(link, tables, "mechanics", []);
    assembled.set(a.candidate.id, a);
    byPair.set(pairOf(link), a.candidate.id);
  }

  const unlinkedNotes: SynergyNoteId[] = [];
  const invalidNotes: SynergyNoteId[] = [];
  for (const note of options.notes ?? []) {
    if (note.dataReleaseId !== prepared.dataReleaseId) {
      throw new SynergyInputError(
        `note ${note.id} is for ${note.dataReleaseId}, index for ${prepared.dataReleaseId}`,
      );
    }
    if (!note.entities.every((e) => catalog.has(e))) {
      invalidNotes.push(note.id);
      continue;
    }
    const among = new Set<EntityKey>(
      note.entities.map(entityKey).filter((ek) => tables.entities.has(ek)),
    );
    const links =
      among.size < 2
        ? []
        : buildLinks(tables, catalog, config, { among }).links.filter(
            (l) => l.provider !== undefined,
          );
    // the whole note stays a question when the index links none or only some of its entities
    const linked = new Set(links.flatMap((l) => [l.provider?.entity, l.consumer.entity]));
    if (!note.entities.every((e) => linked.has(entityKey(e)))) {
      if (links.length === 0) unlinkedNotes.push(note.id);
      const noted = notedCandidate(note);
      const existing = assembled.get(noted.candidate.id);
      assembled.set(
        noted.candidate.id,
        existing === undefined ? noted : withNote(existing, note.id),
      );
    }
    for (const link of links) {
      // the note explains an index candidate of the same pair: it gets the note, no twin
      const indexed = assembled.get(byPair.get(pairOf(link)) ?? "");
      if (indexed !== undefined && indexed.candidate.origin === "mechanics") {
        assembled.set(indexed.candidate.id, withNote(indexed, note.id));
        continue;
      }
      const fresh = assemble(link, tables, "research", [note.id]);
      const existing = assembled.get(fresh.candidate.id);
      assembled.set(
        fresh.candidate.id,
        existing === undefined ? fresh : withNote(existing, note.id),
      );
    }
  }

  const filtered: Partial<Record<FilterReason, number>> = {};
  const count = (r: FilterReason) => (filtered[r] = (filtered[r] ?? 0) + 1);
  const build = options.build;
  const present = new Set((build?.present ?? []).map(entityKey));
  const satisfied = build?.satisfiedKeys === undefined ? undefined : new Set(build.satisfiedKeys);
  const restricted = new Set<string>(config.buildRestrictionNamespaces);
  const matches = options.filter === undefined ? undefined : candidateMatcher(options.filter);

  const scored: { candidate: SynergyCandidate; score: number }[] = [];
  for (const a of assembled.values()) {
    const { candidate } = a;
    if (matches !== undefined && !matches(candidate)) continue;
    if (build !== undefined) {
      const reason = buildFilter(a, tables, catalog, build, present, satisfied, restricted);
      if (reason !== undefined) {
        count(reason);
        continue;
      }
    }
    const inBuild = candidate.members.some((m) => present.has(entityKey(m.ref)));
    const score =
      config.relationWeights[candidate.relation] *
      (a.pool === undefined ? config.keylessRarity : rarity(tables.entityCount, a.pool)) *
      config.confidenceWeights[candidate.confidence] *
      config.supportWeights[candidate.pobSupport ?? "unknown"] *
      (inBuild ? config.inBuildBonus : 1);
    if (score < config.minScore) {
      count("belowMinScore");
      continue;
    }
    scored.push({ candidate, score });
  }
  scored.sort((a, b) => b.score - a.score || compareStrings(a.candidate.id, b.candidate.id));

  return {
    dataReleaseId: prepared.dataReleaseId,
    candidates: scored.slice(0, config.maxCandidates).map((s) => s.candidate),
    truncated: scored.length > config.maxCandidates,
    skipped: prepared.skipped,
    unknownEntities: tables.unknownEntities,
    representedByUnique: tables.representedByUnique,
    unlinkedNotes,
    invalidNotes,
    filtered,
  };
}

/** A candidate with the PoB modifiers its members rest on (for the build filter). */
interface Assembled {
  candidate: SynergyCandidate;
  modifiers: ReadonlyMap<EntityKey, ReadonlySet<ModifierRef>>;
  /** Role sizes for the rank; absent for a `noted` candidate. */
  pool?: Link["pool"];
}

function withNote(a: Assembled, noteId: SynergyNoteId): Assembled {
  const noteIds = [...new Set([...a.candidate.noteIds, noteId])].sort(compareStrings);
  return { ...a, candidate: { ...a.candidate, noteIds } };
}

function checked(raw: unknown, id: string): SynergyCandidate {
  const parsed = SynergyCandidate.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`derived candidate breaks the contract: ${id}`, { cause: parsed.error });
  }
  return parsed.data;
}

function assemble(
  link: Link,
  tables: Tables,
  origin: "mechanics" | "research",
  noteIds: SynergyNoteId[],
): Assembled {
  const sides = [
    ...(link.provider === undefined ? [] : [{ side: link.provider, role: "provider" as const }]),
    { side: link.consumer, role: "consumer" as const },
  ];
  const modifiers = new Map<EntityKey, ReadonlySet<ModifierRef>>();
  const members = sides.map(({ side, role }) => {
    const entity = entityOf(tables, side.entity);
    modifiers.set(side.entity, side.modifiers);
    const lines = [...new Set([...side.modifiers].map(lineOf))].sort((a, b) => a - b);
    return {
      ref: { kind: entity.ref.kind, id: entity.ref.id },
      role,
      lines,
      support: weakestSupport(entity, lines),
    };
  });
  const keys = [...link.keys].sort(compareStrings);
  const supports = members.map((m) => m.support);
  const requirement = link.requirement;
  const id = candidateId({ relation: link.relation, keys, members, requirement });
  const raw = {
    id,
    relation: link.relation,
    keys,
    members: members.map(({ ref, role, lines }) => ({ ref, role, lines })),
    pobSupport: supports.includes("none")
      ? "none"
      : supports.includes("partial")
        ? "partial"
        : "full",
    confidence: link.confidence,
    origin,
    noteIds,
    ...(requirement === undefined ? {} : { requirement }),
  };
  return { candidate: checked(raw, id), modifiers, pool: link.pool };
}

/**
 * A note whose entities the index does not link (or that names entities outside the index, such
 * as gems): its members without roles, keys or lines, and no PoB support until measured.
 */
function notedCandidate(note: SynergyNote): Assembled {
  const members = [...note.entities]
    .map((ref) => ({ ref: { kind: ref.kind, id: ref.id }, role: "member" as const }))
    .sort((a, b) => compareStrings(entityKey(a.ref), entityKey(b.ref)));
  const id = candidateId({ relation: "noted", keys: [], members });
  const raw = {
    id,
    relation: "noted",
    keys: [],
    members: members.map((m) => ({ ...m, lines: [] })),
    confidence: "low",
    origin: "research",
    noteIds: [note.id],
  };
  return { candidate: checked(raw, id), modifiers: new Map() };
}

function buildFilter(
  a: Assembled,
  tables: Tables,
  catalog: SynergyCatalog,
  build: SynergyBuildContext,
  present: ReadonlySet<EntityKey>,
  satisfied: ReadonlySet<MechanicKey> | undefined,
  restricted: ReadonlySet<string>,
): FilterReason | undefined {
  const { candidate } = a;
  // an item condition of a passive the build has is exactly what it needs to know
  if (
    candidate.relation !== "itemCondition" &&
    candidate.members.every((m) => present.has(entityKey(m.ref)))
  ) {
    return "allPresent";
  }
  if (build.ascendancyId !== undefined) {
    for (const m of candidate.members) {
      if (m.ref.kind !== "passiveNode") continue;
      const asc = catalog.passiveAscendancy(m.ref.id);
      if (asc !== undefined && asc !== build.ascendancyId) return "otherAscendancy";
    }
  }
  if (satisfied !== undefined) {
    // a `requires` restricts the PoB modifier it shares `modifier` with, not the whole line
    for (const [ek, refs] of a.modifiers) {
      const entity = entityOf(tables, ek);
      for (const ref of refs) {
        const line = entity.lines.get(lineOf(ref));
        if (line === undefined) throw new Error(`line ${lineOf(ref)} missing in ${ek}`);
        for (const f of line.facets) {
          if (f.relation !== "requires" || f.modifier !== modifierOf(ref)) continue;
          if (restricted.has(splitMechanicKey(f.key).namespace) && !satisfied.has(f.key)) {
            return "restrictedToOtherBuild";
          }
        }
      }
    }
    if (candidate.relation === "enables" && candidate.keys.every((k) => satisfied.has(k))) {
      return "alreadyEnabled";
    }
  }
  return undefined;
}

/**
 * Rare keys are the niches: per role of the link, ln(1 + entities / entities in that role on the
 * key), averaged over the roles.
 */
function rarity(entities: number, pool: Link["pool"]): number {
  const roles = pool.providers === undefined ? [pool.consumers] : [pool.providers, pool.consumers];
  if (roles.some((n) => n <= 0)) throw new Error("a link role without entities");
  return mean(roles.map((n) => Math.log1p(entities / n)));
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}
