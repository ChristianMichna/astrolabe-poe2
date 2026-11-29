import { patchVerdictOf, type PatchNoticeResult, type PatchVerdict } from "@astrolabe/release-sync";
import type { PatchState } from "../shared/bridge.js";

export interface PatchCheckOptions {
  /** Reads the notice of the patch watcher (throws when it cannot). */
  fetchNotice: (signal: AbortSignal) => Promise<PatchNoticeResult>;
  /** Data release the running server uses; undefined while it is not running. */
  runningReleaseId: () => string | undefined;
  /** Data releases downloaded and waiting for the restart. */
  pendingReleaseIds: () => readonly string[];
  setState: (state: PatchState) => void;
  now: () => Date;
  maxAgeMs: number;
  firstCheckDelayMs: number;
  intervalMs: number;
  onError?: (error: unknown) => void;
}

export interface PatchCheckController {
  /** Fetches the notice and updates the state. */
  check(): Promise<PatchState>;
  /** Compares the last notice again (after the server started or a data release was installed). */
  refresh(): void;
  stop(): void;
}

const toState = (verdict: PatchVerdict): PatchState =>
  verdict.kind === "behind"
    ? {
        state: "behind",
        gamePatch: verdict.gamePatch,
        dataGameVersion: verdict.dataGameVersion,
        reason: verdict.reason,
      }
    : verdict.kind === "current"
      ? { state: "current", gamePatch: verdict.gamePatch }
      : { state: "stale", checkedAt: verdict.checkedAt };

/**
 * Looks now and then whether a newer game patch is out than the game data in use, so that the
 * app can say its numbers are for the older patch. A failed check is a visible `failed` state and
 * is tried again at the next interval; it never turns into "current".
 */
export function startPatchCheck(options: PatchCheckOptions): PatchCheckController {
  let last: PatchNoticeResult | undefined;
  let running: Promise<PatchState> | undefined;
  const abort = new AbortController();

  const evaluate = (): PatchState => {
    const runningId = options.runningReleaseId();
    if (last === undefined || runningId === undefined) return { state: "unknown" };
    if (last.kind === "none") return { state: "unpublished" };
    try {
      return toState(
        patchVerdictOf({
          notice: last.notice,
          runningReleaseId: runningId,
          pendingReleaseIds: options.pendingReleaseIds(),
          now: options.now(),
          maxAgeMs: options.maxAgeMs,
        }),
      );
    } catch (error) {
      options.onError?.(error);
      return {
        state: "failed",
        message: "The game patch could not be compared with the game data",
      };
    }
  };

  const publish = (state: PatchState): PatchState => {
    options.setState(state);
    return state;
  };

  const check = (): Promise<PatchState> => {
    running ??= (async () => {
      try {
        last = await options.fetchNotice(abort.signal);
        return publish(evaluate());
      } catch (error) {
        options.onError?.(error);
        last = undefined;
        return publish({
          state: "failed",
          message: error instanceof Error ? error.message : "Looking for a new game patch failed",
        });
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const first = setTimeout(() => void check(), options.firstCheckDelayMs);
  const timer = setInterval(() => void check(), options.intervalMs);
  first.unref();
  timer.unref();
  return {
    check,
    refresh() {
      if (last !== undefined && running === undefined) publish(evaluate());
    },
    stop() {
      abort.abort();
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
