import type { ReactElement, ReactNode } from "react";
import { Fragment } from "react";
import { ProvenanceBadge } from "./Provenance";
import type { ItemPropertyView, ItemRequirementView } from "./ItemTooltip";
import type { ProvenanceView } from "./provenance-model";
import "./item-tooltip.css";
import "./entity-tooltip.css";

/** Colour family of a card: gems, passives by weight, ascendancy, modifiers, currency. */
export type EntityTone =
  "gem" | "passive" | "notable" | "keystone" | "ascendancy" | "mod" | "currency" | "plain";

/**
 * Display model of a card for anything that is not an item: a gem, a passive, a modifier, an
 * ascendancy, a currency. Every text comes from the catalog; the component types none of it.
 */
export interface EntityTooltipView {
  readonly id: string;
  readonly tone: EntityTone;
  /** Mono kicker above the title, e.g. ["Skill gem", "Attack"]. */
  readonly kicker: readonly string[];
  readonly title: string;
  readonly subtitle?: string;
  /** Image URL (game art from the data release); the card works without one. */
  readonly art?: string;
  /** Credit shown in the footer while the card shows `art` (game graphics are always credited). */
  readonly artCredit?: string;
  readonly tags?: readonly string[];
  readonly properties?: readonly ItemPropertyView[];
  readonly requirements?: readonly ItemRequirementView[];
  /** Text or React nodes, e.g. a `HoverCard` on a game mechanic the text names (sub-card). */
  readonly description?: ReactNode;
  /**
   * Effect lines (stats, modifier text) in the order the catalog gives them. A line may be a
   * node, e.g. a name that opens its own card from a pinned card.
   */
  readonly lines?: readonly ReactNode[];
  /**
   * Further effect lines in named groups, each in its own section after `lines`: e.g. the stat
   * sets of a gem ("Projectile", "Beam"). A group without a label is shown without a caption.
   */
  readonly lineGroups?: readonly EntityLineGroupView[];
  /** A quiet remark under the lines, e.g. what the data release does not describe. */
  readonly note?: string;
  readonly provenance: ProvenanceView;
}

/** A group of effect lines with an optional caption. */
export interface EntityLineGroupView {
  readonly label?: string;
  readonly lines: readonly ReactNode[];
}

export interface EntityTooltipProps {
  readonly entity: EntityTooltipView;
  readonly className?: string;
}

/** Card for a gem, passive, modifier, ascendancy or currency in the item slate's look. */
export function EntityTooltip({ entity, className }: EntityTooltipProps) {
  const sections: ReactElement[] = [];
  if (entity.tags !== undefined && entity.tags.length > 0) {
    sections.push(
      <p key="tags" className="ef-item__section ef-entity__tags">
        {entity.tags.join(", ")}
      </p>,
    );
  }
  if (entity.properties !== undefined && entity.properties.length > 0) {
    sections.push(
      <dl key="props" className="ef-item__section ef-item__props">
        {entity.properties.map((p) => (
          <div key={p.label} className="ef-item__prop">
            <dt>{p.label}:</dt>
            <dd className="ef-item__prop-value">{p.value}</dd>
          </div>
        ))}
      </dl>,
    );
  }
  if (entity.requirements !== undefined && entity.requirements.length > 0) {
    sections.push(
      <p key="reqs" className="ef-item__section ef-item__reqs">
        <span className="ef-item__reqs-label">Requires </span>
        {entity.requirements.map((r, i) => (
          <Fragment key={r.label}>
            {i > 0 ? ", " : null}
            <span className="ef-item__req">
              {r.label} <span className="ef-numeric">{r.value}</span>
            </span>
          </Fragment>
        ))}
      </p>,
    );
  }
  if (entity.description !== undefined) {
    sections.push(
      <p key="desc" className="ef-item__section ef-entity__description">
        {entity.description}
      </p>,
    );
  }
  const lineList = (lines: readonly ReactNode[], label: string) => (
    <ul className="ef-item__mods" aria-label={label}>
      {lines.map((line, i) => (
        <li key={i} className="ef-item__mod ef-entity__line">
          <span className="ef-item__mod-text">{line}</span>
        </li>
      ))}
    </ul>
  );
  const groups = (entity.lineGroups ?? []).filter((g) => g.lines.length > 0);
  if (entity.lines !== undefined && entity.lines.length > 0) {
    sections.push(
      <div key="lines" className="ef-item__section">
        {lineList(entity.lines, "Effects")}
      </div>,
    );
  }
  groups.forEach((group, i) => {
    sections.push(
      <div key={`group-${i}`} className="ef-item__section">
        {group.label !== undefined ? <p className="ef-item__props-caption">{group.label}</p> : null}
        {lineList(group.lines, group.label ?? "Effects")}
      </div>,
    );
  });
  if (entity.note !== undefined) {
    sections.push(
      <p key="note" className="ef-item__section ef-entity__note">
        {entity.note}
      </p>,
    );
  }

  return (
    <article
      className={["ef-item", "ef-entity", `ef-entity--${entity.tone}`, className]
        .filter(Boolean)
        .join(" ")}
      aria-label={`${entity.kicker[0] ?? "Entry"}: ${entity.title}`}
    >
      <header className={entity.art ? "ef-item__header ef-item__header--art" : "ef-item__header"}>
        <div className="ef-item__heading">
          <p className="ef-item__kicker">
            {entity.kicker.map((k, i) => (
              <Fragment key={i}>
                {i > 0 ? <span aria-hidden="true"> · </span> : null}
                <span className={i === 0 ? "ef-item__rarity" : undefined}>{k}</span>
              </Fragment>
            ))}
            <span className="ef-visually-hidden">, </span>
          </p>
          <h3 className="ef-item__name">{entity.title}</h3>
          {entity.subtitle ? <p className="ef-item__base">{entity.subtitle}</p> : null}
        </div>
        {entity.art ? (
          <img
            // A new image gets a fresh element, so one that failed before is not kept hidden.
            key={entity.art}
            className="ef-item__art"
            src={entity.art}
            alt=""
            // An image the release does not have is left out, never shown broken.
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
          />
        ) : null}
      </header>
      {sections.length > 0 ? (
        <div className="ef-item__body">
          {sections.map((section, i) => (
            <Fragment key={section.key}>
              {i > 0 ? <div className="ef-item__separator" aria-hidden="true" /> : null}
              {section}
            </Fragment>
          ))}
        </div>
      ) : null}
      <footer className="ef-item__footer ef-entity__footer">
        {entity.art && entity.artCredit ? (
          <span className="ef-item__credit">{entity.artCredit}</span>
        ) : null}
        {entity.provenance.kind === "gamedata" ? null : (
          <ProvenanceBadge provenance={entity.provenance} />
        )}
      </footer>
    </article>
  );
}
