import type { ReactNode } from "react";
import { EntityTooltip, HoverCard, ItemTooltip } from "@astrolabe/ui";
import type { EntityTooltipView } from "@astrolabe/ui";
import type { GuideView } from "@astrolabe/contracts/guide";
import { mentionCard } from "./entity-card";
import { nameOf } from "./RichTextView";

/** The card's lines, where a line names an entity with a card, as that entity's own mention. */
function withLinkedLines(
  view: GuideView,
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
}: {
  view: GuideView;
  entity: { kind: string; id: string };
  /** False where the name sits inside another interactive element: no card, just the name. */
  card?: boolean;
  /** Text to show instead of the catalog name (the name is still what the card describes). */
  children?: ReactNode;
}) {
  const name = nameOf(view, entity);
  if (name === undefined) {
    return (
      <span className="guide-unresolved" title="Not in the catalog of this release">
        {entity.id}
      </span>
    );
  }
  const label = <strong className="guide-entity">{children ?? name}</strong>;
  const card = withCard ? mentionCard(view, entity) : undefined;
  if (card === undefined) return label;
  return (
    <HoverCard
      card={
        card.kind === "item" ? (
          <ItemTooltip item={card.item} />
        ) : (
          <EntityTooltip entity={withLinkedLines(view, card.entity, card.lineRefs)} />
        )
      }
    >
      {label}
    </HoverCard>
  );
}
