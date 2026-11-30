import { useEffect, useRef } from "react";
import { getDesktopBridge } from "../desktop/bridge";
import notifications from "../config/notifications.json";
import { noticeFor, type RunLive } from "./run-state";

/**
 * Asks the desktop app for a Windows notification when the run finishes, fails or needs an
 * answer. The app decides whether the window is in the background; in a browser nothing happens.
 */
export function useRunNotifications(run: RunLive): void {
  const previous = useRef(run);
  useEffect(() => {
    const before = previous.current;
    previous.current = run;
    const kind = noticeFor(before, run, Date.now(), notifications.freshSeconds * 1000);
    if (kind === undefined) return;
    getDesktopBridge()
      ?.notify(kind)
      .catch((error: unknown) => console.error("notification failed", error));
  }, [run]);
}
