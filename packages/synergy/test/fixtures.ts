import { readFileSync } from "node:fs";
import {
  ItemSlots,
  MechanicsIndex,
  ModId,
  PassiveNodeId,
  ReleaseRarities,
  UniqueItemId,
  AscendancyId,
} from "@astrolabe/contracts";
import type { EntityRef, MechanicFacet } from "@astrolabe/contracts";
import { createSynergyCatalog, parseSynergyConfig } from "../src/index.js";
import type { SynergyCatalog, SynergyConfig } from "../src/index.js";

/*
 * Synthetic fixtures with invented names. They test the candidate logic only; no key, entity or
 * relation here stands for real game data or real PoB modifier names.
 */

export const RELEASE = "poe2-0.0.1+r1";

type Kind = "uniqueItem" | "passiveNode" | "mod";
type FacetInput = Omit<MechanicFacet, "key"> & { key: string };

export interface EntityInput {
  kind: Kind;
  id: string;
  lines: { support?: "full" | "partial"; facets: FacetInput[] }[];
}

export const fx = {
  effect: (
    key: string,
    polarity: "positive" | "negative" | "mixed" | "flag" = "positive",
    modifier = 0,
  ): FacetInput => ({ relation: "effect", key, polarity, modifier }),
  grants: (key: string, modifier = 0): FacetInput => ({ relation: "grants", key, modifier }),
  requires: (key: string, modifier = 0): FacetInput => ({ relation: "requires", key, modifier }),
  scalesWith: (key: string, modifier = 0): FacetInput => ({
    relation: "scalesWith",
    key,
    modifier,
  }),
  overrides: (key: string, modifier = 0): FacetInput => ({ relation: "overrides", key, modifier }),
  mentions: (key: string, modifier = 0): FacetInput => ({ relation: "mentions", key, modifier }),
};

export function makeIndex(
  entities: EntityInput[],
  usual: Record<string, "positive" | "negative"> = {},
): MechanicsIndex {
  const keys = new Set<string>();
  for (const e of entities) for (const l of e.lines) for (const f of l.facets) keys.add(f.key);
  return MechanicsIndex.parse({
    schemaVersion: 1,
    dataReleaseId: RELEASE,
    pobVersion: "0.1.0",
    keys: [...keys].map((key) =>
      usual[key] === undefined ? { key } : { key, usualPolarity: usual[key] },
    ),
    entities: entities.map((e) => ({
      ref: { kind: e.kind, id: e.id },
      lines: e.lines.map((l, i) => ({
        line: i,
        text: `invented line ${i}`,
        support: l.support ?? "full",
        facets: l.facets,
        ...(l.support === "partial" ? { unparsed: "an invented rest" } : {}),
      })),
    })),
  });
}

/** Catalog with every entity of the index (plus extras), unless listed in `missing`. */
export function makeCatalog(
  index: MechanicsIndex,
  opts: {
    missing?: string[];
    ascendancy?: Record<string, string>;
    rarities?: string[] | undefined;
    /** Mod ids on a unique's lines. */
    uniqueMods?: Record<string, string[]>;
    /** Mods without a positive spawn weight (all others roll). */
    unrollable?: string[];
    slots?: string[] | undefined;
  } = {},
): SynergyCatalog {
  const of = (kind: Kind) =>
    index.entities
      .filter((e) => e.ref.kind === kind && !(opts.missing ?? []).includes(e.ref.id))
      .map((e) => e.ref.id);
  return createSynergyCatalog({
    dataReleaseId: index.dataReleaseId,
    uniqueItems: of("uniqueItem").map((id) => ({
      id: UniqueItemId.parse(id),
      mods: (opts.uniqueMods?.[id] ?? []).map((modId) => ({
        modId: ModId.parse(modId),
        stats: [],
        unresolved: [],
      })),
    })),
    mods: of("mod").map((id) => ({
      id: ModId.parse(id),
      spawnWeights: [{ tag: "tag-invented", weight: (opts.unrollable ?? []).includes(id) ? 0 : 1 }],
    })),
    passiveNodes: of("passiveNode").map((id) => {
      const asc = opts.ascendancy?.[id];
      return asc === undefined
        ? { id: PassiveNodeId.parse(id) }
        : { id: PassiveNodeId.parse(id), ascendancyId: AscendancyId.parse(asc) };
    }),
    rarities:
      opts.rarities === undefined
        ? undefined
        : ReleaseRarities.parse({
            rarities: opts.rarities.map((id) => ({ id, name: id })),
            origin: "pob-data",
          }),
    itemSlots:
      opts.slots === undefined
        ? undefined
        : ItemSlots.parse({
            slots: opts.slots.map((id, i) => ({
              id,
              order: i + 1,
              label: id,
              itemClasses: ["class-x"],
            })),
            origin: "pob-data",
          }),
  });
}

export function shippedConfig(): SynergyConfig {
  return parseSynergyConfig(
    JSON.parse(
      readFileSync(new URL("../../../config/synergy/candidates.json", import.meta.url), "utf8"),
    ),
  );
}

export function config(overrides: Partial<SynergyConfig> = {}): SynergyConfig {
  return { ...shippedConfig(), ...overrides };
}

export const ref = (kind: Kind, id: string): EntityRef => ({ kind, id });
