import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GUIDE_FILE_FORMAT, GuideFile, collectCalcIds } from "@astrolabe/contracts/guide";
import { importExampleGuides } from "../src/guides/example-guides.js";
import { reloadExampleGuides, type ExampleGuidesGithub } from "../src/guides/example-reload.js";
import { createMemoryLogger } from "../src/logger.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { RELEASE } from "./fixtures.js";

const validation = { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true };
const stored = { ...guide, validation, metadata: { ...guide.metadata, dataReleaseId: RELEASE } };
const resultOf = (calcId: string) => ({
  calcId,
  pobVersion: "v0.23.1",
  dataReleaseId: RELEASE,
  calcProfile: "default",
  inputHash: "a".repeat(64),
  computedAt: "2026-11-26T12:00:00Z",
  stats: { FixtureStatA: 1 },
  warnings: [],
  unsupportedMods: [],
});
const fileOf = (g: unknown) => ({
  format: GUIDE_FILE_FORMAT,
  version: 1,
  guide: g,
  results: Object.fromEntries(collectCalcIds(g).map((id) => [id, resultOf(id)])),
});
const now = () => new Date("2026-12-04T12:00:00Z");
const GUIDE_ID = guide.metadata.guideId;

function folderWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "astrolabe-reload-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function github(
  files: Record<string, string>,
  status = 200,
): ExampleGuidesGithub & { urls: string[] } {
  const urls: string[] = [];
  return {
    repo: "owner/repo",
    ref: "main",
    path: "examples/guides",
    userAgent: "Astrolabe/test",
    timeoutMs: 1000,
    maxFileBytes: 10_000_000,
    urls,
    fetch: (url) => {
      urls.push(url);
      if (status !== 200) return Promise.resolve(new Response("nope", { status }));
      if (url.includes("/contents/examples/guides?")) {
        return Promise.resolve(
          new Response(JSON.stringify(Object.keys(files).map((name) => ({ name, type: "file" })))),
        );
      }
      const name = decodeURIComponent(url.split("/").pop()?.split("?")[0] ?? "");
      const body = files[name];
      return Promise.resolve(
        body === undefined ? new Response("missing", { status: 404 }) : new Response(body),
      );
    },
  };
}

const deps = (store: RunStore, installedDir?: string, gh?: ExampleGuidesGithub) => ({
  store,
  logger: createMemoryLogger(),
  now,
  installedDir,
  github: gh,
});

