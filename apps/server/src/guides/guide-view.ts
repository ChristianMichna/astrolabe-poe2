import { CalcResult } from "@astrolabe/contracts/calc";
import { CalcId, type EntityKind } from "@astrolabe/contracts/common";
import { BaseItem, Mod, UniqueItem, keywordSpans } from "@astrolabe/contracts/catalog";
import type { ItemSpec } from "@astrolabe/contracts/build";
import type { PatchCheckOutcome } from "@astrolabe/contracts";
import type {
  GuideCarriedOver,
  GuideGearEntry,
  GuideItemCard,
  GuideItemLine,
  GuideView,
  PublishedGuide,
} from "@astrolabe/contracts/guide";
import { collectCalcIds } from "@astrolabe/contracts/guide";
import { collectGuideRefs } from "@astrolabe/revalidate";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";
import {
  type CardContext,
  cardContext,
  cardTexts,
  entityCard,
  itemCardTexts,
  linkedRefs,
  releaseKeywordForms,
} from "./entity-cards.js";

/** One modifier line with its catalog text; an unknown mod is listed in `unresolved`. */
function modLine(catalog: CatalogPort, modId: string, unresolved: Set<string>): GuideItemLine {
  const parsed = Mod.safeParse(catalog.get({ kind: "mod", id: modId })?.entity);
  if (!parsed.success) unresolved.add(`mod:${modId}`);
  const mod = parsed.success ? parsed.data : undefined;
  return {
    modId,
    ...(mod?.text === undefined ? {} : { text: mod.text }),
    ...(mod === undefined ? {} : { generationType: mod.generationType }),
    ...(mod?.tier === undefined ? {} : { tier: mod.tier }),
    ...(mod === undefined || mod.tradeFilters.length === 0
      ? {}
      : { tradeFilters: mod.tradeFilters }),
  };
}

/** The item as the catalog describes it, or null where the catalog lacks it (listed in `unresolved`). */
export function itemCard(
  spec: ItemSpec,
  catalog: CatalogPort,
  unresolved: Set<string>,
): GuideItemCard | null {
  const lookup = <T>(
    kind: "baseItem" | "uniqueItem" | "mod",
    id: string,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  ): T | undefined => {
    const parsed = schema.safeParse(catalog.get({ kind, id })?.entity);
    if (parsed.success) return parsed.data;
    unresolved.add(`${kind}:${id}`);
    return undefined;
  };
  const line = (modId: string): GuideItemLine => modLine(catalog, modId, unresolved);
  if (spec.kind === "unique") {
    const unique = lookup("uniqueItem", spec.uniqueId, UniqueItem);
    const base = unique && lookup("baseItem", unique.baseItemId, BaseItem);
    if (unique === undefined || base === undefined) return null;
    // Without a chosen variant, only the lines every variant has are the unique's for sure.
    const variant = unique.variants.find((v) => v.id === spec.variantId);
    if (spec.variantId !== undefined && variant === undefined)
      unresolved.add(`uniqueVariant:${unique.id}:${spec.variantId}`);
    const omitted = spec.variantId === undefined && unique.variants.length > 0;
    const lines = unique.mods.filter(
      (m) =>
        m.variantIds === undefined ||
        (spec.variantId !== undefined && m.variantIds.includes(spec.variantId)),
    );
    return {
      kind: "unique",
      name: unique.name,
      uniqueId: unique.id,
      ...(variant === undefined ? {} : { variantName: variant.name }),
      ...(omitted ? { variantLinesOmitted: true } : {}),
      baseName: base.name,
      ...(unique.icon === undefined ? {} : { icon: unique.icon }),
      itemClass: base.itemClass,
      baseProperties: base.properties,
      implicits: base.implicitModIds.map((id) => line(id)),
      explicits: lines.map((m) => ({
        ...(m.modId === undefined ? {} : { modId: m.modId }),
        ...(m.text === undefined ? {} : { text: m.text }),
      })),
    };
  }
  const base = lookup("baseItem", spec.baseItemId, BaseItem);
  if (base === undefined) return null;
  const rarity = catalog.release?.rarities?.rarities.find((r) => r.id === spec.rarity);
  if (rarity === undefined) unresolved.add(`rarity:${spec.rarity}`);
  return {
    kind: "crafted",
    rarityId: spec.rarity,
    ...(rarity === undefined ? {} : { rarityName: rarity.name }),
    ...baseCard(base, catalog, unresolved),
    explicits: spec.mods.map((m) => line(m.modId)),
  };
}

