import { useState } from "react";
import { Badge } from "@astrolabe/ui";
import { getDesktopBridge, type UpdateState } from "../desktop/bridge";

/**
 * The app's own update, always visible in the desktop app: which version runs, whether it is the
 * newest, a button to look now, the download progress, and the restart that installs it.
 */
export function UpdateControl({
  update,
  appVersion,
  compact = false,
}: {
  update: UpdateState;
  appVersion: string;
  /** In the top bar: the quiet states are only the version, linked to the About page. */
  compact?: boolean;
}) {
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const check = () => {
    const bridge = getDesktopBridge();
    if (bridge === undefined) return;
    setProblem(undefined);
    bridge
      .checkForUpdates()
      .then((result) => setProblem(result.ok ? undefined : result.message))
      .catch((error: unknown) =>
        setProblem(error instanceof Error ? error.message : "The app did not answer."),
      );
  };
  const version = `v${appVersion}`;
  switch (update.state) {
    case "disabled":
      return (
        <span title={update.reason}>
          <Badge tone="neutral">
            {compact ? (
              <a className="update-link" href="#/about">
                {version}
              </a>
            ) : (
              version
            )}
          </Badge>
        </span>
      );
    case "checking":
      return <Badge tone="info">{version} · Checking for updates…</Badge>;
    case "downloading":
      return (
        <Badge tone="info">
          {version} · Downloading {update.version} ({update.percent}%)
        </Badge>
      );
    case "ready":
      return (
        <Badge tone="accent">
          <button
            type="button"
            className="update-link"
            onClick={() => void getDesktopBridge()?.installUpdate()}
          >
            Update to {update.version}: restart now
          </button>
        </Badge>
      );
    case "failed":
      return (
        <span title={problem ?? update.message}>
          <Badge tone="warning">
            {version} · Update check failed ·{" "}
            <button type="button" className="update-link" onClick={check}>
              Retry
            </button>
          </Badge>
        </span>
      );
    case "idle":
      if (compact) {
        return (
          <Badge tone="neutral">
            <a className="update-link" href="#/about" title="Versions, updates and credits">
              {version}
              {update.checkedAt === undefined ? null : (
                <>
                  {" "}
                  <span className="update-link__state">· up to date</span>
                </>
              )}
            </a>
          </Badge>
        );
      }
      return (
        <span
          title={
            problem ??
            (update.checkedAt === undefined
              ? undefined
              : `Last checked ${formatTime(update.checkedAt)}`)
          }
        >
          <Badge tone={problem === undefined ? "neutral" : "warning"}>
            {version}
            {update.checkedAt === undefined ? "" : " · up to date"} ·{" "}
            <button type="button" className="update-link" onClick={check}>
              Check for updates
            </button>
          </Badge>
        </span>
      );
  }
}

const TIME_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
export const formatTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : TIME_FORMAT.format(date);
};
