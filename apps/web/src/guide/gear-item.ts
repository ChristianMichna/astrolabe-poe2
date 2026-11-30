import type { ItemModView, ItemView } from "@astrolabe/ui";
import type { GuideItemCard, GuideItemLine } from "@astrolabe/contracts/guide";
import { propertyViews, requirementViews, unshownPropertyCount } from "./item-properties";
import { formatNumber } from "./RichTextView";
import { ENTITY_CARDS } from "./entity-cards-config";

/** URL of an image of the data release the server runs with. */
export const releaseAssetUrl = (path: string): string => `/api/release-assets/${path}`;

const RARITY_BY_NAME = { normal: "normal", magic: "magic", rare: "rare" } as const;

/** The look of the card; null when the release gives no (known) name for the rarity. */
export function rarityOf(card: GuideItemCard): ItemView["rarity"] | null {
  if (card.kind === "unique") return "unique";
  const key = card.rarityName?.toLowerCase() ?? "";
  return key in RARITY_BY_NAME ? RARITY_BY_NAME[key as keyof typeof RARITY_BY_NAME] : null;
}

function modView(line: GuideItemLine, index: number, implicit: boolean): ItemModView {
  return {
    id: line.modId ?? `line-${index}`,
    text: line.text ?? `Unknown modifier${line.modId === undefined ? "" : ` (${line.modId})`}`,
    // Tiers are not shown on guide cards, so the prefix/suffix split stays invisible here.
    kind: implicit ? "implicit" : line.generationType === "suffix" ? "suffix" : "prefix",
    ...(line.tier === undefined ? {} : { tier: line.tier }),
  };
}

/** What the card leaves out or picks, said in one quiet note under it. */
function itemNote(card: GuideItemCard): { note?: string } {
  const unshown = unshownPropertyCount(card.baseProperties);
  const notes = [
    card.variantName !== undefined
      ? `Variant: ${card.variantName}.`
      : card.variantLinesOmitted === true
        ? "Lines that differ between the variants of this unique are not shown."
        : undefined,
    unshown === 0
      ? undefined
      : `${formatNumber(unshown)} base ${unshown === 1 ? "value is" : "values are"} not shown.`,
  ].filter((n): n is string => n !== undefined);
  return notes.length === 0 ? {} : { note: notes.join(" ") };
}

export function toItemView(
  card: GuideItemCard,
  id: string,
  dataRelease: string,
  acquisition?: string,
): ItemView {
  return {
    id,
    // An unknown rarity gets the plain look and a visible note next to the card.
    rarity: rarityOf(card) ?? "normal",
    ...(card.name === undefined ? {} : { name: card.name }),
    baseType: card.baseName,
    itemClass: card.itemClass,
    properties: propertyViews(card.baseProperties),
    // Local modifiers change an item's own values (a Path of Building number): these are the base's.
    ...(card.explicits.length > 0 ? { propertiesCaption: "Base values" } : {}),
    // The base's requirements only fit a plain base: modifiers can require more.
    requirements: card.explicits.length === 0 ? requirementViews(card.baseRequirements) : [],
    ...(card.icon === undefined ? {} : { art: releaseAssetUrl(card.icon) }),
    implicits: card.implicits.map((l, i) => modView(l, i, true)),
    explicits: card.explicits.map((l, i) => modView(l, i, false)),
    ...(acquisition === undefined ? {} : { acquisition }),
    ...(card.icon === undefined ? {} : { artCredit: ENTITY_CARDS.artCredit }),
    ...itemNote(card),
    provenance: { kind: "gamedata", dataRelease },
  };
}