/**
 * A base item on its own, as the game shows a plain drop: the release's first rarity (its plain
 * one) and no explicit modifiers. Without a rarity list in the release the card has no rarity.
 */
export function plainBaseCard(
  base: BaseItem,
  catalog: CatalogPort,
  unresolved: Set<string>,
): GuideItemCard {
  const plain = catalog.release?.rarities?.rarities[0];
  return {
    kind: "crafted",
    ...(plain === undefined ? {} : { rarityId: plain.id, rarityName: plain.name }),
    ...baseCard(base, catalog, unresolved),
    explicits: [],
  };
}

/** What a crafted item takes from its base: name, image, class, properties, implicits. */
function baseCard(
  base: BaseItem,
  catalog: CatalogPort,
  unresolved: Set<string>,
): Pick<
  GuideItemCard,
  "baseName" | "icon" | "itemClass" | "baseProperties" | "baseRequirements" | "implicits"
> {
  return {
    baseName: base.name,
    ...(base.icon === undefined ? {} : { icon: base.icon }),
    itemClass: base.itemClass,
    baseProperties: base.properties,
    baseRequirements: base.requirements,
    implicits: base.implicitModIds.map((id) => modLine(catalog, id, unresolved)),
  };
}

function gearEntries(
  guide: PublishedGuide,
  catalog: CatalogPort,
  current: boolean,
  unresolved: Set<string>,
): GuideGearEntry[] {
  const card = (spec: ItemSpec): GuideItemCard | null =>
    current ? itemCard(spec, catalog, unresolved) : null;
  return guide.gear.tiers.flatMap((tier) =>
    tier.slots.map((slot) => {
      const minimum = slot.minimum === undefined ? undefined : card(slot.minimum);
      return {
        budgetTier: tier.budgetTier,
        slot: slot.slot,
        target: card(slot.target),
        ...(minimum === undefined ? {} : { minimum }),
        alternatives: slot.alternatives.map(card),
      };
    }),
  );
}

/**
 * The display name of a referenced entity. A mod has no name in the catalog; its rendered text
 * (lines joined with "; ") stands in for it, so a mod id in a guide reads like the game shows it.
 */
export function refName(catalog: CatalogPort, kind: EntityKind, id: string): string | undefined {
  const entry = catalog.get({ kind, id });
  if (entry === undefined) return undefined;
  if (entry.name !== undefined) return entry.name;
  if (kind !== "mod") return undefined;
  const mod = Mod.safeParse(entry.entity);
  if (!mod.success || mod.data.text === undefined) return undefined;
  const lines = mod.data.text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return lines.length === 0 ? undefined : lines.join("; ");
}

/**
 * The stored results behind the guide's numbers, keyed by `calcId`. A result that is not stored,
 * breaks the contract or carries another `calcId` is left out and listed in `missing`.
 */
export async function loadStoredResults(
  guide: PublishedGuide,
  calc: CalcPort,
): Promise<{ results: Record<string, CalcResult>; missing: string[] }> {
  const loaded = await Promise.all(
    collectCalcIds(guide).map(async (raw) => {
      const calcId = CalcId.safeParse(raw);
      if (!calcId.success) return { raw, result: undefined };
      return { raw, result: await calc.getResult(calcId.data) };
    }),
  );
  const results: Record<string, CalcResult> = {};
  const missing: string[] = [];
  for (const { raw, result } of loaded) {
    const valid = CalcResult.safeParse(result);
    if (valid.success && valid.data.calcId === raw) results[raw] = valid.data;
    else missing.push(raw);
  }
  return { results, missing };
}

/**
 * How a guide of an older release may be shown with the running catalog: only with a patch
 * check of exactly this revision, from its release to the running one, that removed no id the
 * guide uses. Anything else (no check, an error, another revision, `broken`) carries nothing over.
 */
export function carryOverOf(
  guide: PublishedGuide,
  catalogReleaseId: string,
  outcome: PatchCheckOutcome | undefined,
): GuideCarriedOver | undefined {
  if (guide.metadata.dataReleaseId === catalogReleaseId) return undefined;
  if (outcome?.kind !== "status") return undefined;
  const { status } = outcome;
  if (
    status.guideId !== guide.metadata.guideId ||
    status.guideRevision !== guide.metadata.revision ||
    status.fromReleaseId !== guide.metadata.dataReleaseId ||
    status.toReleaseId !== catalogReleaseId ||
    status.verdict === "broken"
  ) {
    return undefined;
  }
  return {
    fromReleaseId: status.fromReleaseId,
    verdict: status.verdict,
    checkedAt: status.checkedAt,
  };
}

