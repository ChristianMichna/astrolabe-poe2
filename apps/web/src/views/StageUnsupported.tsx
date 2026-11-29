import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { UnsupportedModSource } from "@astrolabe/contracts/calc";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Panel } from "@astrolabe/ui";
import { nameOf } from "../guide/RichTextView";

/*
 * Gate G2 in the guide: the lines of a stage that Path of Building does not (or only partly)
 * calculate, each with the item slot or passive that carries it, read from the stored results of
 * every calc profile of the stage. A result stored before sources were recorded shows its lines
 * with "source not recorded", never as if the line came from nowhere. Nothing is shown when every
 * line of the stage is calculated.
 */

/** One unsupported line with its sources; `undefined` sources = the stored result has none. */
export interface UnsupportedLine {
  line: string;
  sources: readonly UnsupportedModSource[] | undefined;
}

/** The unsupported lines of a stage over all its stored results, each line once. */
export function stageUnsupported(stage: ProgressionStage, view: GuideView): UnsupportedLine[] {
  const byLine = new Map<string, UnsupportedLine>();
  for (const outcome of Object.values(stage.calcs)) {
    if (outcome.status !== "ok") continue;
    const result = view.results[outcome.calcId];
    if (result === undefined) continue;
    const sourced = new Map(result.unsupportedModSources?.map((m) => [m.line, m.sources]));
    for (const line of result.unsupportedMods) {
      const sources = result.unsupportedModSources === undefined ? undefined : sourced.get(line);
      const known = byLine.get(line);
      if (known === undefined || (known.sources === undefined && sources !== undefined)) {
        byLine.set(line, { line, sources });
      }
    }
  }
  return [...byLine.values()].sort((a, b) => a.line.localeCompare(b.line, "en-US"));
}

/** The catalog name of the item the stage equips in a PoB slot; undefined when it has none to show. */
function itemNameIn(stage: ProgressionStage, slot: string, view: GuideView): string | undefined {
  const equipped = stage.state.items.find((e) => e.slot === slot);
  if (equipped === undefined) return undefined;
  const { item } = equipped;
  return item.kind === "unique"
    ? nameOf(view, { kind: "uniqueItem", id: item.uniqueId })
    : nameOf(view, { kind: "baseItem", id: item.baseItemId });
}

function SourceLabel({
  source,
  stage,
  view,
}: {
  source: UnsupportedModSource;
  stage: ProgressionStage;
  view: GuideView;
}) {
  if (source.kind === "item") {
    const name = itemNameIn(stage, source.slot, view);
    // The slot stays named, so the player sees where it sits; without a catalog name only the slot.
    return name === undefined ? (
      <>item in {source.slot}</>
    ) : (
      <>
        item <strong>{name}</strong> ({source.slot})
      </>
    );
  }
  const name = nameOf(view, { kind: "passiveNode", id: source.nodeId });
  return name === undefined ? (
    <>
      passive{" "}
      <span className="guide-unresolved" title="Not in the catalog of this release">
        {source.nodeId}
      </span>
    </>
  ) : (
    <>
      passive <strong>{name}</strong>
    </>
  );
}

export function StageUnsupported({ stage, view }: { stage: ProgressionStage; view: GuideView }) {
  const lines = stageUnsupported(stage, view);
  if (lines.length === 0) return null;
  return (
    <Panel title="Not calculated" kicker="Path of Building">
      <p className="stage-unsupported__note">
        Path of Building does not (fully) calculate these lines yet, so the numbers of this stage
        leave them out. Astrolabe avoids such lines where it can; they count once Path of Building
        supports them.
      </p>
      <ul className="stage-unsupported">
        {lines.map((l) => (
          <li key={l.line}>
            <code>{l.line}</code>
            <span className="stage-unsupported__source">
              {l.sources === undefined
                ? "source not recorded"
                : l.sources.map((s, i) => (
                    <span key={s.kind === "item" ? `item:${s.slot}` : `passive:${s.nodeId}`}>
                      {i === 0 ? "from " : ", "}
                      <SourceLabel source={s} stage={stage} view={view} />
                    </span>
                  ))}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
