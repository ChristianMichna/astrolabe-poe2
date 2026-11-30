import type { EntityTooltipView, ItemView } from "@astrolabe/ui";
import type { GuideEntityCard, GuideView } from "@astrolabe/contracts/guide";
import { releaseAssetUrl, toItemView } from "./gear-item";
import { requirementViews } from "./item-properties";
import { formatNumber, nameKey } from "./RichTextView";
import { ENTITY_CARDS } from "./entity-cards-config";

export { ENTITY_CARDS };

/**
 * What cards are made from: the cards, names and mechanics of a guide view, or of a catalog entry
 * (the catalog browser has no guide).
 */
export type MentionSource = Pick<
  GuideView,
  "entities" | "names" | "keywordForms" | "catalogReleaseId"
>;

/** What a hover card shows: an item slate or the card of another entity. */
export type MentionCard =
  | { readonly kind: "item"; readonly item: ItemView }
  | {
      readonly kind: "entity";
      readonly entity: EntityTooltipView;
      /**
       * Per line of `entity.lines`, the entity the line names when it has a card of its own
       * (e.g. a node of an ascendancy); such a line opens that card from a pinned card.
       */
      readonly lineRefs?: readonly ({ kind: "passiveNode"; id: string } | undefined)[];
    };

/** Game art from the data release with its credit, or nothing when the release has none. */
const art = (icon: string | undefined): { art?: string } =>
  icon === undefined ? {} : { art: releaseAssetUrl(icon) };

/** Upper-cases the first letter of a release id for a kicker ("notable" → "Notable"). */
const label = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

/**
 * The hover card of an entity, built only from the server's catalog card. Undefined when the
 * server has no card for it (unknown entity, guide of another release): the name then stays plain.
 */
export function mentionCard(
  view: MentionSource,
  ref: { kind: string; id: string },
): MentionCard | undefined {
  const key = nameKey(ref);
  const card: GuideEntityCard | undefined = view.entities[key];
  if (card === undefined) return undefined;
  const provenance = { kind: "gamedata", dataRelease: view.catalogReleaseId } as const;
  const base = { id: key, provenance };
  switch (card.kind) {
    case "item":
      return { kind: "item", item: toItemView(card.item, key, view.catalogReleaseId) };
    case "gem": {
      const statSets = card.statSets.filter((set) => set.lines.length > 0);
      // A gem without any texts just shows no stats section (Christian, 30.11.); a list that
      // shows only part of the gem's stats still says so, so it never reads as complete.
      const stats =
        card.untranslated > 0 && statSets.length > 0
          ? "Some of the gem's stats have no text in this data release."
          : undefined;
      return {
        kind: "entity",
        entity: {
          ...base,
          tone: "gem",
          kicker: ["Gem", label(card.gemKind)],
          title: card.name,
          subtitle: card.levelFromGuide
            ? `Level ${formatNumber(card.level)} in this guide`
            : `Level ${formatNumber(card.level)}`,
          tags: card.tags.map((t) => t.replace(/_/g, " ")),
          requirements: requirementViews(card.requirements),
          ...(card.description === undefined ? {} : { description: card.description }),
          lineGroups: statSets.map((set) =>
            set.label === undefined ? { lines: set.lines } : { label: set.label, lines: set.lines },
          ),
          ...(stats === undefined ? {} : { note: stats }),
          ...art(card.icon),
        },
      };
    }
    case "passiveNode":
      return {
        kind: "entity",
        entity: {
          ...base,
          tone:
            card.ascendancyName === undefined
              ? (ENTITY_CARDS.nodeTones[card.nodeKind] ?? "passive")
              : "ascendancy",
          kicker: [
            card.ascendancyName === undefined ? "Passive" : card.ascendancyName,
            label(card.nodeKind),
          ],
          title: card.name,
          lines: card.lines,
          ...(card.lines.length === 0
            ? { note: "This data release has no text for this passive." }
            : {}),
        },
      };
    case "mod":
      return {
        kind: "entity",
        entity: {
          ...base,
          tone: "mod",
          kicker: [
            "Modifier",
            ...(card.tier === undefined ? [] : [`Tier ${formatNumber(card.tier)}`]),
          ],
          // The text is what the reader pointed at; the title says what kind of line it is.
          title: `${label(card.generationType)} modifier`,
          lines: card.lines,
          ...(card.requiredLevel > 0
            ? {
                requirements: [
                  { label: "Level", value: formatNumber(card.requiredLevel), met: true },
                ],
              }
            : {}),
          ...(card.untranslated > 0
            ? { note: "This data release has no text for this modifier." }
            : {}),
        },
      };
    case "ascendancy": {
      const nodes = card.nodes.filter((n) =>
        ENTITY_CARDS.ascendancyListedKinds.includes(n.nodeKind),
      );
      const listed = nodes.map((n) => n.name);
      return {
        kind: "entity",
        lineRefs: nodes.map((n) =>
          n.id !== undefined &&
          view.entities[`passiveNode:${n.id}`] !== undefined &&
          view.names[`passiveNode:${n.id}`] !== undefined
            ? { kind: "passiveNode" as const, id: n.id }
            : undefined,
        ),
        entity: {
          ...base,
          tone: "ascendancy",
          kicker: ["Ascendancy", ...(card.className === undefined ? [] : [card.className])],
          title: card.name,
          lines: listed,
          ...(listed.length === 0
            ? { note: "This data release lists no passives of this kind for the ascendancy." }
            : {}),
        },
      };
    }
    case "craftingAction":
      return {
        kind: "entity",
        entity: {
          ...base,
          tone: "currency",
          kicker: ["Crafting", label(card.actionKind)],
          title: card.name,
          ...art(card.icon),
        },
      };
    case "characterClass":
      return {
        kind: "entity",
        entity: { ...base, tone: "plain", kicker: ["Class"], title: card.name },
      };
    case "keyword":
      return {
        kind: "entity",
        entity: {
          ...base,
          tone: "plain",
          kicker: ["Mechanic"],
          title: card.name,
          description: card.definition,
        },
      };
  }
}
