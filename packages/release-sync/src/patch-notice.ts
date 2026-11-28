import { z } from "zod";
import { GamePatchNotice, parseDataReleaseId } from "@astrolabe/contracts";
import { REPO_PATTERN, isOwnReleaseUrl, type FetchLike } from "./list.js";

export interface PatchNoticeOptions {
  fetch: FetchLike;
  /** "owner/name" of the repository whose patch watcher publishes the notice. */
  repo: string;
  /** Tag of the pre-release that carries the notice and the file name of the notice on it. */
  releaseTag: string;
  assetName: string;
  /** Hosts the download may be redirected to (https only), e.g. GitHub's release CDN. */
  allowedRedirectHosts: readonly string[];
  /** Larger notices are refused. */
  maxBytes: number;
  userAgent: string;
  signal?: AbortSignal;
}

/** `none`: the watcher never published a notice (no such release); not an error, not a notice. */
export type PatchNoticeResult =
  { readonly kind: "notice"; readonly notice: GamePatchNotice } | { readonly kind: "none" };

const TAG_PATTERN = /^[a-z][a-z0-9-]*$/;
const NoticeRelease = z.object({
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.url() })),
});

async function readLimited(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("The game patch notice has no content");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error(`The game patch notice is larger than ${String(limit)} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads the game patch notice the hourly patch watcher (CI) keeps on a fixed pre-release of the
 * repository. Every problem is an error with a plain message; only a missing release is `none`.
 */
export async function fetchPatchNotice(options: PatchNoticeOptions): Promise<PatchNoticeResult> {
  if (!REPO_PATTERN.test(options.repo)) throw new Error(`Invalid repository name: ${options.repo}`);
  if (!TAG_PATTERN.test(options.releaseTag) || options.releaseTag.startsWith("data-")) {
    throw new Error(`Not a tag for the game patch notice: ${options.releaseTag}`);
  }
  const init = (accept?: string) => ({
    headers: {
      "User-Agent": options.userAgent,
      ...(accept === undefined ? {} : { Accept: accept }),
    },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const releaseUrl = `https://api.github.com/repos/${options.repo}/releases/tags/${options.releaseTag}`;
  let response: Response;
  try {
    response = await options.fetch(releaseUrl, init("application/vnd.github+json"));
  } catch (cause) {
    throw new Error("Could not reach GitHub to look for a new game patch", { cause });
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return { kind: "none" };
  }
  if (!response.ok) {
    throw new Error(`GitHub answered ${String(response.status)} when looking for a new game patch`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    throw new Error("GitHub's answer about the game patch is not valid JSON", { cause });
  }
  const release = NoticeRelease.safeParse(body);
  if (!release.success) {
    throw new Error("GitHub's answer about the game patch has an unexpected shape", {
      cause: release.error,
    });
  }
  const asset = release.data.assets.find((a) => a.name === options.assetName);
  if (asset === undefined) {
    throw new Error("The game patch notice is missing on its release; it is tried again later");
  }
  if (!isOwnReleaseUrl(asset.browser_download_url, options.repo)) {
    throw new Error(`The game patch notice is not a release file of ${options.repo}`);
  }
  let file: Response;
  try {
    file = await options.fetch(asset.browser_download_url, init());
  } catch (cause) {
    throw new Error("Download of the game patch notice failed", { cause });
  }
  const finalUrl = new URL(file.url === "" ? asset.browser_download_url : file.url);
  if (finalUrl.protocol !== "https:" || !options.allowedRedirectHosts.includes(finalUrl.hostname)) {
    await file.body?.cancel();
    throw new Error(
      `The game patch notice was redirected to ${finalUrl.hostname}, which is not allowed`,
    );
  }
  if (!file.ok) {
    await file.body?.cancel();
    throw new Error(`Download of the game patch notice answered ${String(file.status)}`);
  }
  const text = await readLimited(file, options.maxBytes);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw new Error("The game patch notice is not valid JSON", { cause });
  }
  const notice = GamePatchNotice.safeParse(json);
  if (!notice.success) {
    throw new Error(`The game patch notice is invalid: ${z.prettifyError(notice.error)}`);
  }
  return { kind: "notice", notice: notice.data };
}

/** Orders dotted game versions numerically, part by part. Negative: a is older. */
export function compareGameVersions(a: string, b: string): number {
  const xs = a.split(".").map(Number);
  const ys = b.split(".").map(Number);
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    const diff = (xs[i] ?? 0) - (ys[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** What the app tells the player about the game patch (apps/desktop maps it to its status). */
export type PatchVerdict =
  /** The game data in use is for the announced patch or newer. */
  | { readonly kind: "current"; readonly gamePatch: string }
  /** A newer patch is out than the game data in use. */
  | {
      readonly kind: "behind";
      readonly gamePatch: string;
      /** Game version of the data release in use: the patch the numbers are for. */
      readonly dataGameVersion: string;
      /**
       * `restart`: a data release for the patch is downloaded and waits for the restart;
       * `available`: one is published (the data check fetches it);
       * `awaiting-pob` / `awaiting-data-release`: none is published yet (contract wording).
       */
      readonly reason: "restart" | "available" | "awaiting-pob" | "awaiting-data-release";
    }
  /** The notice is older than allowed: the watcher may have stopped, so it says nothing. */
  | { readonly kind: "stale"; readonly checkedAt: string };

export interface PatchVerdictInput {
  notice: GamePatchNotice;
  /** Data release the running app uses. */
  runningReleaseId: string;
  /** Ids of data releases downloaded and waiting for the restart. */
  pendingReleaseIds: readonly string[];
  now: Date;
  maxAgeMs: number;
}

/** Pure decision: compares the notice with the game data in use. */
export function patchVerdictOf(input: PatchVerdictInput): PatchVerdict {
  const { notice } = input;
  const checked = Date.parse(notice.checkedAt);
  if (input.now.getTime() - checked > input.maxAgeMs) {
    return { kind: "stale", checkedAt: notice.checkedAt };
  }
  const dataGameVersion = parseDataReleaseId(input.runningReleaseId).gameVersion;
  if (compareGameVersions(dataGameVersion, notice.gamePatch) >= 0) {
    return { kind: "current", gamePatch: notice.gamePatch };
  }
  const pending = input.pendingReleaseIds.some(
    (id) => compareGameVersions(parseDataReleaseId(id).gameVersion, notice.gamePatch) >= 0,
  );
  const reason = pending ? "restart" : notice.state === "covered" ? "available" : notice.state;
  return { kind: "behind", gamePatch: notice.gamePatch, dataGameVersion, reason };
}
