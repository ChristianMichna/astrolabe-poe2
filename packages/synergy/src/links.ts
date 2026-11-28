import { ClassificationId, MechanicKey, splitMechanicKey } from "@astrolabe/contracts";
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
  /** `MechanicFacet.modifier`: facets with the same line and value come from one PoB modifier. */
  modifier: number;
}

/** A PoB modifier of an entity: `<line>:<modifier>`. */
export type ModifierRef = `${number}:${number}`;

export function modifierRef(line: number, modifier: number): ModifierRef {
  return `${line}:${modifier}`;
}

export function lineOf(ref: ModifierRef): number {
  return Number(ref.slice(0, ref.indexOf(":")));
}

export function modifierOf(ref: ModifierRef): number {
  return Number(ref.slice(ref.indexOf(":") + 1));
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
  /** Entities of the index that exist in the catalog. */
  entityCount: number;
  unknownEntities: EntityRef[];
  /** Unique-only mods of the index, left to their unique. */
  representedByUnique: EntityRef[];
  /** Mod → the uniques that have it as a line. */
  owners: ReadonlyMap<EntityKey, ReadonlySet<EntityKey>>;
}

/** Two entities of one item: a unique and its own mod, or two mods of one unique. */
function sameItem(tables: Tables, a: EntityKey, b: EntityKey): boolean {
  const oa = tables.owners.get(a);
  const ob = tables.owners.get(b);
  if (oa?.has(b) === true || ob?.has(a) === true) return true;
  if (oa === undefined || ob === undefined) return false;
  for (const o of oa) if (ob.has(o)) return true;
  return false;
}

export interface LinkSide {
  entity: EntityKey;
  /** The PoB modifiers the link rests on; the candidate's lines are their lines. */
  modifiers: Set<ModifierRef>;
}

export interface Link {
  relation: SynergyRelation;
  provider?: LinkSide;
  consumer: LinkSide;
  keys: Set<MechanicKey>;
  confidence: "high" | "low";
  requirement?: SlotRequirement;
  /**
   * How many entities of the whole index play each role of this link on its key (fewest over
   * merged keys): rare roles are the niches. Absent for a role the link does not have.
   */
  pool: { providers?: number; consumers: number };
}

export type SkipReason =
  | "tooManyProviders"
  | "tooManyConsumers"
  | "itemConditionWithoutSlot"
  | "unknownSlot"
  | "unknownItemCondition";

/** Links that were not made, with the reason; reported, never silently cut. */
export interface SkippedKey {
  relation: SynergyRelation;
  /** The consumer's key. */
  key: MechanicKey;
  /** The provider's key (differs from `key` for a namesake in an equivalent namespace). */
  providerKey?: MechanicKey;
  /** The consumer facet relations of the rule (e.g. `scalesWith` or `mentions`). */
  via: string;
  reason: SkipReason;
  providers: number;
  consumers: number;
}

