import { useMemo } from "react";
import { Button, Callout, Panel, PassiveTree, buildTimeline, buildTreeView } from "@astrolabe/ui";
import type { GuideView } from "@astrolabe/contracts/guide";
import { loadTreeWithArt, type LoadedTreeData } from "./tree-art";
import { useLoaded } from "../api/use-loaded";
import { useReleasedImage, useReleasedImages } from "./use-released-image";
import { nameOf } from "../guide/RichTextView";
import { treeStageInputs } from "../guide/tree-stages";
import { commentSection } from "../comments/anchors";
import { showsAppData } from "../guide/app-data";
import { editorHref } from "../shell/route";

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
  const stage =
    stageIndex === undefined
      ? undefined
      : [...view.guide.progression.stages].sort((a, b) => a.order - b.order)[stageIndex];
  const edit =
    stage === undefined ? undefined : (
      <Button
        size="sm"
        onClick={() => {
          window.location.hash = editorHref(view.guide.metadata.guideId, stage.key);
        }}
      >
        Edit this tree
      </Button>
    );
  return (
    <div {...commentSection("S5.steer", "Passive tree")}>
      <Panel title="Passive tree" kicker="By stage" actions={edit}>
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
      </Panel>
    </div>
  );
}
