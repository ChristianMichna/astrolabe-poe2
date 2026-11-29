import type { ReactNode } from "react";
import { EntityTooltip, HoverCard, ItemTooltip } from "@astrolabe/ui";
import type { GuideView } from "@astrolabe/contracts/guide";
import { mentionCard } from "./entity-card";
import { nameOf } from "./RichTextView";

/**
 * An entity named in the guide: its catalog name in bold and, where the server sent a card for
 * it, the card on hover, focus or tap (items with their base values, gems, passives, modifiers).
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
          <EntityTooltip entity={card.entity} />
        )
      }
    >
      {label}
    </HoverCard>
  );
}