export function buildTables(index: MechanicsIndex, catalog: SynergyCatalog): Tables {
  const usual = new Map(index.keys.map((k) => [k.key, k.usualPolarity]));
  const entities = new Map<EntityKey, IndexedEntity>();
  const byKey = new Map<MechanicKey, KeyTable>();
  const unknownEntities: EntityRef[] = [];
  const representedByUnique: EntityRef[] = [];

  // a mod that is a line of a unique belongs to that unique; a unique-only mod (no positive
  // spawn weight) is represented by the unique and never a member of its own
  const owners = new Map<EntityKey, Set<EntityKey>>();
  for (const e of index.entities) {
    if (e.ref.kind !== "uniqueItem" || !catalog.has(e.ref)) continue;
    for (const modId of catalog.uniqueModIds(e.ref.id)) {
      const mk = entityKey({ kind: "mod", id: modId });
      let set = owners.get(mk);
      if (set === undefined) owners.set(mk, (set = new Set()));
      set.add(entityKey(e.ref));
    }
  }

  for (const e of index.entities) {
    if (!catalog.has(e.ref)) {
      unknownEntities.push({ kind: e.ref.kind, id: e.ref.id });
      continue;
    }
    const ek = entityKey(e.ref);
    if (e.ref.kind === "mod" && owners.has(ek) && !catalog.modRollable(e.ref.id)) {
      representedByUnique.push({ kind: e.ref.kind, id: e.ref.id });
      continue;
    }
    entities.set(ek, { ref: e.ref, lines: new Map(e.lines.map((l) => [l.line, l])) });
    for (const l of e.lines) {
      for (const f of l.facets) {
        const table = tableOf(byKey, f.key);
        const occ = { entity: ek, line: l.line, modifier: f.modifier };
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
    entityCount: entities.size,
    unknownEntities,
    representedByUnique,
    owners,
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
  relation: Exclude<SynergyRelation, "itemCondition" | "noted">;
  /** Consumer facet relations, for reports. */
  via: string;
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
      via: "overrides",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.overrides,
      confidence: "high",
    },
    {
      relation: "exploitsDrawback",
      via: "scalesWith",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.scalesWith,
      confidence: "high",
    },
    {
      relation: "exploitsDrawback",
      via: "mentions",
      providers: (t) => t.drawbacks,
      consumers: (t) => t.mentions,
      confidence: "low",
    },
    {
      relation: "enables",
      via: "requires+scalesWith",
      providers: (t) => t.grants,
      consumers: (t) => [...t.requires, ...t.scalesWith],
      confidence: "high",
      namespaces: new Set(config.enablesNamespaces),
    },
    {
      relation: "scales",
      via: "scalesWith",
      providers: (t) => t.usualEffects,
      consumers: (t) => t.scalesWith,
      confidence: "high",
      providerKinds: scalesKinds,
    },
    {
      relation: "mentions",
      via: "mentions",
      providers: (t) => [...t.usualEffects, ...t.grants],
      consumers: (t) => t.mentions,
      confidence: "low",
    },
  ];
}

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
        const kinds = rule.providerKinds;
        const accept =
          kinds === undefined
            ? undefined
            : (ek: EntityKey) => kinds.has(entityOf(tables, ek).ref.kind);
        const providers = group(rule.providers(providerTable), among, accept);
        if (providers.size === 0) continue;
        if (among === undefined) {
          const reason =
            providers.size > config.maxProvidersPerKey
              ? "tooManyProviders"
              : consumers.size > config.maxConsumersPerKey
                ? "tooManyConsumers"
                : undefined;
          if (reason !== undefined) {
            skipped.set(
              `${rule.relation}\u0000${rule.via}\u0000${consumerKey}\u0000${providerKey}`,
              {
                relation: rule.relation,
                key: consumerKey,
                ...(providerKey === consumerKey ? {} : { providerKey }),
                via: rule.via,
                reason,
                providers: providers.size,
                consumers: consumers.size,
              },
            );
            continue;
          }
        }
        const confidence = cross ? "low" : rule.confidence;
        // sizes over the whole index, also when linking only among a note's entities
        const poolSizes = () => ({
          providers:
            among === undefined
              ? providers.size
              : group(rule.providers(providerTable), undefined, accept).size,
          consumers:
            among === undefined
              ? consumers.size
              : group(rule.consumers(consumerTable), undefined).size,
        });
        for (const [pk, plines] of providers) {
          for (const [ck, clines] of consumers) {
            if (pk === ck || sameItem(tables, pk, ck)) continue;
            const pool = poolSizes();
            const id = `${rule.relation}\u0000${pk}\u0000${ck}`;
            let link = merged.get(id);
            if (link === undefined) {
              link = {
                relation: rule.relation,
                provider: { entity: pk, modifiers: new Set() },
                consumer: { entity: ck, modifiers: new Set() },
                keys: new Set(),
                confidence,
                pool,
              };
              merged.set(id, link);
            } else {
              if (confidence === "high") link.confidence = "high";
              link.pool = {
                providers: Math.min(link.pool.providers ?? pool.providers, pool.providers),
                consumers: Math.min(link.pool.consumers, pool.consumers),
              };
            }
            plines.forEach((m) => link.provider?.modifiers.add(m));
            clines.forEach((m) => link.consumer.modifiers.add(m));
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
      link.consumer.modifiers.forEach((m) => existing.consumer.modifiers.add(m));
      link.keys.forEach((k) => existing.keys.add(k));
    }
  }

  return {
    links: dropDominated([...merged.values()], config.relationPriority),
    skipped: [...skipped.values()],
  };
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

export function entityOf(tables: Tables, ek: EntityKey): IndexedEntity {
  const entity = tables.entities.get(ek);
  if (entity === undefined) throw new Error(`entity outside the prepared index: ${ek}`);
  return entity;
}

function group(
  occurrences: readonly Occurrence[],
  among: ReadonlySet<EntityKey> | undefined,
  accept?: (ek: EntityKey) => boolean,
): Map<EntityKey, Set<ModifierRef>> {
  const out = new Map<EntityKey, Set<ModifierRef>>();
  for (const o of occurrences) {
    if (among !== undefined && !among.has(o.entity)) continue;
    if (accept !== undefined && !accept(o.entity)) continue;
    let lines = out.get(o.entity);
    if (lines === undefined) out.set(o.entity, (lines = new Set()));
    lines.add(modifierRef(o.line, o.modifier));
  }
  return out;
}

/**
 * A modifier that `requires` an item condition, together with the `slot` the same modifier
 * `requires` (same line, same `MechanicFacet.modifier`), becomes an `itemCondition` candidate.
 * The condition's name must be a rarity id of the release and the slot a slot id of the release;
 * otherwise nothing is guessed and the condition is reported in `skipped`.
 */
function itemConditionLinks(
  tables: Tables,
  catalog: SynergyCatalog,
  among: ReadonlySet<EntityKey> | undefined,
  skipped: Map<string, SkippedKey>,
): Link[] {
  const links: Link[] = [];
  const consumersOf = (key: MechanicKey): number =>
    new Set((tables.byKey.get(key)?.requires ?? []).map((o) => o.entity)).size;
  const skippedConsumers = new Map<string, { entry: SkippedKey; entities: Set<EntityKey> }>();
  const skip = (key: MechanicKey, reason: SkipReason, ek: EntityKey) => {
    const id = `itemCondition\u0000${key}\u0000${reason}`;
    let s = skippedConsumers.get(id);
    if (s === undefined) {
      s = {
        entry: {
          relation: "itemCondition",
          key,
          via: "requires",
          reason,
          providers: 0,
          consumers: 0,
        },
        entities: new Set(),
      };
      skippedConsumers.set(id, s);
    }
    s.entities.add(ek);
  };
  for (const [ek, entity] of tables.entities) {
    if (among !== undefined && !among.has(ek)) continue;
    for (const line of entity.lines.values()) {
      const requires = line.facets.filter((f) => f.relation === "requires");
      for (const condition of requires) {
        if (splitMechanicKey(condition.key).namespace !== "itemCondition") continue;
        const slots = requires.filter(
          (f) => f.modifier === condition.modifier && splitMechanicKey(f.key).namespace === "slot",
        );
        if (slots.length === 0) {
          skip(condition.key, "itemConditionWithoutSlot", ek);
          continue;
        }
        const rarity = ClassificationId.safeParse(splitMechanicKey(condition.key).name);
        if (!rarity.success || !catalog.rarityIds.has(rarity.data)) {
          skip(condition.key, "unknownItemCondition", ek);
          continue;
        }
        for (const slotFacet of slots) {
          const slot = splitMechanicKey(slotFacet.key).name;
          if (!catalog.slotIds.has(slot)) {
            skip(slotFacet.key, "unknownSlot", ek);
            continue;
          }
          links.push({
            relation: "itemCondition",
            consumer: {
              entity: ek,
              modifiers: new Set([modifierRef(line.line, condition.modifier)]),
            },
            keys: new Set([condition.key, slotFacet.key]),
            confidence: "high",
            requirement: { slot, rarity: rarity.data },
            pool: { consumers: consumersOf(condition.key) },
          });
        }
      }
    }
  }
  for (const [id, { entry, entities }] of skippedConsumers) {
    skipped.set(id, { ...entry, consumers: entities.size });
  }
  return links;
}

/** For one pair, a weaker relation through keys a stronger one already covers is dropped. */
function dropDominated(links: Link[], priority: readonly SynergyRelation[]): Link[] {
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
    list.sort((a, b) => priority.indexOf(a.relation) - priority.indexOf(b.relation));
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
    const line = entity.lines.get(l);
    if (line === undefined) throw new Error(`line ${l} is not in the index entry ${entity.ref.id}`);
    worst = Math.min(worst, SUPPORT_ORDER.indexOf(line.support));
  }
  const support = SUPPORT_ORDER[worst];
  if (support === undefined) throw new Error("support order out of range");
  return support;
}
