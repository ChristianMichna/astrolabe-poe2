import { useState } from "react";
import { HoverCard } from "@astrolabe/ui";
import { commentAnchor } from "../comments/anchors";
import { mentionCard, type MentionSource } from "./entity-card";
import { EntityMention, MentionCardView } from "./EntityMention";
import { releaseAssetUrl } from "./gear-item";
import { nameOf } from "./RichTextView";

/** How a gem icon is marked against the stage before. */
export type GemIconMark = "new" | "removed";

/**
 * A gem as its art from the data release (the in-game inventory picture), with the gem's hover
 * card on hover, focus or tap; a click pins the card. The name is the image's text, so a screen
 * reader and the comment label still name the gem. A gem the release has no art for (or whose
 * picture fails to load) falls back to its name as a mention, or to an empty socket where its
 * name stands beside it; one the catalog does not know shows its id, marked, never guessed.
 */
export function GemIcon({
  view,
  gemId,
  size = "support",
  mark,
  besideName = false,
}: {
  view: MentionSource;
  gemId: string;
  /** `skill` for the skill gem a setup is named after, `support` for a socketed support. */
  size?: "skill" | "support";
  mark?: GemIconMark | undefined;
  /**
   * True where the gem's name stands right beside the picture: a gem without art then leaves an
   * empty socket instead of repeating its name.
   */
  besideName?: boolean;
}) {
  const entity = { kind: "gem", id: gemId };
  const card = view.entities[`gem:${gemId}`];
  const art = card?.kind === "gem" ? card.icon : undefined;
  // A picture the release lists but cannot serve falls back like a gem without one.
  const [broken, setBroken] = useState(false);
  const icon = broken ? undefined : art;
  const name = nameOf(view, entity);
  const classes = [
    "gem-icon",
    `gem-icon--${size}`,
    mark === undefined ? "" : `gem-icon--${mark}`,
    icon === undefined ? "gem-icon--text" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const markText = mark === "new" ? " (new)" : mark === "removed" ? " (removed)" : "";
  if (besideName) {
    // The name beside it names the gem, opens its card and carries its comment anchor; the
    // picture only shows the gem, so a reader does not tab through every skill twice.
    return icon === undefined ? (
      <span className={`gem-icon gem-icon--${size} gem-icon--blank`} aria-hidden="true" />
    ) : (
      <span className={classes} aria-hidden="true">
        <img
          src={releaseAssetUrl(icon)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
        />
      </span>
    );
  }
  if (icon === undefined || name === undefined) {
    return (
      <span className={classes}>
        <EntityMention view={view} entity={entity} />
        {markText === "" ? null : <span className="ef-visually-hidden">{markText}</span>}
      </span>
    );
  }
  const image = (
    <span className={classes} {...commentAnchor(`gem:${gemId}`, `Gem: ${name}`)}>
      <img
        src={releaseAssetUrl(icon)}
        alt={`${name}${markText}`}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBroken(true)}
      />
    </span>
  );
  const hover = mentionCard(view, entity);
  if (hover === undefined) return image;
  return (
    <HoverCard
      className="gem-icon__trigger"
      card={<MentionCardView view={view} entity={entity} card={hover} />}
    >
      {image}
    </HoverCard>
  );
}
