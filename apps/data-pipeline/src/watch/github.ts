import { z } from "zod";
import { PobVersion, parseDataReleaseId } from "@astrolabe/contracts";

type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

const RELEASE_ID_TAG = /^data-poe2-(\d+(?:\.\d+){1,3})-r([1-9]\d*)$/;

async function getJson(
  fetch: FetchLike,
  url: string,
  token: string | undefined,
  timeoutSeconds: number,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "astrolabe-patch-watch",
  };
  if (token !== undefined && token !== "") headers["Authorization"] = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutSeconds * 1000) });
  } catch (cause) {
    throw new Error(`Could not reach GitHub for ${url}`, { cause });
  }
  if (!response.ok) throw new Error(`GitHub answered ${String(response.status)} for ${url}`);
  try {
    return await response.json();
  } catch (cause) {
    throw new Error(`GitHub's answer for ${url} is not valid JSON`, { cause });
  }
}

/** Ids of the data releases published in this repository (drafts and incomplete ones ignored). */
export async function listDataReleaseIds(
  fetch: FetchLike,
  repo: string,
  timeoutSeconds: number,
  token?: string,
): Promise<string[]> {
  const body = z
    .array(
      z.object({
        tag_name: z.string(),
        draft: z.boolean(),
        published_at: z.string().nullable(),
        assets: z.array(z.object({ name: z.string() })),
      }),
    )
    .parse(
      await getJson(
        fetch,
        `https://api.github.com/repos/${repo}/releases?per_page=100`,
        token,
        timeoutSeconds,
      ),
    );
  return [
    ...new Set(
      body.flatMap((r) => {
        const match = r.draft || r.published_at === null ? null : RELEASE_ID_TAG.exec(r.tag_name);
        if (match?.[1] === undefined || match[2] === undefined) return [];
        // same rule as the app (packages/release-sync): a release without catalog and checksum is none
        const file = `catalog-${r.tag_name.slice("data-".length)}.tar.gz`;
        const names = new Set(r.assets.map((a) => a.name));
        return names.has(file) && names.has(`${file}.sha256`)
          ? [`poe2-${match[1]}+r${match[2]}`]
          : [];
      }),
    ),
  ];
}

/** Game versions of the data releases published in this repository (drafts ignored). */
export async function listDataGameVersions(
  fetch: FetchLike,
  repo: string,
  timeoutSeconds: number,
  token?: string,
): Promise<string[]> {
  const ids = await listDataReleaseIds(fetch, repo, timeoutSeconds, token);
  return [...new Set(ids.map((id) => parseDataReleaseId(id).gameVersion))];
}

/** Latest published PoB release and the commit its tag points to. */
export async function latestPobRelease(
  fetch: FetchLike,
  pobRepo: string,
  timeoutSeconds: number,
  token?: string,
): Promise<{ tag: string; sha: string }> {
  const release = z
    .object({ tag_name: PobVersion })
    .parse(
      await getJson(
        fetch,
        `https://api.github.com/repos/${pobRepo}/releases/latest`,
        token,
        timeoutSeconds,
      ),
    );
  const commit = z
    .object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })
    .parse(
      await getJson(
        fetch,
        `https://api.github.com/repos/${pobRepo}/commits/${encodeURIComponent(release.tag_name)}`,
        token,
        timeoutSeconds,
      ),
    );
  return { tag: release.tag_name, sha: commit.sha };
}

/**
 * Whether `pinnedSha` is a commit after the release commit `releaseSha` (GitHub's compare answers
 * "ahead" or "identical"). A pin that was moved onto a development commit is ahead of the latest
 * release, so the watcher must not propose a bump back to it. A pin that is behind or has
 * diverged is not.
 */
export async function isPinAheadOfRelease(
  fetch: FetchLike,
  pobRepo: string,
  releaseSha: string,
  pinnedSha: string,
  timeoutSeconds: number,
  token?: string,
): Promise<boolean> {
  const body = z
    .object({ status: z.enum(["ahead", "behind", "identical", "diverged"]) })
    .parse(
      await getJson(
        fetch,
        `https://api.github.com/repos/${pobRepo}/compare/${releaseSha}...${pinnedSha}`,
        token,
        timeoutSeconds,
      ),
    );
  return body.status === "ahead";
}
