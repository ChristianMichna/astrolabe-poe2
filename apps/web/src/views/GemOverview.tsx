import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { gemOverview, ROLE_LABEL, type GemOverviewCell } from "../guide/gem-overview";
import { GemIcon } from "../guide/GemIcon";
import { EntityName } from "./GuideText";

/**
 * Every skill of the build with its supports on every stage in one grid, from the first act to
 * the endgame: a row per skill, a column per stage, gems as their in-game pictures. Names, levels
 * and effects are on each gem's hover card; a click pins it. What a stage adds is marked. Why a
 * skill is set up that way stays in the mechanics section ("Skill setups"), not repeated here.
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
          Point at a gem for its card, click to pin it.{" "}
          <span className="gem-overview__legend">
            <span className="gem-overview__legend-mark" aria-hidden="true" /> New on that stage
          </span>
        </caption>
        <colgroup>
          <col className="gem-overview__col-skill" />
          {stages.map((s) => (
            <col key={s.key} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <span className="ef-visually-hidden">Skill</span>
            </th>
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
          {rows.map((row) => (
            <tr key={row.key} className={`gem-overview__row gem-overview__row--${row.role}`}>
              <th scope="row" className="gem-overview__skill">
                <div className="gem-overview__head">
                  <GemIcon view={view} gemId={row.gemId} size="skill" besideName />
                  <span className="gem-overview__title">
                    <span className="gem-overview__role">{ROLE_LABEL[row.role]}</span>
                    <span className="gem-overview__name">
                      <EntityName view={view} entity={{ kind: "gem", id: row.gemId }} />
                    </span>
                  </span>
                </div>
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
          ))}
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
  // The row shows the skill; a cell shows its gem only where the stage plays another one or the
  // skill joins the bar there.
  const showGem = cell.gemId !== rowGemId || cell.newGem;
  return (
    <div className="gem-overview__setup">
      {showGem ? (
        <GemIcon
          view={view}
          gemId={cell.gemId}
          size="skill"
          mark={cell.newGem ? "new" : undefined}
        />
      ) : null}
      {cell.supports.length === 0 ? (
        <span className="gem-overview__none" title="No supports">
          <span aria-hidden="true" className="gem-overview__socket" />
          <span className="ef-visually-hidden">No supports</span>
        </span>
      ) : (
        <ol className="gem-overview__supports" aria-label="Supports">
          {cell.supports.map((s, i) => (
            <li key={`${s.gemId}-${i}`}>
              <GemIcon view={view} gemId={s.gemId} mark={s.isNew ? "new" : undefined} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
