import { compareReleaseIds, pickNewRelease, type RemoteRelease } from "@astrolabe/release-sync";
import type { DataState } from "../shared/bridge.js";

export interface DataSyncOptions {
  /** Lists the data releases GitHub offers (throws when it cannot). */
  list: (signal: AbortSignal) => Promise<RemoteRelease[]>;
  /** Ids of everything already usable: downloaded releases, the bundled one and the one running. */
  knownIds: () => Promise<string[]>;
  /** Downloads, verifies and installs; throws on any problem. */
  install: (release: RemoteRelease, signal: AbortSignal) => Promise<{ id: string }>;
  /**
   * Older releases the app needs next to the running one: the releases stored guides were built
   * with, so their patch check can read them. Only the ones older than the running release
   * count (a newer one would become the running release at the next start).
   */
  neededIds?: () => Promise<string[]>;
  /**
   * The running release and the ids the server can read: the running one and the downloaded
   * ones. The release bundled with the installer is not among them once a newer one runs.
   */
  readable?: () => Promise<{ runningId: string; ids: string[] }>;
  /** Called after one or more needed releases were installed (e.g. to check the guides again). */
  onNeededInstalled?: (ids: string[]) => void;
  setState: (state: DataState) => void;
  includePrereleases: boolean;
  firstCheckDelayMs: number;
  intervalMs: number;
  /** Called with a plain explanation whenever a check or install fails. */
  onError?: (error: unknown) => void;
}

export interface DataSyncController {
  check(): Promise<{ result: "installed" | "up-to-date" | "busy" | "failed"; message?: string }>;
  stop(): void;
}

/**
 * Looks for a new data release now and then and installs it. The running server keeps its
 * catalog; the new release is used after a restart (state `ready`). Problems become a visible
 * `failed` state and are tried again at the next interval; nothing is silently skipped.
 */
export function startDataSync(options: DataSyncOptions): DataSyncController {
  const { setState } = options;
  let running = false;
  let installedId: string | undefined;
  // stop() ends a request that is still running
  const abort = new AbortController();

  /**
   * Installs what the patch check of older guides reads: every release from the oldest guide
   * release up to (not including) the running one, since the check walks that chain. Failures are
   * reported through `onError` one by one; they never change the state of the running data.
   */
  const installNeeded = async (remote: readonly RemoteRelease[]) => {
    if (options.neededIds === undefined || options.readable === undefined) return;
    const installed: string[] = [];
    try {
      const { runningId, ids } = await options.readable();
      const plan = planNeededReleases(remote, await options.neededIds(), runningId, ids);
      for (const id of plan.unavailable) {
        options.onError?.(
          new Error(
            `Data release ${id} of a stored guide is not in the list of releases on GitHub`,
          ),
        );
      }
      for (const release of plan.install) {
        // the app quits: the rest waits for the next start
        if (abort.signal.aborted) break;
        try {
          installed.push((await options.install(release, abort.signal)).id);
        } catch (cause) {
          options.onError?.(
            new Error(`Data release ${release.id} for a stored guide could not be installed`, {
              cause,
            }),
          );
        }
      }
    } catch (cause) {
      options.onError?.(
        new Error("The data releases of stored guides could not be looked up", { cause }),
      );
    } finally {
      if (installed.length > 0) options.onNeededInstalled?.(installed);
    }
  };

  const check: DataSyncController["check"] = async () => {
    if (running) return { result: "busy" };
    running = true;
    try {
      // a release that already waits for the restart stays on show while we look again
      if (installedId === undefined) setState({ state: "checking" });
      const remote = await options.list(abort.signal);
      const known = await options.knownIds();
      if (installedId !== undefined) known.push(installedId);
      const next = pickNewRelease(remote, known, {
        includePrereleases: options.includePrereleases,
      });
      if (next === undefined) {
        await installNeeded(remote);
        setState(
          installedId === undefined
            ? { state: "idle" }
            : { state: "ready", releaseId: installedId },
        );
        return { result: "up-to-date" };
      }
      setState({ state: "downloading", releaseId: next.id });
      const done = await options.install(next, abort.signal);
      installedId = done.id;
      setState({ state: "ready", releaseId: done.id });
      await installNeeded(remote);
      return { result: "installed" };
    } catch (error) {
      options.onError?.(error);
      const message = error instanceof Error ? error.message : "Looking for new game data failed";
      // never hide a release that is installed and waiting for the restart behind a failed check
      setState(
        installedId === undefined
          ? { state: "failed", message }
          : { state: "ready", releaseId: installedId },
      );
      return { result: "failed", message };
    } finally {
      running = false;
    }
  };

  const first = setTimeout(() => void check(), options.firstCheckDelayMs);
  const timer = setInterval(() => void check(), options.intervalMs);
  first.unref();
  timer.unref();
  return {
    check,
    stop() {
      abort.abort();
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}

/**
 * Which releases to install so the patch check of guides built with `neededIds` can run against
 * `runningId`: every offered release from the oldest needed one up to the running one that the
 * server cannot read yet (`readableIds`). Needed ids that are not older than the running
 * release are ignored; one that is neither readable nor offered is `unavailable` (no chain can
 * start there) and the oldest of the others starts the chain.
 */
export function planNeededReleases(
  remote: readonly RemoteRelease[],
  neededIds: readonly string[],
  runningId: string,
  readableIds: readonly string[],
): { install: RemoteRelease[]; unavailable: string[] } {
  const offered = new Set(remote.map((r) => r.id));
  const readable = new Set([...readableIds, runningId]);
  const older = [...new Set(neededIds)].filter((id) => compareReleaseIds(id, runningId) < 0);
  const unavailable = older.filter((id) => !offered.has(id) && !readable.has(id)).sort();
  // a chain can only start at a release the server can read or that can be downloaded
  const oldest = older.filter((id) => !unavailable.includes(id)).sort(compareReleaseIds)[0];
  if (oldest === undefined) return { install: [], unavailable };
  const install = remote
    .filter(
      (r) =>
        compareReleaseIds(r.id, oldest) >= 0 &&
        compareReleaseIds(r.id, runningId) < 0 &&
        !readable.has(r.id),
    )
    .sort((a, b) => compareReleaseIds(a.id, b.id));
  return { install, unavailable };
}
