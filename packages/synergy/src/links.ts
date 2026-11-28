import { MechanicKey, splitMechanicKey } from "@astrolabe/contracts";
import type {
  EntityRef,
  LineMechanics,
  MechanicsEntityKind,
  MechanicsIndex,
  PobSupport,
  SlotRequirement,
  SynergyRelation,
} from "@astrolabe/contracts";
import type { SynergyCatalog } from "./catalog.js";
import type { SynergyConfig } from "./config.js";

/*
 * Build-independent part of the candidate search: the mechanics index turned into per-key tables
 * and the provider → consumer links between entities (ADR-0008, relation table). Everything here
 * depends only on index, catalog and config, so it is prepared once per data release.
 */

export type EntityKey = string;

export function entityKey(ref: EntityRef): EntityKey {
  return `${ref.kind}\u0000${ref.id}`;
}

export interface IndexedEntity {
  ref: EntityRef & { kind: MechanicsEntityKind };
  lines: ReadonlyMap<number, LineMechanics>;
}

interface Occurrence {
  entity: EntityKey;
  line: number;
}

interface KeyTable {
  grants: Occurrence[];
  requires: Occurrence[];
  scalesWith: Occurrence[];
  overrides: Occurrence[];
  mentions: Occurrence[];
  /** `effect` facets with the key's usual sign (or no usual sign known). */
  usualEffects: Occurrence[];
  /** `effect` facets against the key's usual sign. */
  drawbacks: Occurrence[];
}

export interface Tables {
  entities: ReadonlyMap<EntityKey, IndexedEntity>;
  byKey: ReadonlyMap<MechanicKey, KeyTable>;
  /** Entities with any facet on the key (for key rarity). */
  keyEntityCount: ReadonlyMap<MechanicKey, number>;
  /** Entities of the index that exist in the catalog. */
  entityCount: number;
  unknownEntities: EntityRef[];
}

export interface LinkSide {
  entity: EntityKey;
  lines: Set<number>;
}

export interface Link {
  relation: SynergyRelation;
  provider?: LinkSide;
  consumer: LinkSide;
  keys: Set<MechanicKey>;
  confidence: "high" | "low";
  requirement?: SlotRequirement;
}

export type SkipReason =
  "tooManyProviders" | "tooManyConsumers" | "itemConditionWithoutSlot" | "unknownSlot";

/** A key whose links were not made, with the reason; reported, never silently cut. */
export interface SkippedKey {
  relation: SynergyRelation;
  key: MechanicKey;
  reason: SkipReason;
  providers: number;
  consumers: number;
}

export function buildTables(index: MechanicsIndex, catalog: SynergyCatalog): Tables {
  const usual = new Map(index.keys.map((k) => [k.key, k.usualPolarity]));
  const entities = new Map<EntityKey, IndexedEntity>();
  const byKey = new Map<MechanicKey, KeyTable>();
  const keyEntities = new Map<MechanicKey, Set<EntityKey>>();
  const unknownEntities: EntityRef[] = [];

  for (const e of index.entities) {
    if (!catalog.has(e.ref)) {
      unknownEntities.push({ kind: e.ref.kind, id: e.ref.id });
      continue;
    }
    const ek = entityKey(e.ref);
    entities.set(ek, { ref: e.ref, lines: new Map(e.lines.map((l) => [l.line, l])) });
    for (const l of e.lines) {
      for (const f of l.facets) {
        const table = tableOf(byKey, f.key);
        const occ = { entity: ek, line: l.line };
        let seen = keyEntities.get(f.key);
        if (seen === undefined) keyEntities.set(f.key, (seen = new Set()));
        seen.add(ek);
        switch (f.relation) {
          case "effect": {
            const u = usual.get(f.key);
            const signed = f.polarity === "positive" || f.polarity === "negative";
            if (u !== undefined && signed && f.polarity !== u) table.drawbacks.push(occ);
            else table.usualEffects.push(occ);
            break;
          }
          case "grants":
          case "requires":
          case "scalesWith":
          case "overrides":
          case "mentions":
            table[f.relation].push(occ);
            break;
        }
      }
    }
  }
  return {
    entities,
    byKey,
    keyEntityCount: new Map([...keyEntities].map(([k, s]) => [k, s.size])),
    entityCount: entities.size,
    unknownEntities,
  };
}

function tableOf(map: Map<MechanicKey, KeyTable>, key: MechanicKey): KeyTable {
  let t = map.get(key);
  if (t === undefined) {
    t = {
      grants: [],
      requires: [],
      scalesWith: [],
      overrides: [],
      mentions: [],
      usualEffects: [],
      drawbacks: [],
    };
    map.set(key, t);
  }
  return t;
}

interface PairRule {
  relation: Exclude<SynergyRelation, "itemCondition">;
  providers: (t: KeyTable) => readonly Occurrence[];
  consumers: (t: KeyTable) => readonly Occurrence[];
  confidence: "high" | "low";
  /** Only for consumer keys in these namespaces (config); all when absent. */
  namespaces?: ReadonlySet<string>;
  providerKinds?: ReadonlySet<string>;
}

