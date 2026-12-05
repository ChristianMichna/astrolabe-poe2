import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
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
  /** In the top bar: the quiet state is the version and the button, without "up to date". */
  compact?: boolean;
}) {
  const [problem, setProblem] = useState<string | undefined>(undefined);
  // Set by a click on the button: the time of the last check then. The answer "up to date" is a
  // newer `checkedAt` in the idle state; it is shown once, as a small notification.
  const [asked, setAsked] = useState<{ before: string | undefined } | undefined>(undefined);
  const upToDateNow =
    asked !== undefined && update.state === "idle" && update.checkedAt !== asked.before;
  useEffect(() => {
    if (!upToDateNow) return;
    const timer = setTimeout(() => setAsked(undefined), TOAST_MS);
    return () => clearTimeout(timer);
  }, [upToDateNow]);
  const check = () => {
    const bridge = getDesktopBridge();
    if (bridge === undefined) return;
    setProblem(undefined);
    setAsked({ before: update.state === "idle" ? update.checkedAt : undefined });
    const failed = (message: string) => {
      setProblem(message);
      setAsked(undefined);
    };
    bridge
      .checkForUpdates()
      .then((result) => {
        if (!result.ok) failed(result.message);
      })
      .catch((error: unknown) =>
        failed(error instanceof Error ? error.message : "The app did not answer."),
      );
  };
  return (
    <>
      <UpdateBadge
        update={update}
        version={`v${appVersion}`}
        compact={compact}
        {...{ problem, check }}
      />
      {upToDateNow ? <UpToDateToast version={`v${appVersion}`} /> : null}
    </>
  );
}

/** How long the "up to date" notification stays. */
const TOAST_MS = 4000;

/** Drawn on the page itself: the top bar blurs what is behind it, which would trap a fixed box. */
function UpToDateToast({ version }: { version: string }) {
  return createPortal(
    <div className="toast" role="status">
      Astrolabe is up to date ({version}).
    </div>,
    document.body,
  );
}

function UpdateBadge({
  update,
  version,
  compact,
  problem,
  check,
}: {
  update: UpdateState;
  version: string;
  compact: boolean;
  problem: string | undefined;
  check: () => void;
}) {
  switch (update.state) {
    case "disabled":
      return (
        <span title={update.reason}>
          <Badge tone="neutral">{version}</Badge>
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
            {compact || update.checkedAt === undefined ? "" : " · up to date"} ·{" "}
            <button type="button" className="update-link" onClick={check}>
              Check for Updates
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