/**
 * The guide with the names of the entities it refers to and the stored results behind its
 * numbers. A name or result that is not available stays absent and is listed in `unresolved`.
 * A guide of another data release gets no names at all (an id can mean something else there),
 * unless its patch check carries it over (see `carryOverOf`); a stored result that is not a
 * valid result any more is listed, never passed on.
 */
export async function buildGuideView(
  guide: PublishedGuide,
  catalog: CatalogPort,
  calc: CalcPort,
  patchCheck?: PatchCheckOutcome,
): Promise<GuideView> {
  const carriedOver = carryOverOf(guide, catalog.dataReleaseId, patchCheck);
  const own = guide.metadata.dataReleaseId === catalog.dataReleaseId;
  // names, gear and the tree come from the running catalog for its own guides and carried-over ones
  const current = own || carriedOver !== undefined;
  const unresolved = new Set<string>();
  const names: Record<string, string> = {};
  const entities: GuideView["entities"] = {};
  const context = current ? cardContext(guide, catalog, unresolved) : undefined;
  const seen = new Set<string>();
  // The guide's own references first, then what their cards point at (one level: the nodes of
  // an ascendancy), so a card can open the cards it names.
  const queue: { kind: EntityKind; id: string; linked: boolean }[] = collectGuideRefs(guide).map(
    (ref) => ({ ...ref, linked: false }),
  );
  for (let i = 0; i < queue.length; i++) {
    const ref = queue[i];
    if (ref === undefined) break;
    const key = `${ref.kind}:${ref.id}`;
    // A card may already have listed this key as unresolved; its own name is still looked up.
    if (seen.has(key)) continue;
    seen.add(key);
    const name = current ? refName(catalog, ref.kind, ref.id) : undefined;
    if (name === undefined) {
      unresolved.add(key);
      continue;
    }
    names[key] = name;
    const card = context && entityCard(catalog, ref.kind, ref.id, context);
    if (card === undefined) continue;
    entities[key] = card;
    if (!ref.linked) for (const linked of linkedRefs(card)) queue.push({ ...linked, linked: true });
  }
  const { results, missing } = await loadStoredResults(guide, calc);
  for (const raw of missing) unresolved.add(`calc:${raw}`);
  const gear = gearEntries(guide, catalog, current, unresolved);
  const keywordForms = context
    ? addKeywordCards(catalog, context, gear, names, entities, unresolved)
    : {};
  return {
    guide,
    catalogReleaseId: catalog.dataReleaseId,
    current: own,
    ...(carriedOver === undefined ? {} : { carriedOver }),
    gear,
    names,
    entities,
    keywordForms,
    results,
    unresolved: [...unresolved],
  };
}

/**
 * Adds the cards of the game mechanics (keywords) that the texts of the cards and of the gear
 * name, and of those their own definitions name, so the app can open them from any card.
 * Returns the forms of the keywords that got a card; a keyword without one is never linked.
 */
function addKeywordCards(
  catalog: CatalogPort,
  context: CardContext,
  gear: GuideGearEntry[],
  names: Record<string, string>,
  entities: GuideView["entities"],
  unresolved: Set<string>,
): Record<string, string> {
  const forms = releaseKeywordForms(catalog, unresolved);
  if (Object.keys(forms).length === 0) return {};
  const texts = [
    ...Object.values(entities).flatMap(cardTexts),
    ...gear.flatMap((g) =>
      [g.target, g.minimum, ...g.alternatives].flatMap((c) =>
        c === null || c === undefined ? [] : itemCardTexts(c),
      ),
    ),
  ];
  const linked = new Set<string>();
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    if (text === undefined) break;
    for (const span of keywordSpans(text, forms)) {
      const key = `keyword:${span.keywordId}`;
      if (linked.has(key)) continue;
      linked.add(key);
      const name = refName(catalog, "keyword", span.keywordId);
      const card =
        name === undefined ? undefined : entityCard(catalog, "keyword", span.keywordId, context);
      if (name === undefined || card === undefined) {
        unresolved.add(key);
        continue;
      }
      names[key] = name;
      entities[key] = card;
      texts.push(...cardTexts(card));
    }
  }
  return Object.fromEntries(
    Object.entries(forms).filter(([, id]) => entities[`keyword:${id}`] !== undefined),
  );
}
