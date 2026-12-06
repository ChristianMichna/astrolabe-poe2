import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { gemOverview, ROLE_LABEL, type GemOverviewCell } from "../guide/gem-overview";
import { RichTextView } from "../guide/RichTextView";
import { EntityName } from "./GuideText";

/**
 * Every skill of the build with its supports on every stage in one table, from the first act to
 * the endgame: a row per skill, a column per stage. What a stage adds is marked. The reason for a
 * skill's setup comes from the mechanics section's skill setups, where the guide gives one.
 */
export function GemOverview({
  stages,
  view,
}: {
  stages: readonly ProgressionStage[];
  view: GuideView;
}) {
  const rows = gemOverview(stages);
  if (rows.length === 0) return null;
  const setups = view.guide.mechanics.gemSetups;
  const reasonOf = (gemId: string) =>
    setups.find((s) => s.subject?.kind === "gem" && s.subject.id === gemId)?.reason;
  return (
    // The wide table scrolls on its own; keyboard users reach the scroll area by Tab.
    <div
      className="gem-overview"
      data-testid="gem-overview"
      role="region"
      aria-label="Skills and supports per stage"
      tabIndex={0}
    >
      <table className="gem-overview__table">
        <caption className="gem-overview__caption">
          Skills and supports on every stage. New gems are marked.
        </caption>
        <thead>
          <tr>
            <th scope="col">Skill</th>
            {stages.map((s) => (
              <th key={s.key} scope="col">
                <span className="gem-overview__stage">{s.label}</span>
                <span className="gem-overview__levels">
                  Level {s.levelRange[0]}–{s.levelRange[1]}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const reason = reasonOf(row.gemId);
            return (
              <tr key={row.key} className={`gem-overview__row gem-overview__row--${row.role}`}>
                <th scope="row" className="gem-overview__skill">
                  <span className="gem-overview__role">{ROLE_LABEL[row.role]}</span>
                  <span className="gem-overview__name">
                    <EntityName view={view} entity={{ kind: "gem", id: row.gemId }} />
                  </span>
                  {reason === undefined ? null : (
                    <span className="gem-overview__why">
                      <RichTextView text={reason} view={view} />
                    </span>
                  )}
                </th>
                {row.cells.map((cell, i) => (
                  <td key={stages[i]?.key ?? i} className="gem-overview__cell">
                    {cell === undefined ? (
                      <span className="gem-overview__empty">
                        <span aria-hidden="true">–</span>
                        <span className="ef-visually-hidden">Not on the bar</span>
                      </span>
                    ) : (
                      <Cell cell={cell} rowGemId={row.gemId} view={view} />
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Cell({
  cell,
  rowGemId,
  view,
}: {
  cell: GemOverviewCell;
  rowGemId: string;
  view: GuideView;
}) {
  return (
    <>
      {/* The row names the skill; a cell names its gem only where the stage plays another one. */}
      {cell.gemId === rowGemId && !cell.newGem ? null : (
        <span
          className={cell.newGem ? "gem-overview__gem gem-overview__gem--new" : "gem-overview__gem"}
        >
          <EntityName view={view} entity={{ kind: "gem", id: cell.gemId }} />
          {cell.newGem ? <span className="gem-overview__new"> new</span> : null}
        </span>
      )}
      {cell.supports.length === 0 ? (
        <span className="gem-overview__none">No supports</span>
      ) : (
        <ol className="gem-overview__supports" aria-label="Supports">
          {cell.supports.map((s, i) => (
            <li
              key={`${s.gemId}-${i}`}
              className={
                s.isNew
                  ? "gem-overview__support gem-overview__support--new"
                  : "gem-overview__support"
              }
            >
              <EntityName view={view} entity={{ kind: "gem", id: s.gemId }} />
              {s.isNew ? <span className="gem-overview__new"> new</span> : null}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
