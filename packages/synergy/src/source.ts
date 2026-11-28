import { z } from "zod";
import type {
  BuildState,
  EntityRef,
  MechanicKey,
  MechanicsIndex,
  SynergyCandidate,
  SynergyNote,
} from "@astrolabe/contracts";
import type { SynergyCatalog } from "./catalog.js";
import type { SynergyConfig } from "./config.js";
import { deriveCandidates, prepareSynergyIndex } from "./derive.js";
import type { PreparedSynergyIndex, SynergyBuildContext, SynergyDerivation } from "./derive.js";
import { SynergyInputError, SynergyLimitError } from "./errors.js";
import type { SynergyFilter } from "./select.js";

/** Catalog lookup as the server has it. */
export interface CatalogLookup {
  get(ref: EntityRef): { entity: unknown } | undefined;
}

export interface CandidateSourceInput {
  /** Already validated (schema, manifest hash, G1) by the caller; the same object per release. */
  index: MechanicsIndex;
  catalog: CatalogLookup;
  filter: SynergyFilter;
  build?: BuildState | undefined;
  notes: readonly SynergyNote[];
  /** `DataRelease.rarities` ids; without them no item condition can be checked (all skipped). */
  rarityIds?: readonly string[] | undefined;
  /** `DataRelease.itemSlots` ids; without them no item condition can be checked (all skipped). */
  slotIds?: readonly string[] | undefined;
  /** Keys the build satisfies (skill types, conditions); without them nothing is filtered on keys. */
  satisfiedKeys?: readonly MechanicKey[] | undefined;
}

/** Port the server's `synergy.lookup` uses. */
export interface SynergyCandidateSource {
  /**
   * All matches of `filter`, ranked; the caller applies limit and offset. Throws
   * `SynergyLimitError` when more match than `maxCandidates`, instead of cutting silently.
   */
  candidates(input: CandidateSourceInput): SynergyCandidate[];
  /** The whole derivation, with what was skipped, filtered, truncated or unknown. */
  lookup(input: CandidateSourceInput): SynergyDerivation;
}

const PassiveShape = z.object({ ascendancyId: z.string().min(1).optional() });
const UniqueShape = z.object({ mods: z.array(z.object({ modId: z.string().min(1).optional() })) });
const ModShape = z.object({ spawnWeights: z.array(z.object({ weight: z.number() })) });

function read<T>(lookup: CatalogLookup, ref: EntityRef, shape: z.ZodType<T>): T | undefined {
  const found = lookup.get(ref);
  if (found === undefined) return undefined;
  const parsed = shape.safeParse(found.entity);
  if (!parsed.success) {
    throw new SynergyInputError(`catalog ${ref.kind} ${ref.id} is not readable`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

/**
 * The port over this package. Preparation (tables and links) is cached per index object and
 * catalog object, so a release is prepared once.
 */
export function createSynergyCandidateSource(config: SynergyConfig): SynergyCandidateSource {
  const cache = new WeakMap<
    MechanicsIndex,
    WeakMap<CatalogLookup, Map<string, PreparedSynergyIndex>>
  >();
  const prepare = (input: CandidateSourceInput): PreparedSynergyIndex => {
    let perCatalog = cache.get(input.index);
    if (perCatalog === undefined) cache.set(input.index, (perCatalog = new WeakMap()));
    let perIds = perCatalog.get(input.catalog);
    if (perIds === undefined) perCatalog.set(input.catalog, (perIds = new Map()));
    // rarities and slots change what is prepared, so they are part of the cache key
    const idsKey = JSON.stringify([
      [...(input.rarityIds ?? [])].sort(),
      [...(input.slotIds ?? [])].sort(),
    ]);
    let prepared = perIds.get(idsKey);
    if (prepared === undefined) {
      prepared = prepareSynergyIndex(
        input.index,
        adaptCatalog(input.index, input.catalog, input.rarityIds, input.slotIds),
        config,
      );
      perIds.set(idsKey, prepared);
    }
    return prepared;
  };
  const lookup = (input: CandidateSourceInput): SynergyDerivation =>
    deriveCandidates(prepare(input), {
      build: input.build === undefined ? undefined : buildContext(input.build, input.satisfiedKeys),
      notes: input.notes,
      filter: input.filter,
    });
  return {
    lookup,
    candidates(input) {
      const derivation = lookup(input);
      if (derivation.truncated) {
        throw new SynergyLimitError(
          `more than ${config.maxCandidates} synergy candidates match; narrow the filter`,
        );
      }
      return derivation.candidates;
    },
  };
}

function adaptCatalog(
  index: MechanicsIndex,
  lookup: CatalogLookup,
  rarityIds: readonly string[] | undefined,
  slotIds: readonly string[] | undefined,
): SynergyCatalog {
  return {
    dataReleaseId: index.dataReleaseId,
    has: (ref) => lookup.get(ref) !== undefined,
    passiveAscendancy: (id) =>
      read(lookup, { kind: "passiveNode", id }, PassiveShape)?.ascendancyId,
    uniqueModIds: (id) =>
      (read(lookup, { kind: "uniqueItem", id }, UniqueShape)?.mods ?? []).flatMap((l) =>
        l.modId === undefined ? [] : [l.modId],
      ),
    modRollable: (id) =>
      (read(lookup, { kind: "mod", id }, ModShape)?.spawnWeights ?? []).some((w) => w.weight > 0),
    rarityIds: new Set(rarityIds ?? []),
    slotIds: new Set(slotIds ?? []),
  };
}

/** What a build state tells the candidate search: ascendancy and the entities it already has. */
export function buildContext(
  build: BuildState,
  satisfiedKeys?: readonly MechanicKey[],
): SynergyBuildContext {
  const present: EntityRef[] = [
    ...build.tree.allocated.map((n) => ({ kind: "passiveNode" as const, id: n.nodeId })),
    ...build.tree.ascendancy.map((id) => ({ kind: "passiveNode" as const, id })),
  ];
  for (const { item } of build.items) {
    if (item.kind === "unique") present.push({ kind: "uniqueItem", id: item.uniqueId });
    else for (const m of item.mods) present.push({ kind: "mod", id: m.modId });
  }
  return { ascendancyId: build.ascendancyId, present, satisfiedKeys };
}
