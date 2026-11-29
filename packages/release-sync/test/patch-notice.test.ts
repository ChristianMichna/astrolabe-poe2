import { describe, expect, it } from "vitest";
import { GamePatchNotice } from "@astrolabe/contracts";
import {
  compareGameVersions,
  fetchPatchNotice,
  patchVerdictOf,
  type FetchLike,
} from "../src/index.js";

const REPO = "owner/astrolabe";
const TAG = "game-patch-notice";
const ASSET = "game-patch-notice.json";
const DOWNLOAD = `https://github.com/${REPO}/releases/download/${TAG}/${ASSET}`;
const CDN = "https://release-assets.githubusercontent.com/x";
const notice = {
  schemaVersion: 1,
  checkedAt: "2026-11-28T23:17:00Z",
  gamePatch: "9.9.0",
  state: "awaiting-pob",
  latestDataRelease: "poe2-9.8.8+r2",
  latestPobRelease: "v9.1.0",
};

/** A response whose `url` says where fetch ended up after redirects. */
function at(url: string, body: string | null, status = 200): Response {
  const r = new Response(body, { status });
  Object.defineProperty(r, "url", { value: url });
  return r;
}

function github(options: { release?: Response; asset?: () => Response; assets?: unknown[] } = {}): {
  fetch: FetchLike;
  urls: string[];
} {
  const urls: string[] = [];
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    if (url.startsWith("https://api.github.com/")) {
      return (
        options.release ??
        at(
          url,
          JSON.stringify({
            assets: options.assets ?? [{ name: ASSET, browser_download_url: DOWNLOAD }],
          }),
        )
      );
    }
    return options.asset?.() ?? at(CDN, JSON.stringify(notice));
  };
  return { fetch, urls };
}

const opts = (fetch: FetchLike) => ({
  fetch,
  repo: REPO,
  releaseTag: TAG,
  assetName: ASSET,
  allowedRedirectHosts: ["github.com", "release-assets.githubusercontent.com"],
  maxBytes: 4096,
  userAgent: "Astrolabe/test",
});

describe("fetchPatchNotice", () => {
  it("reads and validates the notice from the fixed release", async () => {
    const { fetch, urls } = github();
    await expect(fetchPatchNotice(opts(fetch))).resolves.toEqual({ kind: "notice", notice });
    expect(urls).toEqual([`https://api.github.com/repos/${REPO}/releases/tags/${TAG}`, DOWNLOAD]);
  });

  it("is none only when the release does not exist", async () => {
    const { fetch } = github({ release: at("x", "{}", 404) });
    await expect(fetchPatchNotice(opts(fetch))).resolves.toEqual({ kind: "none" });
  });

  it("fails loudly for every other problem", async () => {
    const cases: Array<[ReturnType<typeof github>, RegExp]> = [
      [github({ release: at("x", "{}", 500) }), /answered 500/],
      [github({ release: at("x", "nope") }), /not valid JSON/],
      [github({ assets: [] }), /missing/],
      [
        github({ assets: [{ name: ASSET, browser_download_url: "https://evil.example/n.json" }] }),
        /not a release file/,
      ],
      [github({ asset: () => at("https://evil.example/x", "{}") }), /redirected to evil.example/],
      [github({ asset: () => at(CDN, "", 403) }), /answered 403/],
      [github({ asset: () => at(CDN, "x".repeat(5000)) }), /larger than 4096/],
      [github({ asset: () => at(CDN, "{") }), /not valid JSON/],
      [
        github({ asset: () => at(CDN, JSON.stringify({ ...notice, state: "covered" })) }),
        /invalid/,
      ],
    ];
    for (const [{ fetch }, message] of cases) {
      await expect(fetchPatchNotice(opts(fetch))).rejects.toThrow(message);
    }
    const unreachable: FetchLike = () => Promise.reject(new Error("offline"));
    await expect(fetchPatchNotice(opts(unreachable))).rejects.toThrow(/Could not reach GitHub/);
  });

  it("refuses a data release tag as the notice tag", async () => {
    const { fetch } = github();
    await expect(
      fetchPatchNotice({ ...opts(fetch), releaseTag: "data-poe2-9.8.8-r1" }),
    ).rejects.toThrow(/Not a tag/);
  });
});

describe("patchVerdictOf", () => {
  const parsed = GamePatchNotice.parse(notice);
  const base = {
    notice: parsed,
    runningReleaseId: "poe2-9.8.8+r2",
    pendingReleaseIds: [] as string[],
    now: new Date("2026-11-29T00:00:00Z"),
    maxAgeMs: 48 * 3_600_000,
  };

  it("compares game versions per number, not as text", () => {
    expect(compareGameVersions("9.10.0", "9.9.0")).toBeGreaterThan(0);
    expect(compareGameVersions("9.9", "9.9.0")).toBe(0);
  });

  it("is current when the data in use is for the announced patch or newer", () => {
    expect(patchVerdictOf({ ...base, runningReleaseId: "poe2-9.9.0+r1" }).kind).toBe("current");
    expect(patchVerdictOf({ ...base, runningReleaseId: "poe2-9.10.0+r1" }).kind).toBe("current");
  });

  it("is behind with the watcher's reason when no data release exists for the patch", () => {
    expect(patchVerdictOf(base)).toEqual({
      kind: "behind",
      gamePatch: "9.9.0",
      dataGameVersion: "9.8.8",
      reason: "awaiting-pob",
    });
    expect(
      patchVerdictOf({
        ...base,
        notice: GamePatchNotice.parse({ ...notice, state: "awaiting-data-release" }),
      }),
    ).toMatchObject({ reason: "awaiting-data-release" });
  });

  it("says available or restart once a data release for the patch exists", () => {
    const covered = GamePatchNotice.parse({
      ...notice,
      state: "covered",
      dataReleaseForPatch: "poe2-9.9.0+r1",
      latestDataRelease: "poe2-9.9.0+r1",
    });
    expect(patchVerdictOf({ ...base, notice: covered })).toMatchObject({ reason: "available" });
    expect(
      patchVerdictOf({ ...base, notice: covered, pendingReleaseIds: ["poe2-9.9.0+r1"] }),
    ).toMatchObject({ reason: "restart" });
  });

  it("is stale instead of current when the watcher has not checked for too long", () => {
    expect(patchVerdictOf({ ...base, now: new Date("2026-12-01T00:00:00Z") })).toEqual({
      kind: "stale",
      checkedAt: notice.checkedAt,
    });
  });
});
