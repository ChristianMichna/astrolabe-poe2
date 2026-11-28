import type {
  DataReleaseId,
  EntityRef,
  ItemSlots,
  Mod,
  PassiveNode,
  ReleaseRarities,
  UniqueItem,
} from "@astrolabe/contracts";

/**
 * What the candidate search needs from the catalog of a data release: whether an entity exists
 * (G1, no entity without catalog id), which ascendancy a passive belongs to, and the release's
 * rarity and slot ids for item conditions.
 */
export interface SynergyCatalog {
  readonly dataReleaseId: DataReleaseId;
  has(ref: EntityRef): boolean;
  /** Ascendancy of a passive node; undefined for a node of the normal tree or an unknown node. */
  passiveAscendancy(id: string): string | undefined;
  /** Rarity ids of the release; empty when the release does not list them. */
  readonly rarityIds: ReadonlySet<string>;
  /** Slot ids of the release; empty when the release does not list them. */
  readonly slotIds: ReadonlySet<string>;
}

export interface SynergyCatalogInput {
  dataReleaseId: DataReleaseId;
  uniqueItems: readonly Pick<UniqueItem, "id">[];
  passiveNodes: readonly Pick<PassiveNode, "id" | "ascendancyId">[];
  mods: readonly Pick<Mod, "id">[];
  rarities?: ReleaseRarities | undefined;
  itemSlots?: ItemSlots | undefined;
}

/** Builds the catalog view from the shards of a data release. */
export function createSynergyCatalog(input: SynergyCatalogInput): SynergyCatalog {
  const uniques = new Set<string>(input.uniqueItems.map((u) => u.id));
  const mods = new Set<string>(input.mods.map((m) => m.id));
  const passives = new Map<string, string | undefined>(
    input.passiveNodes.map((p) => [p.id, p.ascendancyId]),
  );
  return {
    dataReleaseId: input.dataReleaseId,
    has(ref) {
      switch (ref.kind) {
        case "uniqueItem":
          return uniques.has(ref.id);
        case "passiveNode":
          return passives.has(ref.id);
        case "mod":
          return mods.has(ref.id);
        default:
          return false;
      }
    },
    passiveAscendancy: (id) => passives.get(id),
    rarityIds: new Set(input.rarities?.rarities.map((r) => r.id) ?? []),
    slotIds: new Set(input.itemSlots?.slots.map((s) => s.id) ?? []),
  };
}
