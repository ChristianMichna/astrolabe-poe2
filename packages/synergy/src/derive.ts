import { SynergyCandidate } from "@astrolabe/contracts";
import type {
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
import { buildLinks, buildTables, entityKey, weakestSupport } from "./links.js";
import type { EntityKey, Link, SkippedKey, Tables } from "./links.js";

/** What the caller knows about the build; every field is optional, unknown is never "absent". */
export interface SynergyBuildContext {
  /**
   * Keys the build already satisfies (its skill types and skills, conditions it sets …). When
   * given, a line restricted to a key outside this list (config `buildRestrictionNamespaces`) drops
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
  dataReleaseId: string;
  /** Ranked: best first; ties by id. */
  candidates: SynergyCandidate[];
  /** More candidates passed than `maxCandidates`. */
  truncated: boolean;
  /** Keys whose links were not made (too common, incomplete item condition). */
  skipped: readonly SkippedKey[];
  /** Index entities missing from the catalog (G1): never part of a candidate. */
  unknownEntities: readonly EntityRef[];
  /** Notes none of whose entities link to each other through the index. */
  unlinkedNotes: readonly SynergyNoteId[];
  /** How many candidates each build filter removed. */
  filtered: Readonly<Partial<Record<FilterReason, number>>>;
}

/** Index, catalog and config turned into links once per data release. */
export interface PreparedSynergyIndex {
  readonly dataReleaseId: string;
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
}

/** Ranked candidates for a build (or for the whole release without `build`). */
export function deriveCandidates(
  prepared: PreparedSynergyIndex,
  options: DeriveOptions = {},
): SynergyDerivation {
  const { tables, config } = prepared;
  const assembled = new Map<string, SynergyCandidate>();
  for (const link of prepared.links) {
    const c = assemble(link, tables, "mechanics");
    assembled.set(c.id, c);
  }

  const unlinkedNotes: SynergyNoteId[] = [];
  for (const note of options.notes ?? []) {
    if (note.dataReleaseId !== prepared.dataReleaseId) {
      throw new SynergyInputError(
        `note ${note.id} is for ${note.dataReleaseId}, index for ${prepared.dataReleaseId}`,
      );
    }
    const among = new Set<EntityKey>(
      note.entities.map(entityKey).filter((ek) => tables.entities.has(ek)),
    );
    const { links } =
      among.size < 2 ? { links: [] } : buildLinks(tables, prepared.catalog, config, { among });
    const linked = links.filter((l) => l.provider !== undefined);
    if (linked.length === 0) {
      unlinkedNotes.push(note.id);
      continue;
    }
    for (const link of linked) {
      const fresh = assemble(link, tables, "research");
      const existing = assembled.get(fresh.id);
      const base = existing ?? fresh;
      assembled.set(fresh.id, {
        ...base,
        noteIds: [...new Set([...base.noteIds, note.id])].sort(compareStrings) as SynergyNoteId[],
      });
    }
  }

  const filtered: Partial<Record<FilterReason, number>> = {};
  const count = (r: FilterReason) => (filtered[r] = (filtered[r] ?? 0) + 1);
  const build = options.build;
  const present = new Set((build?.present ?? []).map(entityKey));
  const satisfied = build?.satisfiedKeys === undefined ? undefined : new Set(build.satisfiedKeys);
  const restricted = new Set<string>(config.buildRestrictionNamespaces);
  const rarity = keyRarity(tables);

  const scored: { candidate: SynergyCandidate; score: number }[] = [];
  for (const candidate of assembled.values()) {
    if (build !== undefined) {
      const reason = buildFilter(
        candidate,
        tables,
        prepared.catalog,
        build,
        present,
        satisfied,
        restricted,
      );
      if (reason !== undefined) {
        count(reason);
        continue;
      }
    }
    const inBuild = candidate.members.some((m) => present.has(entityKey(m.ref)));
    const score =
      config.relationWeights[candidate.relation] *
      mean(candidate.keys.map(rarity)) *
      config.confidenceWeights[candidate.confidence] *
      config.supportWeights[candidate.pobSupport] *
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
    unlinkedNotes,
    filtered,
  };
}

function assemble(link: Link, tables: Tables, origin: "mechanics" | "research"): SynergyCandidate {
  const sides = [
    ...(link.provider === undefined ? [] : [{ side: link.provider, role: "provider" as const }]),
    { side: link.consumer, role: "consumer" as const },
  ];
  const members = sides.map(({ side, role }) => {
    const entity = tables.entities.get(side.entity);
    if (entity === undefined)
      throw new Error(`link to an entity outside the index: ${side.entity}`);
    return {
      ref: { kind: entity.ref.kind, id: entity.ref.id },
      role,
      lines: [...side.lines].sort((a, b) => a - b),
      support: weakestSupport(entity, side.lines),
    };
  });
  const keys = [...link.keys].sort(compareStrings);
  const supports = members.map((m) => m.support);
  const raw = {
    id: candidateId(link.relation, keys, members),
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
    noteIds: [],
    ...(link.requirement === undefined ? {} : { requirement: link.requirement }),
  };
  const parsed = SynergyCandidate.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`derived candidate breaks the contract: ${raw.id}`, { cause: parsed.error });
  }
  return parsed.data;
}

function buildFilter(
  candidate: SynergyCandidate,
  tables: Tables,
  catalog: SynergyCatalog,
  build: SynergyBuildContext,
  present: ReadonlySet<EntityKey>,
  satisfied: ReadonlySet<MechanicKey> | undefined,
  restricted: ReadonlySet<string>,
): FilterReason | undefined {
  if (candidate.members.every((m) => present.has(entityKey(m.ref)))) return "allPresent";
  if (build.ascendancyId !== undefined) {
    for (const m of candidate.members) {
      if (m.ref.kind !== "passiveNode") continue;
      const asc = catalog.passiveAscendancy(m.ref.id);
      if (asc !== undefined && asc !== build.ascendancyId) return "otherAscendancy";
    }
  }
  if (satisfied !== undefined) {
    for (const m of candidate.members) {
      const entity = tables.entities.get(entityKey(m.ref));
      for (const l of m.lines) {
        for (const f of entity?.lines.get(l)?.facets ?? []) {
          if (f.relation !== "requires") continue;
          const ns = f.key.slice(0, f.key.indexOf(":"));
          if (restricted.has(ns) && !satisfied.has(f.key)) return "restrictedToOtherBuild";
        }
      }
    }
    if (candidate.relation === "enables" && candidate.keys.every((k) => satisfied.has(k))) {
      return "alreadyEnabled";
    }
  }
  return undefined;
}

/** Rare keys are the niches: ln(1 + entities / entities with the key). */
function keyRarity(tables: Tables): (key: MechanicKey) => number {
  return (key) => Math.log1p(tables.entityCount / Math.max(1, tables.keyEntityCount.get(key) ?? 1));
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}
