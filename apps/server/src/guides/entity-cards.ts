import {
  Ascendancy,
  BaseItem,
  CharacterClass,
  CraftingAction,
  Gem,
  Mod,
  PassiveNode,
} from "@astrolabe/contracts/catalog";
import type { EntityKind } from "@astrolabe/contracts/common";
import type { GuideEntityCard, PublishedGuide } from "@astrolabe/contracts/guide";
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

/** The highest level the guide's plan uses each gem at, over all stages and skill setups. */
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
    lines: [],
    untranslated: Object.keys(level.stats).length,
    ...(gem.icon === undefined ? {} : { icon: gem.icon }),
  };
}

/** The hover card of one entity, or undefined when the catalog cannot describe it. */
export function entityCard(
  catalog: CatalogPort,
  kind: EntityKind,
  id: string,
  gemLevels: ReadonlyMap<string, number>,
): GuideEntityCard | undefined {
  switch (kind) {
    case "baseItem": {
      const base = entityOf(catalog, kind, id, BaseItem);
      const item = base && plainBaseCard(base, catalog);
      return item ? { kind: "item", item } : undefined;
    }
    case "uniqueItem": {
      const item = itemCard(ItemSpec.parse({ kind: "unique", uniqueId: id }), catalog, new Set());
      return item ? { kind: "item", item } : undefined;
    }
    case "gem": {
      const gem = entityOf(catalog, kind, id, Gem);
      return gem && gemCard(gem, gemLevels.get(id));
    }
    case "passiveNode": {
      const node = entityOf(catalog, kind, id, PassiveNode);
      if (node === undefined) return undefined;
      const ascendancy =
        node.ascendancyId === undefined
          ? undefined
          : entityOf(catalog, "ascendancy", node.ascendancyId, Ascendancy);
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
      const notables = asc.nodeIds
        .map((n) => entityOf(catalog, "passiveNode", n, PassiveNode))
        .filter((n): n is PassiveNode => n !== undefined && n.kind === "notable")
        .map((n) => n.name);
      return {
        kind: "ascendancy",
        name: asc.name,
        ...(cls === undefined ? {} : { className: cls.name }),
        notables,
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
    default:
      return undefined;
  }
}
