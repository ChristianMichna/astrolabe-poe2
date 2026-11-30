import { useEffect, useState } from "react";
import { Badge } from "@astrolabe/ui";
import type { GuidePatchStatusView, GuideView } from "@astrolabe/contracts/guide";
import { loadPatchCheck } from "../api/patch-status";
import { splitReleaseId } from "../guide/release-id";
import { REMEASURE_VERDICT, VERDICT } from "./GuidePatchCheck";

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const formatDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : date.format(d);
};

type PatchState =
  | { kind: "loading" }
  | { kind: "loaded"; view: GuidePatchStatusView }
  | { kind: "failed"; message: string };

/**
 * The guide's status line under the title: which game data and Path of Building version its
 * numbers come from, when it was built, and what the last automatic patch check said about it.
 */
export function GuideStatus({ view }: { view: GuideView }) {
  const { metadata } = view.guide;
  const [patch, setPatch] = useState<PatchState>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    loadPatchCheck(controller.signal).then(
      (v) => {
        if (!controller.signal.aborted) setPatch({ kind: "loaded", view: v });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setPatch({
          kind: "failed",
          message: error instanceof Error ? error.message : "The patch check could not be loaded.",
        });
      },
    );
    return () => controller.abort();
  }, []);
  return (
    <dl className="guide-status" aria-label="Guide status">
      <div className="guide-status__item">
        <dt>Game patch</dt>
        <dd title={`Game data release ${metadata.dataReleaseId}`}>
          {splitReleaseId(metadata.dataReleaseId)?.gamePatch ?? metadata.dataReleaseId}
          {view.current ? null : view.carriedOver !== undefined ? (
            <Badge tone="info">Checked against {view.catalogReleaseId}</Badge>
          ) : (
            <Badge tone="warning">Older than the app's data</Badge>
          )}
        </dd>
      </div>
      <div className="guide-status__item">
        <dt>Numbers</dt>
        <dd>Path of Building {metadata.pobVersion}</dd>
      </div>
      <div className="guide-status__item">
        <dt>Built</dt>
        <dd>
          <time dateTime={metadata.generatedAt}>{formatDate(metadata.generatedAt)}</time>
        </dd>
      </div>
      <div className="guide-status__item">
        <dt>Patch check</dt>
        <dd aria-live="polite">
          <PatchCheck state={patch} guideId={metadata.guideId} releaseId={metadata.dataReleaseId} />
        </dd>
      </div>
    </dl>
  );
}

function PatchCheck({
  state,
  guideId,
  releaseId,
}: {
  state: PatchState;
  guideId: string;
  releaseId: string;
}) {
  if (state.kind === "loading") return <>Loading…</>;
  if (state.kind === "failed") {
    return (
      <span title={state.message}>
        <Badge tone="danger">Unavailable</Badge>
      </span>
    );
  }
  const { view } = state;
  if (!view.enabled) return <>Not checked: this installation keeps no game data releases</>;
  const entry = view.guides.find((g) => g.guideId === guideId);
  if (entry === undefined) {
    if (view.running) return <>Checking against {view.releaseId}…</>;
    return releaseId === view.releaseId ? (
      <>Built on the current game data</>
    ) : (
      <>Not checked yet against {view.releaseId}</>
    );
  }
  if (entry.outcome === undefined) {
    // Same game data, only Path of Building changed: the line shows the new measurement.
    const remeasure = entry.remeasure;
    if (remeasure === undefined) return <>Built on the current game data</>;
    if (remeasure.kind === "error") {
      return (
        <span title={remeasure.message}>
          <Badge tone="danger">Numbers could not be measured again</Badge>{" "}
          {formatDate(entry.checkedAt)}
        </span>
      );
    }
    const measured = REMEASURE_VERDICT[remeasure.status.verdict];
    return (
      <>
        <Badge tone={measured.tone}>{measured.label}</Badge> with Path of Building{" "}
        {remeasure.status.toPobVersion}, {formatDate(entry.checkedAt)}
      </>
    );
  }
  if (entry.outcome.kind === "error") {
    return (
      <span title={entry.outcome.message}>
        <Badge tone="danger">Could not be checked</Badge> {formatDate(entry.checkedAt)}
      </span>
    );
  }
  const verdict = VERDICT[entry.outcome.status.verdict];
  return (
    <>
      <Badge tone={verdict.tone}>{verdict.label}</Badge> against {view.releaseId},{" "}
      {formatDate(entry.checkedAt)}
    </>
  );
}
