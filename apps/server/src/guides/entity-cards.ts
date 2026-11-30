import {
  Ascendancy,
  BaseItem,
  CharacterClass,
  CraftingAction,
  Gem,
  Keyword,
  Mod,
  PassiveNode,
} from "@astrolabe/contracts/catalog";
import type { EntityKind } from "@astrolabe/contracts/common";
import type { GuideEntityCard, GuideItemCard, PublishedGuide } from "@astrolabe/contracts/guide";
import { ItemSpec } from "@astrolabe/contracts/build";
import type { CatalogPort } from "../ports/catalog.js";
import { itemCard, plainBaseCard } from "./guide-view.js";

/*
 * Hover cards for the entities a guide names (GuideView.entities). Every line comes from the
 * catalog the server runs with; what the catalog cannot describe gets no card, and a stat the
 * release has no text for is counted, never shown as its id.
 */

interface Schema<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false };
}

function entityOf<T>(
  catalog: CatalogPort,
  kind: EntityKind,
  id: string,
  schema: Schema<T>,
): T | undefined {
  const parsed = schema.safeParse(catalog.get({ kind, id })?.entity);
  return parsed.success ? parsed.data : undefined;
}

const splitLines = (text: string | undefined): string[] =>
  (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** What a card needs beyond the catalog: the guide's plan and where problems are reported. */
export interface CardContext {
  /** Highest planned level per gem id (see `guideGemLevels`). */
  readonly gemLevels: ReadonlyMap<string, number>;
  /** The variant the gear plan uses per unique id, if it names one. */
  readonly uniqueVariants: ReadonlyMap<string, string>;
  /** The crafting action whose item a base item is (a currency), if any. */
  readonly actionOfItem: (baseItemId: string) => string | undefined;
  /** Catalog references a card needed but could not read (`GuideView.unresolved`). */
  readonly unresolved: Set<string>;
}

/** The context of the cards of one guide. */
export function cardContext(
  guide: PublishedGuide,
  catalog: CatalogPort,
  unresolved: Set<string>,
): CardContext {
  const uniqueVariants = new Map<string, string>();
  for (const tier of guide.gear.tiers) {
    for (const slot of tier.slots) {
      for (const spec of [slot.target, slot.minimum, ...slot.alternatives]) {
        if (spec?.kind === "unique" && spec.variantId !== undefined)
          uniqueVariants.set(spec.uniqueId, spec.variantId);
      }
    }
  }
  const actionOfItem = actionOfItemIn(catalog);
  return { gemLevels: guideGemLevels(guide), uniqueVariants, actionOfItem, unresolved };
}

/** The crafting action whose item a base item is; the actions are read when a card first asks. */
function actionOfItemIn(catalog: CatalogPort): (baseItemId: string) => string | undefined {
  let actionsByItem: Map<string, string> | undefined;
  return (baseItemId) => {
    if (actionsByItem === undefined) {
      actionsByItem = new Map();
      for (const entry of catalog.list("craftingAction")) {
        const action = CraftingAction.safeParse(entry.entity);
        if (action.success && action.data.itemId !== undefined)
          actionsByItem.set(action.data.itemId, action.data.id);
      }
    }
    return actionsByItem.get(baseItemId);
  };
}

/**
 * The context of cards that belong to no guide (the catalog browser): no planned gem levels (a
 * gem shows its first level) and no unique variants.
 */
export function plainCardContext(catalog: CatalogPort, unresolved: Set<string>): CardContext {
  return {
    gemLevels: new Map(),
    uniqueVariants: new Map(),
    actionOfItem: actionOfItemIn(catalog),
    unresolved,
  };
}

/**
 * The highest level the plan's skill setups (progression stages) use each gem at. Gems the plan
 * names elsewhere only fall back to their first level, marked as such on the card.
 */
export function guideGemLevels(guide: PublishedGuide): Map<string, number> {
  const levels = new Map<string, number>();
  for (const stage of guide.progression.stages) {
    for (const skill of stage.state.skills) {
      for (const gem of [skill.gem, ...skill.supports]) {
        levels.set(gem.gemId, Math.max(levels.get(gem.gemId) ?? 0, gem.level));
      }
    }
  }
  return levels;
}

/**
 * The stat sets of a gem level as the card shows them. Like the game's tooltip, a set named after
 * the gem itself has no caption; other sets keep theirs ("Projectile", "Beam").
 */
function statSetsOf(
  texts: Gem["levels"][number]["statSetTexts"],
  gemName: string,
): { label?: string; lines: string[] }[] {
  return texts
    .filter((t) => t.lines.length > 0)
    .map((t) =>
      t.label === undefined || t.label === gemName
        ? { lines: t.lines }
        : { label: t.label, lines: t.lines },
    );
}

function gemCard(gem: Gem, planned: number | undefined): GuideEntityCard {
  const exact = planned === undefined ? undefined : gem.levels.find((l) => l.level === planned);
  // A planned level the gem does not have is not shown as if it were one.
  const level = exact ?? gem.levels[0];
  if (level === undefined) throw new Error(`Gem ${gem.id} has no levels.`);
  return {
    kind: "gem",
    name: gem.name,
    gemKind: gem.kind,
    tags: gem.tags,
    level: level.level,
    levelFromGuide: exact !== undefined,
    requirements: level.requirements,
    ...(gem.description === undefined ? {} : { description: gem.description }),
    statSets: statSetsOf(level.statSetTexts, gem.name),
    // Without texts from the release, every stat of the level is one the card cannot describe.
    untranslated: level.statSetTexts.length > 0 ? 0 : Object.keys(level.stats).length,
    ...(gem.icon === undefined ? {} : { icon: gem.icon }),
  };
}

/** Kinds that always have a card when the catalog has the entity, in the order the app lists them. */
export const CARD_KIND_LIST: readonly EntityKind[] = [
  "keyword",
  "baseItem",
  "uniqueItem",
  "gem",
  "passiveNode",
  "mod",
  "ascendancy",
  "craftingAction",
  "characterClass",
];
const CARD_KINDS: ReadonlySet<EntityKind> = new Set(CARD_KIND_LIST);

/**
 * The hover card of one entity, or undefined for a kind without cards. When the catalog has the
 * name but its entry cannot be read as such, the entity is listed in `context.unresolved`, so a
 * broken catalog is visible and never looks like an entity without a card.
 */
export function entityCard(
  catalog: CatalogPort,
  kind: EntityKind,
  id: string,
  context: CardContext,
): GuideEntityCard | undefined {
  if (!CARD_KINDS.has(kind)) return undefined;
  const card = buildCard(catalog, kind, id, context);
  if (card === undefined) context.unresolved.add(`${kind}:${id}`);
  return card;
}

function buildCard(
  catalog: CatalogPort,
  kind: EntityKind,
  id: string,
  context: CardContext,
): GuideEntityCard | undefined {
  const { unresolved } = context;
  switch (kind) {
    case "baseItem": {
      const action = context.actionOfItem(id);
      if (action !== undefined) return buildCard(catalog, "craftingAction", action, context);
      const base = entityOf(catalog, kind, id, BaseItem);
      return base && { kind: "item", item: plainBaseCard(base, catalog, unresolved) };
    }
    case "uniqueItem": {
      const variantId = context.uniqueVariants.get(id);
      const spec = ItemSpec.parse({
        kind: "unique",
        uniqueId: id,
        ...(variantId === undefined ? {} : { variantId }),
      });
      const item = itemCard(spec, catalog, unresolved);
      return item === null ? undefined : { kind: "item", item };
    }
    case "gem": {
      const gem = entityOf(catalog, kind, id, Gem);
      return gem && gemCard(gem, context.gemLevels.get(id));
    }
    case "passiveNode": {
      const node = entityOf(catalog, kind, id, PassiveNode);
      if (node === undefined) return undefined;
      const ascendancy =
        node.ascendancyId === undefined
          ? undefined
          : entityOf(catalog, "ascendancy", node.ascendancyId, Ascendancy);
      if (node.ascendancyId !== undefined && ascendancy === undefined)
        unresolved.add(`ascendancy:${node.ascendancyId}`);
      return {
        kind: "passiveNode",
        name: node.name,
        nodeKind: node.kind,
        lines: node.stats.map((s) => s.text),
        ...(ascendancy === undefined ? {} : { ascendancyName: ascendancy.name }),
        ...(node.pobNodeId === undefined ? {} : { pobNodeId: node.pobNodeId }),
      };
    }
    case "mod": {
      const mod = entityOf(catalog, kind, id, Mod);
      if (mod === undefined) return undefined;
      const lines = splitLines(mod.text);
      return {
        kind: "mod",
        lines,
        generationType: mod.generationType,
        ...(mod.tier === undefined ? {} : { tier: mod.tier }),
        requiredLevel: mod.requiredLevel,
        untranslated: lines.length === 0 ? Math.max(1, mod.stats.length) : 0,
      };
    }
    case "ascendancy": {
      const asc = entityOf(catalog, kind, id, Ascendancy);
      if (asc === undefined) return undefined;
      const cls = entityOf(catalog, "characterClass", asc.classId, CharacterClass);
      if (cls === undefined) unresolved.add(`characterClass:${asc.classId}`);
      const nodes = asc.nodeIds.flatMap((n) => {
        const node = entityOf(catalog, "passiveNode", n, PassiveNode);
        if (node === undefined) unresolved.add(`passiveNode:${n}`);
        return node === undefined ? [] : [{ id: n, name: node.name, nodeKind: node.kind }];
      });
      return {
        kind: "ascendancy",
        name: asc.name,
        ...(cls === undefined ? {} : { className: cls.name }),
        nodes,
      };
    }
    case "craftingAction": {
      const action = entityOf(catalog, kind, id, CraftingAction);
      if (action === undefined) return undefined;
      const icon =
        action.icon ??
        (action.itemId === undefined
          ? undefined
          : entityOf(catalog, "baseItem", action.itemId, BaseItem)?.icon);
      return {
        kind: "craftingAction",
        name: action.name,
        actionKind: action.kind,
        ...(icon === undefined ? {} : { icon }),
      };
    }
    case "characterClass": {
      const cls = entityOf(catalog, kind, id, CharacterClass);
      return cls && { kind: "characterClass", name: cls.name };
    }
    case "keyword": {
      const keyword = entityOf(catalog, kind, id, Keyword);
      return keyword && { kind: "keyword", name: keyword.name, definition: keyword.definition };
    }
    default:
      return undefined;
  }
}

/** The texts of an item card that the game writes: its modifier lines. */
export function itemCardTexts(item: GuideItemCard): string[] {
  return [...item.implicits, ...item.explicits].flatMap((l) =>
    l.text === undefined ? [] : [l.text],
  );
}

/** The texts of a card in which a keyword can stand (effects, descriptions, definitions). */
export function cardTexts(card: GuideEntityCard): string[] {
  switch (card.kind) {
    case "item":
      return itemCardTexts(card.item);
    case "gem":
      return [
        ...(card.description === undefined ? [] : [card.description]),
        ...card.statSets.flatMap((s) => s.lines),
      ];
    case "passiveNode":
    case "mod":
      return card.lines;
    case "keyword":
      return [card.definition];
    default:
      return [];
  }
}

/**
 * The form → keyword id map of the release: every form of every keyword. A form two keywords
 * share links to neither (it is never guessed which one is meant); a keyword the catalog cannot
 * read is listed in `unresolved`.
 */
export function releaseKeywordForms(
  catalog: CatalogPort,
  unresolved: Set<string>,
): Record<string, string> {
  const forms = new Map<string, string>();
  const shared = new Set<string>();
  for (const entry of catalog.list("keyword")) {
    const keyword = Keyword.safeParse(entry.entity);
    if (!keyword.success) {
      unresolved.add(`keyword:${entry.id}`);
      continue;
    }
    for (const form of keyword.data.forms) {
      const owner = forms.get(form);
      if (owner === undefined) forms.set(form, keyword.data.id);
      else if (owner !== keyword.data.id) shared.add(form);
    }
  }
  for (const form of shared) forms.delete(form);
  return Object.fromEntries(forms);
}

/**
 * The entities a card points at that need cards of their own, so the app can open them from the
 * card: the nodes of an ascendancy.
 */
export function linkedRefs(card: GuideEntityCard): { kind: EntityKind; id: string }[] {
  if (card.kind !== "ascendancy") return [];
  return card.nodes.flatMap((n) =>
    n.id === undefined ? [] : [{ kind: "passiveNode" as const, id: n.id }],
  );
}