function pairRules(config: SynergyConfig): PairRule[] {
  const scalesKinds = new Set<string>(config.scalesProviderKinds);
  return [
    {
      relation: "neutralizesDrawback",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.overrides,
      confidence: "high",
    },
    {
      relation: "exploitsDrawback",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.scalesWith,
      confidence: "high",
    },
    {
      relation: "exploitsDrawback",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.mentions,
      confidence: "low",
    },
    {
      relation: "enables",
      providers: (t) => t.grants,
      consumers: (t) => [...t.requires, ...t.scalesWith],
      confidence: "high",
      namespaces: new Set(config.enablesNamespaces),
    },
    {
      relation: "scales",
      providers: (t) => t.usualEffects,
      consumers: (t) => t.scalesWith,
      confidence: "high",
      providerKinds: scalesKinds,
    },
    {
      relation: "mentions",
      providers: (t) => [...t.usualEffects, ...t.grants],
      consumers: (t) => t.mentions,
      confidence: "low",
    },
  ];
}

/** Order in which one pair of entities keeps a relation when several link it through the same keys. */
const RELATION_PRIORITY: readonly SynergyRelation[] = [
  "neutralizesDrawback",
  "exploitsDrawback",
  "enables",
  "scales",
  "mentions",
  "itemCondition",
];

export interface LinkOptions {
  /** Only links among these entities (research notes); limits per key do not apply then. */
  among?: ReadonlySet<EntityKey>;
}

export interface LinkResult {
  links: Link[];
  skipped: SkippedKey[];
}

/** All provider → consumer links of the index (or among some entities), merged and de-duplicated. */
export function buildLinks(
  tables: Tables,
  catalog: SynergyCatalog,
  config: SynergyConfig,
  options: LinkOptions = {},
): LinkResult {
  const among = options.among;
  const merged = new Map<string, Link>();
  const skipped = new Map<string, SkippedKey>();
  const rules = pairRules(config);

  const keys = among === undefined ? [...tables.byKey.keys()] : keysOf(tables, among);
  for (const consumerKey of keys) {
    const consumerTable = tables.byKey.get(consumerKey);
    if (consumerTable === undefined) continue;
    const { namespace } = splitMechanicKey(consumerKey);
    for (const rule of rules) {
      if (rule.namespaces !== undefined && !rule.namespaces.has(namespace)) continue;
      const consumers = group(rule.consumers(consumerTable), among);
      if (consumers.size === 0) continue;
      for (const { key: providerKey, cross } of sourceKeys(consumerKey, tables, config)) {
        const providerTable = tables.byKey.get(providerKey);
        if (providerTable === undefined) continue;
        const providers = group(rule.providers(providerTable), among, (ek) =>
          rule.providerKinds === undefined
            ? true
            : rule.providerKinds.has(tables.entities.get(ek)?.ref.kind ?? ""),
        );
        if (providers.size === 0) continue;
        if (among === undefined) {
          const reason =
            providers.size > config.maxProvidersPerKey
              ? "tooManyProviders"
              : consumers.size > config.maxConsumersPerKey
                ? "tooManyConsumers"
                : undefined;
          if (reason !== undefined) {
            skipped.set(`${rule.relation}\u0000${consumerKey}`, {
              relation: rule.relation,
              key: consumerKey,
              reason,
              providers: providers.size,
              consumers: consumers.size,
            });
            continue;
          }
        }
        const confidence = cross ? "low" : rule.confidence;
        for (const [pk, plines] of providers) {
          for (const [ck, clines] of consumers) {
            if (pk === ck) continue;
            const id = `${rule.relation}\u0000${pk}\u0000${ck}`;
            let link = merged.get(id);
            if (link === undefined) {
              link = {
                relation: rule.relation,
                provider: { entity: pk, lines: new Set() },
                consumer: { entity: ck, lines: new Set() },
                keys: new Set(),
                confidence,
              };
              merged.set(id, link);
            } else if (confidence === "high") {
              link.confidence = "high";
            }
            plines.forEach((l) => link.provider?.lines.add(l));
            clines.forEach((l) => link.consumer.lines.add(l));
            link.keys.add(consumerKey);
            link.keys.add(providerKey);
          }
        }
      }
    }
  }

  for (const link of itemConditionLinks(tables, catalog, among, skipped)) {
    const req = link.requirement;
    const id = `itemCondition\u0000\u0000${link.consumer.entity}\u0000${req?.slot ?? ""}\u0000${req?.rarity ?? ""}`;
    const existing = merged.get(id);
    if (existing === undefined) merged.set(id, link);
    else {
      link.consumer.lines.forEach((l) => existing.consumer.lines.add(l));
      link.keys.forEach((k) => existing.keys.add(k));
    }
  }

  return { links: dropDominated([...merged.values()]), skipped: [...skipped.values()] };
}

