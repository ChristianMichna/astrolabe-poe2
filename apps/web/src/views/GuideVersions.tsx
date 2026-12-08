import { useState } from "react";
import { Badge, Button, Callout, Panel } from "@astrolabe/ui";
import {
  loadGuideVersions,
  restoreGuideVersion,
  restoreOriginalGuide,
} from "../api/guide-versions";
import { useLoaded } from "../api/use-loaded";

const DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/**
 * Earlier versions of a guide Claude made here: what replaced each one and a button to put it
 * back. Putting a version back makes a new version, so the guide shown before stays in the list.
 * Hidden for a guide without earlier versions (a file guide or one no comment changed).
 */
export function GuideVersions({
  guideId,
  onRestored,
}: {
  guideId: string;
  /** Called after a version was put back: the guide and its comments are read again. */
  onRestored: () => void;
}) {
  const [reads, setReads] = useState(0);
  const versions = useLoaded(
    (signal) => loadGuideVersions(guideId, signal),
    `${guideId}-${String(reads)}`,
  );
  // A revision number, or "original" for the file copy of the guide.
  const [confirm, setConfirm] = useState<number | "original" | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  if (versions.status === "loading") return null;
  if (versions.status === "error") {
    return (
      <Callout tone="warning" title="The versions of this guide could not be loaded" live>
        {versions.message}
      </Callout>
    );
  }
  const { value } = versions;
  if (value.versions.length < 2 && value.original === undefined) return null;

  const restore = (revision: number | "original"): void => {
    setBusy(true);
    setProblem(undefined);
    (revision === "original"
      ? restoreOriginalGuide(guideId)
      : restoreGuideVersion(guideId, revision)
    ).then(
      () => {
        setBusy(false);
        setConfirm(undefined);
        setReads((n) => n + 1);
        onRestored();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : "The version was not put back.");
      },
    );
  };

  return (
    <details className="guide-versions">
      <summary>Versions ({String(value.versions.length)})</summary>
      <Panel title="Versions of this guide" variant="recessed">
        <p>
          Every comment Claude works off makes a new version. Putting an earlier one back makes a
          new version too, so nothing is lost.
        </p>
        {value.restoreBlocked === undefined ? null : (
          <Callout tone="warning" title="A comment is still open">
            {value.restoreBlocked}
          </Callout>
        )}
        {value.original === undefined ? null : (
          <div className="guide-versions__original">
            <strong>Original guide</strong>
            {value.original.generatedAt === undefined
              ? null
              : ` · built ${DATE.format(new Date(value.original.generatedAt))}`}
            <p>The guide as it shipped with this app, whatever the versions below are.</p>
            {!value.original.differs ? (
              <span>The guide shown now is the original.</span>
            ) : confirm === "original" ? (
              <span>
                {value.restoreBlocked === undefined
                  ? "The guide shown now stays in the list as its own version."
                  : "The open comment is dropped; the guide shown now stays in the list as its own version."}{" "}
                <Button size="sm" variant="primary" busy={busy} onClick={() => restore("original")}>
                  Put the original back
                </Button>{" "}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirm(undefined)}
                >
                  Cancel
                </Button>
              </span>
            ) : (
              <Button size="sm" onClick={() => setConfirm("original")}>
                Restore the original guide
              </Button>
            )}
          </div>
        )}
        <ul className="guide-versions__list">
          {value.versions.map((v) => (
            <li key={v.revision}>
              <strong>Version {String(v.revision)}</strong>{" "}
              {v.current ? <Badge tone="success">Shown now</Badge> : null}
              {v.createdAt === undefined ? null : ` · ${DATE.format(new Date(v.createdAt))}`}
              {v.replacedBy === undefined ? null : <p>Replaced by: {v.replacedBy}</p>}
              {v.current ? null : v.restorable ? (
                confirm === v.revision ? (
                  <span>
                    {value.restoreBlocked === undefined
                      ? "The guide shown now stays in the list as its own version."
                      : "The open comment is dropped and the guide goes back to this version; nothing else is lost."}{" "}
                    <Button
                      size="sm"
                      variant="primary"
                      busy={busy}
                      onClick={() => restore(v.revision)}
                    >
                      Put version {String(v.revision)} back
                    </Button>{" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setConfirm(undefined)}
                    >
                      Cancel
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" onClick={() => setConfirm(v.revision)}>
                    Restore this version
                  </Button>
                )
              ) : (
                <span>Its results were not kept, so it cannot be put back.</span>
              )}
            </li>
          ))}
        </ul>
        {problem === undefined ? null : (
          <Callout tone="danger" title="The version was not put back" live>
            {problem}
          </Callout>
        )}
      </Panel>
    </details>
  );
}
