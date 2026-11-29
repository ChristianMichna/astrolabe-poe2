import type {
  DataReleaseId,
  Gem,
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
  /** Mod ids of a unique's lines (`UniqueItem.mods[].modId`); empty for an unknown unique. */
  uniqueModIds(id: string): readonly string[];
  /** Whether a mod can roll on items (a positive spawn weight); false for an unknown mod. */
  modRollable(id: string): boolean;
  /** Rarity ids of the release; empty when the release does not list them. */
  readonly rarityIds: ReadonlySet<string>;
  /** Slot ids of the release; empty when the release does not list them. */
  readonly slotIds: ReadonlySet<string>;
}

export interface SynergyCatalogInput {
  dataReleaseId: DataReleaseId;
  uniqueItems: readonly Pick<UniqueItem, "id" | "mods">[];
  passiveNodes: readonly Pick<PassiveNode, "id" | "ascendancyId">[];
  mods: readonly Pick<Mod, "id" | "spawnWeights">[];
  /** Gems, for research notes that name one (they are not in the mechanics index). */
  gems?: readonly Pick<Gem, "id">[] | undefined;
  /** Other catalog entities research notes may name (base items, ascendancies …). */
  otherRefs?: readonly EntityRef[] | undefined;
  rarities?: ReleaseRarities | undefined;
  itemSlots?: ItemSlots | undefined;
}

/** Builds the catalog view from the shards of a data release. */
export function createSynergyCatalog(input: SynergyCatalogInput): SynergyCatalog {
  const uniques = new Map<string, readonly string[]>(
    input.uniqueItems.map((u) => [
      u.id,
      u.mods.flatMap((l) => (l.modId === undefined ? [] : [l.modId])),
    ]),
  );
  const mods = new Map<string, boolean>(
    input.mods.map((m) => [m.id, m.spawnWeights.some((w) => w.weight > 0)]),
  );
  const gems = new Set<string>((input.gems ?? []).map((g) => g.id));
  const others = new Set<string>((input.otherRefs ?? []).map((r) => `${r.kind}\u0000${r.id}`));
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
        case "gem":
          return gems.has(ref.id);
        default:
          return others.has(`${ref.kind}\u0000${ref.id}`);
      }
    },
    passiveAscendancy: (id) => passives.get(id),
    uniqueModIds: (id) => uniques.get(id) ?? [],
    modRollable: (id) => mods.get(id) === true,
    rarityIds: new Set(input.rarities?.rarities.map((r) => r.id) ?? []),
    slotIds: new Set(input.itemSlots?.slots.map((s) => s.id) ?? []),
  };
}