describe("reloadExampleGuides", () => {
  it("puts back a guide whose stored copy differs and keeps notes unless asked", async () => {
    const store = new RunStore(":memory:");
    const dir = folderWith({ "a.json": JSON.stringify(fileOf(stored)) });
    await importExampleGuides(dir, store, createMemoryLogger(), now);
    const edited = fileOf({ ...stored, summary: { ...stored.summary, mainSkillId: "Other" } });
    store.importGuide(edited as never, now().toISOString());
    store.addGuideNote(GUIDE_ID, {
      noteId: "n1",
      section: "S9.summary",
      text: "x",
      createdAt: "t",
    });

    const kept = await reloadExampleGuides(
      { source: "installed", clearNotes: false },
      deps(store, dir),
    );
    expect(kept).toMatchObject({ replaced: 1, unchanged: 0, notesCleared: 0, failed: [] });
    expect(store.findGuide(GUIDE_ID)).toEqual(GuideFile.parse(fileOf(stored)).guide);
    expect(store.listGuideNotes(GUIDE_ID)).toHaveLength(1);

    const cleared = await reloadExampleGuides(
      { source: "installed", clearNotes: true },
      deps(store, dir),
    );
    expect(cleared).toMatchObject({ replaced: 0, unchanged: 1, notesCleared: 1 });
    expect(store.listGuideNotes(GUIDE_ID)).toEqual([]);
  });

  it("fetches from GitHub through the API only and lists a file that fails", async () => {
    const store = new RunStore(":memory:");
    const gh = github({ "a.json": JSON.stringify(fileOf(stored)), "bad.json": "not json" });
    const out = await reloadExampleGuides(
      { source: "github", clearNotes: false },
      deps(store, undefined, gh),
    );
    expect(out.replaced).toBe(1);
    expect(out.failed.map((f) => f.file)).toEqual(["bad.json"]);
    expect(store.findGuide(GUIDE_ID)).toEqual(GuideFile.parse(fileOf(stored)).guide);
    expect(
      gh.urls.every((u) => u.startsWith("https://api.github.com/repos/owner/repo/contents/")),
    ).toBe(true);
  });

  it("says so when GitHub cannot be reached or answers an error, and changes nothing", async () => {
    const store = new RunStore(":memory:");
    await expect(
      reloadExampleGuides(
        { source: "github", clearNotes: false },
        deps(store, undefined, github({}, 403)),
      ),
    ).rejects.toMatchObject({
      code: "invalid_request",
      message: expect.stringMatching(/HTTP 403/),
    });
    const down = { ...github({}), fetch: () => Promise.reject(new Error("offline")) };
    await expect(
      reloadExampleGuides({ source: "github", clearNotes: false }, deps(store, undefined, down)),
    ).rejects.toMatchObject({ message: expect.stringMatching(/could not be reached/) });
    expect(store.listGuideIds()).toEqual([]);
  });

  it("refuses GitHub when it is switched off and an installation without examples", async () => {
    const store = new RunStore(":memory:");
    await expect(
      reloadExampleGuides({ source: "github", clearNotes: false }, deps(store)),
    ).rejects.toMatchObject({ message: expect.stringMatching(/switched off/) });
    await expect(
      reloadExampleGuides({ source: "installed", clearNotes: false }, deps(store)),
    ).rejects.toMatchObject({ message: expect.stringMatching(/no example guides/) });
  });

  it("keeps the notes of a guide whose import was refused and refuses a too large file", async () => {
    const store = new RunStore(":memory:");
    const dir = folderWith({ "a.json": JSON.stringify(fileOf(stored)) });
    await importExampleGuides(dir, store, createMemoryLogger(), now);
    store.addGuideNote(GUIDE_ID, {
      noteId: "n1",
      section: "S9.summary",
      text: "x",
      createdAt: "t",
    });
    // A revised file whose result differs from the stored one under the same calcId is refused.
    const clash = fileOf({ ...stored, summary: { ...stored.summary, mainSkillId: "Other" } });
    const results = Object.fromEntries(
      Object.entries(clash.results).map(([id, r]) => [id, { ...r, stats: { FixtureStatA: 2 } }]),
    );
    const refused = { ...clash, results };
    const out = await reloadExampleGuides(
      { source: "github", clearNotes: true },
      deps(store, undefined, github({ "a.json": JSON.stringify(refused) })),
    );
    expect(out.failed.map((f) => f.file)).toEqual(["a.json"]);
    expect(out.notesCleared).toBe(0);
    expect(store.listGuideNotes(GUIDE_ID)).toHaveLength(1);

    const big = { ...github({ "a.json": "{}" }), maxFileBytes: 1 };
    const tooBig = await reloadExampleGuides(
      { source: "github", clearNotes: false },
      deps(store, undefined, big),
    );
    expect(tooBig.failed[0]?.message).toMatch(/larger than allowed/);
  });

  it("names a listing that is not JSON instead of failing without a reason", async () => {
    const bad = { ...github({}), fetch: () => Promise.resolve(new Response("<html>proxy</html>")) };
    await expect(
      reloadExampleGuides(
        { source: "github", clearNotes: false },
        deps(new RunStore(":memory:"), undefined, bad),
      ),
    ).rejects.toMatchObject({
      code: "invalid_request",
      message: expect.stringMatching(/not JSON/),
    });
  });
});
