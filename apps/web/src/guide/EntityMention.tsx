import type { ReactNode } from "react";
import { EntityTooltip, HoverCard, ItemTooltip } from "@astrolabe/ui";
import type { EntityTooltipView } from "@astrolabe/ui";
import { keywordSpans } from "@astrolabe/contracts/catalog";
import type { ItemView } from "@astrolabe/ui";
import { mentionCard, type MentionCard, type MentionSource } from "./entity-card";
import { nameOf } from "./RichTextView";
import { commentAnchor } from "../comments/anchors";

/** How an entity kind is named in the label of a comment ("Gem: Spark"). */
const KIND_LABEL: Readonly<Record<string, string>> = {
  gem: "Gem",
  uniqueItem: "Unique",
  baseItem: "Base item",
  passiveNode: "Passive",
  ascendancy: "Ascendancy",
  keyword: "Mechanic",
  mod: "Modifier",
  currency: "Currency",
};

/** The card's lines, where a line names an entity with a card, as that entity's own mention. */
function withLinkedLines(
  view: MentionSource,
  entity: EntityTooltipView,
  refs: readonly ({ kind: "passiveNode"; id: string } | undefined)[] | undefined,
): EntityTooltipView {
  if (refs === undefined || entity.lines === undefined) return entity;
  return {
    ...entity,
    lines: entity.lines.map((line, i) => {
      const ref = refs[i];
      return ref === undefined ? (
        line
      ) : (
        <EntityMention key={`${ref.kind}:${ref.id}`} view={view} entity={ref} />
      );
    }),
  };
}

/**
 * A card text with every game mechanic it names (`GuideView.keywordForms`) as a mention of that
 * mechanic, so a pinned card opens the mechanic's explanation next to it. `self` is the keyword
 * the text explains, which does not link to itself.
 */
function withKeywords(view: MentionSource, text: string, self?: string): ReactNode {
  // only mechanics with a name: a mention without one would show its id instead of the word
  const spans = keywordSpans(text, view.keywordForms).filter(
    (s) => s.keywordId !== self && view.names[`keyword:${s.keywordId}`] !== undefined,
  );
  if (spans.length === 0) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    parts.push(
      <EntityMention
        key={`${String(span.start)}:${span.keywordId}`}
        view={view}
        entity={{ kind: "keyword", id: span.keywordId }}
        term
      >
        {text.slice(span.start, span.end)}
      </EntityMention>,
    );
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** The card with the mechanics its texts name linked (see `withKeywords`). */
function withKeywordsInCard(view: MentionSource, card: MentionCard, self?: string): MentionCard {
  const link = (node: ReactNode): ReactNode =>
    typeof node === "string" ? withKeywords(view, node, self) : node;
  if (card.kind === "item") {
    const mods = (list: ItemView["implicits"]) =>
      list.map((m) => ({ ...m, content: withKeywords(view, m.text, self) }));
    return {
      ...card,
      item: {
        ...card.item,
        implicits: mods(card.item.implicits),
        explicits: mods(card.item.explicits),
      },
    };
  }
  const { entity } = card;
  return {
    ...card,
    entity: {
      ...entity,
      ...(entity.description === undefined ? {} : { description: link(entity.description) }),
      ...(entity.lines === undefined ? {} : { lines: entity.lines.map(link) }),
      ...(entity.lineGroups === undefined
        ? {}
        : { lineGroups: entity.lineGroups.map((g) => ({ ...g, lines: g.lines.map(link) })) }),
    },
  };
}

/**
 * An entity named in the guide: its catalog name in bold and, where the server sent a card for
 * it, the card on hover, focus or tap (items with their base values, gems, passives, modifiers).
 * A click pins the card; names inside a pinned card (the nodes of an ascendancy) open their own.
 * An entity the catalog does not know is shown as its id and marked, never guessed.
 */
export function EntityMention({
  view,
  entity,
  card: withCard = true,
  children,
  term = false,
}: {
  view: MentionSource;
  entity: { kind: string; id: string };
  /** False where the name sits inside another interactive element: no card, just the name. */
  card?: boolean;
  /** Text to show instead of the catalog name (the name is still what the card describes). */
  children?: ReactNode;
  /** A mechanic named inside a card's text: not bold, so the line reads as the game writes it. */
  term?: boolean;
}) {
  const name = nameOf(view, entity);
  if (name === undefined) {
    return (
      <span className="guide-unresolved" title="Not in the catalog of this release">
        {entity.id}
      </span>
    );
  }
  // Every named entity is its own comment target ("Gem: Spark"), the way a pin finds it again.
  const mark = commentAnchor(
    `${entity.kind}:${entity.id}`,
    `${KIND_LABEL[entity.kind] ?? entity.kind}: ${name}`,
  );
  const label = term ? (
    <span className="guide-entity guide-entity--term" data-kind={entity.kind} {...mark}>
      {children ?? name}
    </span>
  ) : (
    <strong className="guide-entity" data-kind={entity.kind} {...mark}>
      {children ?? name}
    </strong>
  );
  const plain = withCard ? mentionCard(view, entity) : undefined;
  if (plain === undefined) return label;
  return (
    <HoverCard card={<MentionCardView view={view} entity={entity} card={plain} />}>
      {label}
    </HoverCard>
  );
}

/**
 * The card of a mention with its links (mechanics named in its texts, nodes of an ascendancy).
 * A component of its own, so the links are worked out only when the card opens, not for every
 * name in the guide.
 */
export function MentionCardView({
  view,
  entity,
  card: plain,
}: {
  view: MentionSource;
  entity: { kind: string; id: string };
  card: MentionCard;
}) {
  const card = withKeywordsInCard(view, plain, entity.kind === "keyword" ? entity.id : undefined);
  return card.kind === "item" ? (
    <ItemTooltip item={card.item} />
  ) : (
    <EntityTooltip entity={withLinkedLines(view, card.entity, card.lineRefs)} />
  );
}