function keysOf(tables: Tables, among: ReadonlySet<EntityKey>): MechanicKey[] {
  const keys = new Set<MechanicKey>();
  for (const ek of among) {
    for (const l of tables.entities.get(ek)?.lines.values() ?? []) {
      for (const f of l.facets) keys.add(f.key);
    }
  }
  return [...keys];
}

/** The consumer key itself, and its namesakes in equivalent namespaces (low confidence). */
function sourceKeys(
  key: MechanicKey,
  tables: Tables,
  config: SynergyConfig,
): { key: MechanicKey; cross: boolean }[] {
  const { namespace, name } = splitMechanicKey(key);
  const out: { key: MechanicKey; cross: boolean }[] = [{ key, cross: false }];
  for (const [a, b] of config.equivalentNamespaces) {
    const other = namespace === a ? b : namespace === b ? a : undefined;
    if (other === undefined) continue;
    const parsed = MechanicKey.safeParse(`${other}:${name}`);
    if (parsed.success && tables.byKey.has(parsed.data))
      out.push({ key: parsed.data, cross: true });
  }
  return out;
}

function group(
  occurrences: readonly Occurrence[],
  among: ReadonlySet<EntityKey> | undefined,
  accept: (ek: EntityKey) => boolean = () => true,
): Map<EntityKey, Set<number>> {
  const out = new Map<EntityKey, Set<number>>();
  for (const o of occurrences) {
    if (among !== undefined && !among.has(o.entity)) continue;
    if (!accept(o.entity)) continue;
    let lines = out.get(o.entity);
    if (lines === undefined) out.set(o.entity, (lines = new Set()));
    lines.add(o.line);
  }
  return out;
}

/**
 * A line that `requires` an item condition, together with the `slot` it `requires` on the same
 * line, becomes an `itemCondition` candidate. The rarity is the condition's name when the release
 * lists a rarity of that id; otherwise the requirement names the slot only.
 */
function itemConditionLinks(
  tables: Tables,
  catalog: SynergyCatalog,
  among: ReadonlySet<EntityKey> | undefined,
  skipped: Map<string, SkippedKey>,
): Link[] {
  const links: Link[] = [];
  for (const [ek, entity] of tables.entities) {
    if (among !== undefined && !among.has(ek)) continue;
    for (const line of entity.lines.values()) {
      const requires = line.facets.filter((f) => f.relation === "requires");
      const conditions = requires.filter(
        (f) => splitMechanicKey(f.key).namespace === "itemCondition",
      );
      if (conditions.length === 0) continue;
      const slots = requires.filter((f) => splitMechanicKey(f.key).namespace === "slot");
      for (const condition of conditions) {
        const skip = (reason: SkipReason) =>
          skipped.set(`itemCondition\u0000${condition.key}\u0000${reason}`, {
            relation: "itemCondition",
            key: condition.key,
            reason,
            providers: 0,
            consumers: 1,
          });
        if (slots.length === 0) {
          skip("itemConditionWithoutSlot");
          continue;
        }
        const rarity = splitMechanicKey(condition.key).name;
        for (const slotFacet of slots) {
          const slot = splitMechanicKey(slotFacet.key).name;
          if (catalog.slotIds.size > 0 && !catalog.slotIds.has(slot)) {
            skip("unknownSlot");
            continue;
          }
          links.push({
            relation: "itemCondition",
            consumer: { entity: ek, lines: new Set([line.line]) },
            keys: new Set([condition.key, slotFacet.key]),
            confidence: "high",
            requirement: catalog.rarityIds.has(rarity) ? { slot, rarity } : { slot },
          });
        }
      }
    }
  }
  return links;
}

/** For one pair, a weaker relation through keys a stronger one already covers is dropped. */
function dropDominated(links: Link[]): Link[] {
  const byPair = new Map<string, Link[]>();
  for (const link of links) {
    if (link.provider === undefined) continue;
    const pair = `${link.provider.entity}\u0000${link.consumer.entity}`;
    const list = byPair.get(pair);
    if (list === undefined) byPair.set(pair, [link]);
    else list.push(link);
  }
  const dropped = new Set<Link>();
  for (const list of byPair.values()) {
    if (list.length < 2) continue;
    list.sort(
      (a, b) => RELATION_PRIORITY.indexOf(a.relation) - RELATION_PRIORITY.indexOf(b.relation),
    );
    const covered = new Set<MechanicKey>();
    for (const link of list) {
      if ([...link.keys].every((k) => covered.has(k))) dropped.add(link);
      else link.keys.forEach((k) => covered.add(k));
    }
  }
  return links.filter((l) => !dropped.has(l));
}

const SUPPORT_ORDER: readonly PobSupport[] = ["none", "partial", "full"];

/** Weakest support over the given lines of an entity. */
export function weakestSupport(entity: IndexedEntity, lines: Iterable<number>): PobSupport {
  let worst = SUPPORT_ORDER.length - 1;
  for (const l of lines) {
    const s = entity.lines.get(l)?.support ?? "none";
    worst = Math.min(worst, SUPPORT_ORDER.indexOf(s));
  }
  return SUPPORT_ORDER[worst] ?? "none";
}
