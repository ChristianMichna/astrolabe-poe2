import { z } from "zod";
import { compareReleaseIds, releaseIdOfTag } from "./release-id.js";

/** Injected so tests (and the app's own network layer) control the transport. */
export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

export interface RemoteRelease {
  readonly id: string;
  readonly tag: string;
  readonly prerelease: boolean;
  readonly publishedAt: string;
  readonly catalogUrl: string;
  readonly checksumUrl: string;
  readonly catalogSize: number;
}

export interface ListOptions {
  fetch: FetchLike;
  /** "owner/name" of the repository that publishes data releases. */
  repo: string;
  /** Identifiable client name, e.g. "Astrolabe/0.1.0 (+https://github.com/owner/name)". */
  userAgent: string;
  signal?: AbortSignal;
  /** At most this many pages of `RELEASES_PER_PAGE` releases are read (default `MAX_RELEASE_PAGES`). */
  maxPages?: number;
}

const Asset = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  browser_download_url: z.url(),
});
const ReleaseList = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable(),
    assets: z.array(Asset),
  }),
);

export const REPO_PATTERN = /^(?!\.+\/)[A-Za-z0-9_.-]+\/(?!\.+$)[A-Za-z0-9_.-]+$/;
export const RELEASES_PER_PAGE = 100;
/**
 * GitHub lists releases newest first; app and data releases share the list, so older data
 * releases (needed for the patch check of older guides) sit on later pages.
 */
export const MAX_RELEASE_PAGES = 10;

/** Downloads may only come from this repository's own release files. */
export function isOwnReleaseUrl(url: string, repo: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      u.hostname === "github.com" &&
      u.port === "" &&
      u.username === "" &&
      u.password === "" &&
      u.pathname.toLowerCase().startsWith(`/${repo.toLowerCase()}/releases/download/`)
    );
  } catch {
    return false;
  }
}

/** One page of GitHub's release list; any failure is an error naming the page. */
async function listPage(options: ListOptions, page: number): Promise<z.infer<typeof ReleaseList>> {
  const url = `https://api.github.com/repos/${options.repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`;
  let response: Response;
  try {
    response = await options.fetch(url, {
      headers: { "User-Agent": options.userAgent, Accept: "application/vnd.github+json" },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (cause) {
    throw new Error(`Could not reach GitHub to look for new data releases (page ${page})`, {
      cause,
    });
  }
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} when listing data releases (page ${page})`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    throw new Error(`GitHub's release list is not valid JSON (page ${page})`, { cause });
  }
  const parsed = ReleaseList.safeParse(body);
  if (!parsed.success) {
    throw new Error(
      `GitHub's release list has an unexpected shape (page ${page}): ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

/**
 * Lists the data releases of the repository, newest first, from up to `maxPages` pages of
 * GitHub's list (a release beyond them is not listed; a caller that needs an older one reports
 * it as not offered). Releases deleted while paging can move another one past a page border. Releases without a catalog and
 * checksum asset, drafts and foreign tags are skipped; a failing request is an error, never an
 * empty list.
 */
export async function listRemoteReleases(options: ListOptions): Promise<RemoteRelease[]> {
  if (!REPO_PATTERN.test(options.repo)) throw new Error(`Invalid repository name: ${options.repo}`);
  const releases: z.infer<typeof ReleaseList> = [];
  const maxPages = options.maxPages ?? MAX_RELEASE_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error(`maxPages must be a whole number of at least 1, not ${maxPages}`);
  }
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await listPage(options, page);
    releases.push(...batch);
    // a short page is the last one
    if (batch.length < RELEASES_PER_PAGE) break;
  }
  const found: RemoteRelease[] = [];
  // a release published while paging moves the others down: one can show up on two pages
  const seen = new Set<string>();
  for (const release of releases) {
    const id = releaseIdOfTag(release.tag_name);
    if (release.draft || id === undefined || release.published_at === null || seen.has(id)) {
      continue;
    }
    const base = `catalog-${id.replace("+", "-")}.tar.gz`;
    const catalog = release.assets.find((a) => a.name === base);
    const checksum = release.assets.find((a) => a.name === `${base}.sha256`);
    if (
      catalog === undefined ||
      checksum === undefined ||
      !isOwnReleaseUrl(catalog.browser_download_url, options.repo) ||
      !isOwnReleaseUrl(checksum.browser_download_url, options.repo)
    ) {
      continue;
    }
    seen.add(id);
    found.push({
      id,
      tag: release.tag_name,
      prerelease: release.prerelease,
      publishedAt: release.published_at,
      catalogUrl: catalog.browser_download_url,
      checksumUrl: checksum.browser_download_url,
      catalogSize: catalog.size,
    });
  }
  return found.sort((a, b) => compareReleaseIds(b.id, a.id));
}

/**
 * The newest remote release that is newer than everything installed, or undefined. Pre-releases
 * count only when `includePrereleases` is set.
 */
export function pickNewRelease(
  remote: readonly RemoteRelease[],
  installedIds: readonly string[],
  options: { includePrereleases: boolean },
): RemoteRelease | undefined {
  const eligible = remote.filter((r) => options.includePrereleases || !r.prerelease);
  const newest = eligible.reduce<RemoteRelease | undefined>(
    (best, r) => (best === undefined || compareReleaseIds(r.id, best.id) > 0 ? r : best),
    undefined,
  );
  if (newest === undefined) return undefined;
  const installedNewest = installedIds.reduce<string | undefined>(
    (best, id) => (best === undefined || compareReleaseIds(id, best) > 0 ? id : best),
    undefined,
  );
  return installedNewest !== undefined && compareReleaseIds(newest.id, installedNewest) <= 0
    ? undefined
    : newest;
}
