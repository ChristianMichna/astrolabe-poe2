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
import type { PreparedSynergyIndex, SynergyBuildContext } from "./derive.js";
import { SynergyInputError } from "./errors.js";
import { filterCandidates } from "./select.js";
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
  /** `DataRelease.rarities` ids; without them an item condition names no rarity. */
  rarityIds?: readonly string[] | undefined;
  /** `DataRelease.itemSlots` ids; without them slots are not checked. */
  slotIds?: readonly string[] | undefined;
  /** Keys the build satisfies (skill types, conditions); without them nothing is filtered on keys. */
  satisfiedKeys?: readonly MechanicKey[] | undefined;
}

/** Port the server's `synergy.lookup` uses: all matches, ranked; the caller applies the limit. */
export interface SynergyCandidateSource {
  candidates(input: CandidateSourceInput): SynergyCandidate[];
}

const PassiveShape = z.object({ ascendancyId: z.string().min(1).optional() });

/**
 * The port over this package. Preparation (tables and links) is cached per index object and
 * catalog object, so a release is prepared once.
 */
export function createSynergyCandidateSource(config: SynergyConfig): SynergyCandidateSource {
  const cache = new WeakMap<MechanicsIndex, WeakMap<CatalogLookup, PreparedSynergyIndex>>();
  return {
    candidates(input) {
      let perCatalog = cache.get(input.index);
      if (perCatalog === undefined) cache.set(input.index, (perCatalog = new WeakMap()));
      let prepared = perCatalog.get(input.catalog);
      if (prepared === undefined) {
        prepared = prepareSynergyIndex(
          input.index,
          adaptCatalog(input.index, input.catalog, input.rarityIds, input.slotIds),
          config,
        );
        perCatalog.set(input.catalog, prepared);
      }
      const derivation = deriveCandidates(prepared, {
        build:
          input.build === undefined ? undefined : buildContext(input.build, input.satisfiedKeys),
        notes: input.notes,
      });
      return filterCandidates(derivation.candidates, input.filter);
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
    passiveAscendancy(id) {
      const found = lookup.get({ kind: "passiveNode", id });
      if (found === undefined) return undefined;
      const parsed = PassiveShape.safeParse(found.entity);
      if (!parsed.success) {
        throw new SynergyInputError(`catalog passive ${id} has no readable ascendancyId`, {
          cause: parsed.error,
        });
      }
      return parsed.data.ascendancyId;
    },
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
