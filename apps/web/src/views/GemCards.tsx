import { Badge } from "@astrolabe/ui";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { gemChanges, type GemChange } from "../guide/gem-changes";
import { ROLE_LABEL, ROLE_ORDER } from "../guide/gem-overview";
import { GemIcon } from "../guide/GemIcon";
import { EntityName } from "./GuideText";

type Skill = ProgressionStage["state"]["skills"][number];

/**
 * The gems of one stage as cards, one per skill: the skill gem's picture with its name, level and
 * quality, and its supports in socket order as pictures. Each gem's card opens on hover; a click
 * pins it. What changed since the previous stage is marked on the card it belongs to (new skill,
 * swapped gem, level, added and removed supports); skills that are gone follow the cards.
 */
export function GemCards({
  stage,
  previous,
  view,
}: {
  stage: ProgressionStage;
  previous: ProgressionStage | undefined;
  view: GuideView;
}) {
  const changes = gemChanges(previous, stage);
  const bySkill = new Map<string, GemChange[]>();
  for (const c of changes) bySkill.set(c.skillKey, [...(bySkill.get(c.skillKey) ?? []), c]);
  const skills = [...stage.state.skills].sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
  const removed = changes.filter((c) => c.kind === "removed");
  // The legend names only the marks the cards show.
  const anyNew = changes.some((c) => c.kind === "new" || c.kind === "swap" || c.added.length > 0);
  const anyDropped = changes.some((c) => c.dropped.length > 0);
  return (
    <div className="gem-cards">
      <ul className="gem-cards__list">
        {skills.map((skill) => (
          <GemCard
            key={skill.key}
            skill={skill}
            changes={bySkill.get(skill.key) ?? []}
            view={view}
          />
        ))}
      </ul>
      {removed.length > 0 ? (
        <div className="gem-cards__removed">
          <span className="gem-cards__removed-label">No longer used</span>
          <ul className="gem-cards__icons" aria-label="No longer used">
            {removed.map((c) => (
              <li key={c.skillKey}>
                <GemIcon view={view} gemId={c.gemId} size="skill" mark="removed" />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {previous !== undefined && (anyNew || anyDropped) ? (
        <p className="gem-cards__since">
          {anyNew ? (
            <>
              <span className="gem-overview__legend-mark" aria-hidden="true" /> New since{" "}
              {previous.label}
            </>
          ) : null}
          {anyDropped ? (
            <>
              <span className="gem-cards__legend-removed" aria-hidden="true" /> Struck through:
              removed
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function GemCard({
  skill,
  changes,
  view,
}: {
  skill: Skill;
  changes: readonly GemChange[];
  view: GuideView;
}) {
  const isNew = changes.some((c) => c.kind === "new");
  const swap = changes.find((c) => c.kind === "swap");
  const level = changes.find((c) => c.kind === "level");
  const added = new Set(changes.flatMap((c) => (c.kind === "new" ? [] : c.added)));
  const dropped = changes.flatMap((c) => (c.kind === "new" ? [] : c.dropped));
  const marker = isNew
    ? "New"
    : swap !== undefined
      ? "Swapped"
      : changes.length > 0
        ? "Changed"
        : null;
  return (
    <li
      className={`gem-card gem-card--${skill.role}${marker === null ? "" : " gem-card--changed"}`}
    >
      <GemIcon
        view={view}
        gemId={skill.gem.gemId}
        size="skill"
        mark={isNew || swap !== undefined ? "new" : undefined}
        besideName
      />
      <div className="gem-card__body">
        <div className="gem-card__head">
          <span className="gem-card__role">{ROLE_LABEL[skill.role]}</span>
          {marker === null ? null : <Badge tone="accent">{marker}</Badge>}
        </div>
        <p className="gem-card__name">
          <EntityName view={view} entity={{ kind: "gem", id: skill.gem.gemId }} />
        </p>
        <p className="gem-card__meta">
          {level?.from !== undefined && level.to !== undefined ? (
            <span className="gem-card__changed">
              Level {level.from} → {level.to}
            </span>
          ) : (
            <>Level {skill.gem.level}</>
          )}
          {skill.gem.quality > 0 ? <> · Quality {skill.gem.quality}%</> : null}
          {skill.weaponSet === undefined ? null : <> · Weapon set {skill.weaponSet}</>}
          {skill.supports.length === 0 ? <> · No supports</> : null}
          {swap?.fromGemId === undefined ? null : (
            <>
              {" "}
              · Replaces <EntityName view={view} entity={{ kind: "gem", id: swap.fromGemId }} />
            </>
          )}
        </p>
      </div>
      {skill.supports.length === 0 && dropped.length === 0 ? null : (
        <div className="gem-card__sockets">
          {skill.supports.length > 0 ? (
            <ol className="gem-card__supports" aria-label="Supports">
              {skill.supports.map((s, i) => (
                <li key={`${s.gemId}-${i}`}>
                  <GemIcon
                    view={view}
                    gemId={s.gemId}
                    mark={added.has(s.gemId) ? "new" : undefined}
                  />
                </li>
              ))}
            </ol>
          ) : null}
          {dropped.length > 0 ? (
            <ul className="gem-card__dropped" aria-label="Removed supports">
              {dropped.map((id, i) => (
                <li key={`${id}-${i}`}>
                  <GemIcon view={view} gemId={id} mark="removed" />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </li>
  );
}
