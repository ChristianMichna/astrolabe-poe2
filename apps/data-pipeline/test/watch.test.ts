import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  bumpPin,
  bumpPlanOf,
  decide,
  exitCodeFor,
  patchNoticeOf,
  pinNote,
  readPinnedCommit,
  renderReport,
  watchConfigSchema,
} from "../src/watch/watch.ts";
import {
  isPinAheadOfRelease,
  latestPobRelease,
  listDataGameVersions,
  listDataReleaseIds,
} from "../src/watch/github.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const PATTERN = 'POB_REF="\\$\\{POB_REF:-([0-9a-f]{40})\\}"';

describe("the real configuration", () => {
  it("finds exactly one pinned commit in the real pin file", () => {
    const root = new URL("../../..", import.meta.url);
    const config = watchConfigSchema.parse(
      JSON.parse(readFileSync(new URL("config/data-pipeline/watch.json", root), "utf8")),
    );
    const pin = readFileSync(new URL(config.pinFile, root), "utf8");
    expect(readPinnedCommit(pin, config.pinPattern)).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("exit code", () => {
  it("is 3 when there is something to do and 0 otherwise", () => {
    const quiet = decide({
      gamePatch: "1",
      dataGameVersions: ["1"],
      pob: { pinnedSha: SHA_A, latestTag: "v1.0.0", latestSha: SHA_A },
    });
    expect(exitCodeFor(quiet)).toBe(0);
    expect(
      exitCodeFor({
        ...quiet,
        findings: decide({
          gamePatch: "2",
          dataGameVersions: ["1"],
          pob: { pinnedSha: SHA_A, latestTag: "v1.0.0", latestSha: SHA_A },
        }).findings,
      }),
    ).toBe(3);
  });
});

describe("readPinnedCommit", () => {
  it("reads the pinned commit and refuses ambiguous or missing pins", () => {
    expect(readPinnedCommit(`POB_REF="\${POB_REF:-${SHA_A}}"   # v1`, PATTERN)).toBe(SHA_A);
    expect(() => readPinnedCommit("nothing", PATTERN)).toThrow(/0 matches/);
    const twice = `POB_REF="\${POB_REF:-${SHA_A}}"\nPOB_REF="\${POB_REF:-${SHA_B}}"`;
    expect(() => readPinnedCommit(twice, PATTERN)).toThrow(/2 matches/);
  });
});

describe("decide", () => {
  const base = { gamePatch: "1.0.0.1", dataGameVersions: ["0.5.5.10"] };
  it("is quiet when the patch has a data release and the pin is current", () => {
    const report = decide({
      gamePatch: "0.5.5.10",
      dataGameVersions: ["0.5.5.10"],
      pob: { pinnedSha: SHA_A, latestTag: "v1", latestSha: SHA_A },
    });
    expect(report.findings).toEqual([]);
    expect(report.needsPobCheck).toBe(false);
    expect(renderReport(report)).toContain("Up to date");
  });
  it("calls a new game patch without a new PoB catalog-only", () => {
    const report = decide({
      ...base,
      pob: { pinnedSha: SHA_A, latestTag: "v1", latestSha: SHA_A },
    });
    expect(report.findings.map((f) => f.kind)).toEqual(["new-game-patch"]);
    expect(report.needsPobCheck).toBe(true);
    expect(renderReport(report)).toContain("Catalog-only");
    // a pin raised earlier must not make the report contradict itself: it asks, it does not claim
    expect(report.findings[0]?.steps.join(" ")).toContain("do they cover game patch 1.0.0.1");
  });
  it("asks for the PoB bump first when both are new", () => {
    const report = decide({
      ...base,
      pob: { pinnedSha: SHA_A, latestTag: "v2", latestSha: SHA_B },
    });
    expect(report.findings.map((f) => f.kind)).toEqual(["new-pob-release", "new-game-patch"]);
    expect(report.needsPobCheck).toBe(false);
    expect(report.findings[0]?.steps.join(" ")).toContain(SHA_B);
    expect(report.findings[0]?.steps.join(" ")).toContain("game-version 1.0.0.1");
  });
  it("reports a PoB release within the same patch", () => {
    const report = decide({
      gamePatch: "0.5.5.10",
      dataGameVersions: ["0.5.5.10"],
      pob: { pinnedSha: SHA_A, latestTag: "v2", latestSha: SHA_B },
    });
    expect(report.findings.map((f) => f.kind)).toEqual(["new-pob-release"]);
    expect(report.findings[0]?.steps.join(" ")).toContain("next revision");
  });
});

describe("GitHub readers", () => {
  const rel = (tag: string, extra: object = {}) => ({
    tag_name: tag,
    draft: false,
    published_at: "2026-01-01T00:00:00Z",
    assets: [
      { name: `catalog-${tag.slice(5)}.tar.gz` },
      { name: `catalog-${tag.slice(5)}.tar.gz.sha256` },
    ],
    ...extra,
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  it("lists game versions of data releases only", async () => {
    const versions = await listDataGameVersions(
      async () =>
        json([
          rel("data-poe2-0.5.5.10-r12"),
          rel("data-poe2-0.5.5.10-r11"),
          rel("data-poe2-1.0.0-r1", { draft: true }),
          rel("data-poe2-1.1.0-r1", { assets: [] }),
          rel("data-poe2-1.2.0-r1", { published_at: null }),
          rel("v0.1.0"),
        ]),
      "o/r",
      5,
    );
    expect(versions).toEqual(["0.5.5.10"]);
  });
  it("resolves the latest PoB release to a commit and fails loudly otherwise", async () => {
    const urls: string[] = [];
    const found = await latestPobRelease(
      async (url) => {
        urls.push(url);
        return url.endsWith("/releases/latest")
          ? json({ tag_name: "v0.24.0" })
          : json({ sha: SHA_B });
      },
      "p/b",
      5,
    );
    expect(found).toEqual({ tag: "v0.24.0", sha: SHA_B });
    expect(urls[1]).toContain("/commits/v0.24.0");
    await expect(latestPobRelease(async () => json({}, 403), "p/b", 5)).rejects.toThrow(/403/);
    await expect(
      latestPobRelease(async () => json({ tag_name: "@everyone" }), "p/b", 5),
    ).rejects.toThrow();
    await expect(
      latestPobRelease(
        async () => {
          throw new Error("offline");
        },
        "p/b",
        5,
      ),
    ).rejects.toThrow(/Could not reach/);
  });
});

describe("bumpPin", () => {
  const file = [
    "set -euo pipefail",
    `POB_REF="\${POB_REF:-${SHA_A}}"   # PoB-PoE2 release v0.23.1 (tag, 2026-07-28) = what players run`,
    'LUAJIT_REF="x"',
  ].join("\n");

  it("replaces the commit and the line comment, nothing else", () => {
    const bumped = bumpPin(file, PATTERN, SHA_B, pinNote("v0.24.0"));
    expect(bumped.split("\n")).toEqual([
      "set -euo pipefail",
      `POB_REF="\${POB_REF:-${SHA_B}}"   # PoB-PoE2 release v0.24.0 = what players run`,
      'LUAJIT_REF="x"',
    ]);
    expect(readPinnedCommit(bumped, PATTERN)).toBe(SHA_B);
  });

  it("adds a comment when the pin line had none", () => {
    const bare = `POB_REF="\${POB_REF:-${SHA_A}}"`;
    expect(bumpPin(bare, PATTERN, SHA_B, "note")).toBe(`POB_REF="\${POB_REF:-${SHA_B}}"   # note`);
  });

  it("refuses a malformed commit, a multi-line note and ambiguous pins", () => {
    expect(() => bumpPin(file, PATTERN, "abc", "n")).toThrow(/40-character/);
    expect(() => bumpPin(file, PATTERN, SHA_B, "a\nb")).toThrow(/one line/);
    expect(() => bumpPin(`${file}\n${file}`, PATTERN, SHA_B, "n")).toThrow(/expected exactly one/);
  });

  it("works on the real pin file", () => {
    const root = new URL("../../..", import.meta.url);
    const config = watchConfigSchema.parse(
      JSON.parse(readFileSync(new URL("config/data-pipeline/watch.json", root), "utf8")),
    );
    const pin = readFileSync(new URL(config.pinFile, root), "utf8");
    const bumped = bumpPin(pin, config.pinPattern, SHA_B, pinNote("v9.9.9"));
    expect(readPinnedCommit(bumped, config.pinPattern)).toBe(SHA_B);
    expect(bumped.split("\n").length).toBe(pin.split("\n").length);
  });
});

describe("bumpPlanOf", () => {
  it("plans a branch per release only when the pin is behind", () => {
    const base = { gamePatch: "1", dataGameVersions: ["1"] };
    expect(
      bumpPlanOf({ ...base, pob: { pinnedSha: SHA_A, latestTag: "v0.24.0", latestSha: SHA_A } }),
    ).toBeUndefined();
    expect(
      bumpPlanOf({ ...base, pob: { pinnedSha: SHA_A, latestTag: "v0.24.0", latestSha: SHA_B } }),
    ).toEqual({ tag: "v0.24.0", sha: SHA_B, branch: "pob-bump/v0.24.0" });
  });
  it("plans no bump while the pin is a dev commit after the latest release", () => {
    const base = { gamePatch: "1", dataGameVersions: ["1"] };
    const pob = { pinnedSha: SHA_A, latestTag: "v0.25.0", latestSha: SHA_B };
    expect(bumpPlanOf({ ...base, pob: { ...pob, pinnedAhead: true } })).toBeUndefined();
    expect(decide({ ...base, pob: { ...pob, pinnedAhead: true } }).findings).toEqual([]);
    expect(bumpPlanOf({ ...base, pob: { ...pob, pinnedAhead: false } })).toBeDefined();
  });
});

describe("isPinAheadOfRelease", () => {
  const answer = (status: string) => async () => new Response(JSON.stringify({ status }));
  it("is true only when the pin is ahead of the release commit", async () => {
    for (const [status, expected] of [
      ["ahead", true],
      ["behind", false],
      ["diverged", false],
      ["identical", false],
    ] as const) {
      expect(await isPinAheadOfRelease(answer(status), "p/b", SHA_A, SHA_B, 5)).toBe(expected);
    }
  });
  it("asks GitHub to compare release and pin, and fails loudly otherwise", async () => {
    const urls: string[] = [];
    await isPinAheadOfRelease(
      async (url) => {
        urls.push(url);
        return new Response(JSON.stringify({ status: "ahead" }));
      },
      "p/b",
      SHA_A,
      SHA_B,
      5,
    );
    expect(urls).toEqual([`https://api.github.com/repos/p/b/compare/${SHA_A}...${SHA_B}`]);
    await expect(
      isPinAheadOfRelease(async () => new Response("{}", { status: 404 }), "p/b", SHA_A, SHA_B, 5),
    ).rejects.toThrow(/404/);
    await expect(isPinAheadOfRelease(answer("weird"), "p/b", SHA_A, SHA_B, 5)).rejects.toThrow();
  });
});

describe("game patch notice", () => {
  const pob = { pinnedSha: SHA_A, latestTag: "v9.1.0", latestSha: SHA_A };
  const checkedAt = "2026-11-28T23:17:00.000Z";
  it("is covered by the newest data release of the announced patch", () => {
    const notice = patchNoticeOf({
      gamePatch: "9.8.10",
      dataReleaseIds: ["poe2-9.8.9+r4", "poe2-9.8.10+r1", "poe2-9.8.10+r2"],
      pob,
      checkedAt,
    });
    expect(notice).toEqual({
      schemaVersion: 1,
      checkedAt,
      gamePatch: "9.8.10",
      state: "covered",
      dataReleaseForPatch: "poe2-9.8.10+r2",
      latestDataRelease: "poe2-9.8.10+r2",
      latestPobRelease: "v9.1.0",
    });
  });
  it("waits for PoB when no newer PoB release than the pin is out", () => {
    const notice = patchNoticeOf({
      gamePatch: "9.9.0",
      dataReleaseIds: ["poe2-9.8.10+r2", "poe2-9.8.9+r4"],
      pob,
      checkedAt,
    });
    expect(notice.state).toBe("awaiting-pob");
    expect(notice.dataReleaseForPatch).toBeUndefined();
    expect(notice.latestDataRelease).toBe("poe2-9.8.10+r2");
  });
  it("waits for the data release when a newer PoB release is out", () => {
    const notice = patchNoticeOf({
      gamePatch: "9.9.0",
      dataReleaseIds: [],
      pob: { ...pob, latestSha: SHA_B },
      checkedAt,
    });
    expect(notice.state).toBe("awaiting-data-release");
    expect(notice.latestDataRelease).toBeUndefined();
  });
  it("fails instead of publishing a notice that breaks the contract", () => {
    expect(() =>
      patchNoticeOf({ gamePatch: "nine", dataReleaseIds: [], pob, checkedAt }),
    ).toThrow();
  });
  it("lists data release ids like the app does", async () => {
    const rel = (tag: string, extra: Record<string, unknown> = {}) => ({
      tag_name: tag,
      draft: false,
      published_at: "2026-11-25T00:00:00Z",
      assets: [
        { name: `catalog-${tag.slice(5)}.tar.gz` },
        { name: `catalog-${tag.slice(5)}.tar.gz.sha256` },
      ],
      ...extra,
    });
    const ids = await listDataReleaseIds(
      async () =>
        new Response(
          JSON.stringify([
            rel("data-poe2-9.8.10-r2"),
            rel("data-poe2-9.9.0-r1", { draft: true }),
            rel("game-patch-notice", { assets: [{ name: "game-patch-notice.json" }] }),
          ]),
        ),
      "o/r",
      5,
    );
    expect(ids).toEqual(["poe2-9.8.10+r2"]);
  });
});
