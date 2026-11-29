import { Badge } from "@astrolabe/ui";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { gemChanges, type GemChange } from "../guide/gem-changes";
import { EntityName } from "./GuideText";

type Skill = ProgressionStage["state"]["skills"][number];

const ROLE_LABEL: Record<Skill["role"], string> = {
  main: "Main skill",
  secondary: "Secondary skill",
  buff: "Buff",
  movement: "Movement",
  utility: "Utility",
  minion: "Minion",
};

/** Main skill first, then the order the build lists them in. */
const ROLE_ORDER: Record<Skill["role"], number> = {
  main: 0,
  minion: 1,
  secondary: 2,
  buff: 3,
  utility: 4,
  movement: 5,
};

/**
 * The gems of one stage as cards, one per skill: the skill gem with its level and quality and
 * its supports in socket order. What changed since the previous stage is marked on the card it
 * belongs to (new skill, swapped gem, level, added supports); skills that are gone are listed
 * after the cards.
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
  const gem = (id: string) => <EntityName view={view} entity={{ kind: "gem", id }} />;
  return (
    <div className="gem-cards">
      {previous !== undefined && changes.length > 0 ? (
        <p className="gem-cards__since">Changes since {previous.label} are marked on the cards.</p>
      ) : null}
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
        <p className="gem-cards__removed">
          No longer used:{" "}
          {removed.map((c, i) => (
            <span key={c.skillKey}>
              {i > 0 ? ", " : ""}
              {gem(c.gemId)}
            </span>
          ))}
          .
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
      </p>
      {swap?.fromGemId === undefined ? null : (
        <p className="gem-card__meta">
          Replaces <EntityName view={view} entity={{ kind: "gem", id: swap.fromGemId }} />
        </p>
      )}
      {skill.supports.length > 0 ? (
        <ol className="gem-card__supports" aria-label="Supports">
          {skill.supports.map((s, i) => (
            <li
              key={`${s.gemId}-${i}`}
              className={
                added.has(s.gemId)
                  ? "gem-card__support gem-card__support--new"
                  : "gem-card__support"
              }
            >
              <EntityName view={view} entity={{ kind: "gem", id: s.gemId }} />
              {added.has(s.gemId) ? <span className="gem-card__changed"> new</span> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="gem-card__meta">No supports.</p>
      )}
      {dropped.length > 0 ? (
        <p className="gem-card__dropped">
          Removed:{" "}
          {dropped.map((id, i) => (
            <span key={`${id}-${i}`}>
              {i > 0 ? ", " : ""}
              <EntityName view={view} entity={{ kind: "gem", id }} />
            </span>
          ))}
        </p>
      ) : null}
    </li>
  );
}
