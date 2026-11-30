import { useMemo } from "react";
import { Callout, Panel, PassiveTree, buildTimeline, buildTreeView } from "@astrolabe/ui";
import type { GuideView, PassiveTreeData } from "@astrolabe/contracts/guide";
import type { TreeIconSheet } from "@astrolabe/ui";
import {
  loadPassiveTree,
  loadTreeBackdrop,
  loadTreeIconSheet,
  type LoadedTreeBackdrop,
} from "../api/guides";
import { useLoaded } from "../api/use-loaded";
import { useReleasedImage, useReleasedImages } from "./use-released-image";
import { nameOf } from "../guide/RichTextView";
import { treeStageInputs } from "../guide/tree-stages";
import { SectionComments } from "./SectionComments";
import { showsAppData } from "../guide/app-data";

/*
 * The passive tree of a guide: its allocation, stage by stage, on the tree of the data release
 * the server runs with. A guide of another release is not drawn, because a node id can mean
 * something else there.
 */

const SKIPPED_SHOWN = 10;

interface StageProps {
  readonly stageIndex?: number | undefined;
  readonly onStageChange?: ((index: number) => void) | undefined;
}

interface LoadedTreeData {
  readonly data: PassiveTreeData;
  /** Absent when the pictures could not be loaded; `iconsProblem` says why. */
  readonly iconSheet?: TreeIconSheet;
  /** Connections and background; absent when they could not be loaded (`backdropProblem` says why). */
  readonly backdrop?: LoadedTreeBackdrop;
  readonly iconsProblem?: string;
  readonly backdropProblem?: string;
}

const problemOf = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

/**
 * The tree comes first; its pictures are an extra whose failure is shown, not hidden. The node
 * pictures and the backdrop load side by side. When both fail (as outside the desktop app), one
 * notice says so: the icons' problem, whose "plain shapes" covers the plain lines too.
 */
async function loadTreeWithArt(signal: AbortSignal, ascendancyId: string): Promise<LoadedTreeData> {
  const data = await loadPassiveTree(signal);
  const [icons, backdrop] = await Promise.allSettled([
    loadTreeIconSheet(signal),
    loadTreeBackdrop(ascendancyId, signal),
  ]);
  if (signal.aborted) {
    const image = icons.status === "fulfilled" ? icons.value.image : undefined;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    if (backdrop.status === "fulfilled") for (const b of backdrop.value.bitmaps) b.close();
    throw new DOMException("Aborted", "AbortError");
  }
  return {
    data,
    ...(icons.status === "fulfilled"
      ? { iconSheet: icons.value }
      : { iconsProblem: problemOf(icons.reason, "The icons could not be loaded.") }),
    ...(backdrop.status === "fulfilled"
      ? { backdrop: backdrop.value }
      : { backdropProblem: problemOf(backdrop.reason, "The backdrop could not be loaded.") }),
  };
}

function TreeBody({
  view,
  data,
  iconSheet,
  backdrop,
  iconsProblem,
  backdropProblem,
  stageIndex,
  onStageChange,
}: { view: GuideView } & LoadedTreeData & StageProps) {
  // The window owns the pictures; they are released when the tree goes away or others arrive.
  useReleasedImage(iconSheet?.image);
  useReleasedImages(backdrop?.bitmaps);
  const { guide } = view;
  const ascendancyId = guide.summary.ascendancyId;
  const prepared = useMemo(() => {
    const stages = [...guide.progression.stages].sort((a, b) => a.order - b.order);
    return {
      main: buildTreeView(data.passiveNodes, data.passiveGroups, {
        include: (n) => n.ascendancyId === undefined,
      }),
      ascendancy: buildTreeView(data.passiveNodes, data.passiveGroups, {
        include: (n) => n.ascendancyId === ascendancyId,
      }),
      timeline: buildTimeline(treeStageInputs(stages)),
    };
  }, [data, guide, ascendancyId]);
  if (data.dataReleaseId !== view.catalogReleaseId) {
    return (
      <Callout tone="warning" title="The game data changed">
        The tree is from {data.dataReleaseId}, but this guide was read with {view.catalogReleaseId}.
        Reload the guide.
      </Callout>
    );
  }
  return (
    <>
      {data.skipped.length > 0 ? (
        <Callout tone="warning" title="Some tree entries could not be read">
          {data.skipped.slice(0, SKIPPED_SHOWN).join(", ")}
          {data.skipped.length > SKIPPED_SHOWN
            ? ` and ${data.skipped.length - SKIPPED_SHOWN} more`
            : ""}
        </Callout>
      ) : null}
      {iconsProblem !== undefined ? (
        <Callout tone="warning" title="Node pictures are not available">
          {iconsProblem} The tree is drawn with plain shapes.
        </Callout>
      ) : backdropProblem !== undefined ? (
        <Callout tone="warning" title="Tree connections and background are not available">
          {backdropProblem} The connections are drawn as plain lines.
        </Callout>
      ) : null}
      <PassiveTree
        view={prepared.main}
        {...(iconSheet === undefined ? {} : { iconSheet })}
        {...(backdrop === undefined
          ? {}
          : { backdrop: { main: backdrop.main, ascendancy: backdrop.ascendancy } })}
        ascendancy={{
          name: nameOf(view, { kind: "ascendancy", id: ascendancyId }) ?? ascendancyId,
          view: prepared.ascendancy,
        }}
        timeline={prepared.timeline}
        {...(stageIndex === undefined ? {} : { stageIndex, initialStage: stageIndex })}
        {...(onStageChange === undefined ? {} : { onStageChange })}
        provenance={{ kind: "gamedata", dataRelease: data.dataReleaseId }}
        allocationSource={`Allocation: guide ${guide.metadata.guideId}`}
      />
      {iconSheet === undefined ? null : (
        // Marks that the node pictures are loaded (read by the installer end-to-end run).
        <span hidden data-node-icons="ready" />
      )}
    </>
  );
}

export function TreeSection({ view, stageIndex, onStageChange }: { view: GuideView } & StageProps) {
  if (!showsAppData(view)) {
    return (
      <Panel title="Passive tree" kicker="By stage">
        <p role="status">
          The tree is drawn from the current game data. Revalidate this guide to see its passive
          tree.
        </p>
      </Panel>
    );
  }
  return <LoadedTree view={view} stageIndex={stageIndex} onStageChange={onStageChange} />;
}

function LoadedTree({ view, stageIndex, onStageChange }: { view: GuideView } & StageProps) {
  const ascendancyId = view.guide.summary.ascendancyId;
  const loaded = useLoaded(
    (signal) => loadTreeWithArt(signal, ascendancyId),
    `${view.catalogReleaseId}/${ascendancyId}`,
  );
  return (
    <Panel title="Passive tree" kicker="By stage">
      {loaded.status === "loading" ? <p role="status">Loading tree data…</p> : null}
      {loaded.status === "error" ? (
        <Callout tone="danger" title="Tree data could not be loaded">
          {loaded.message}
        </Callout>
      ) : null}
      {loaded.status === "ready" ? (
        <TreeBody
          view={view}
          {...loaded.value}
          stageIndex={stageIndex}
          onStageChange={onStageChange}
        />
      ) : null}
      <SectionComments sectionKey="S5.steer" label="Passive tree" />
    </Panel>
  );
}
