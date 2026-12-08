import { describe, expect, it } from "vitest";
import { createRevisePipeline, REVISE_PIPELINE_ID, type StageConfig } from "@astrolabe/agents";
import {
  GUIDE_FILE_FORMAT,
  GuideFile,
  PublishedGuide,
  collectCalcIds,
} from "@astrolabe/contracts/guide";
import type { ForgeStep } from "@astrolabe/contracts/forge";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import {
  adoptedRunOf,
  followNewFileCopies,
  importGuideFiles,
} from "../src/guides/example-guides.js";
import { reloadExampleGuides } from "../src/guides/example-reload.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

const TOKEN = "e".repeat(64);
const headers = { host: "127.0.0.1:1", authorization: `Bearer ${TOKEN}` };
const GUIDE_ID = guide.metadata.guideId;

const STAGES: StageConfig = {
  version: "test",
  promptVersion: "test",
  supportGemKinds: ["fixture_support"],
  maxGemLevel: 1,
  attributes: [{ id: "fixture_attr", have: "FixAttr", need: "ReqFixAttr" }],
  s1: { maxListItems: 5 },
  s2: { candidateCount: 2, maxKeyEntities: 5 },
  s3: {
    level: 10,
    passivePoints: 3,
    supportCount: 1,
    calcProfiles: ["default"],
    objective: { weights: { FakeMetric: 1 }, floors: {} },
  },
};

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
const fileOf = (g: typeof stored) =>
  GuideFile.parse({
    format: GUIDE_FILE_FORMAT,
    version: 1,
    guide: g,
    results: Object.fromEntries(collectCalcIds(g).map((id) => [id, resultOf(id)])),
  });
const file = fileOf(stored);
const logger = createMemoryLogger();

function setup() {
  const store = new RunStore(":memory:");
  importGuideFiles([{ name: "a.json", raw: file }], store, logger, () => new Date());
  const catalog = fixtureCatalog();
  const calc = new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store);
  const engine = new ForgeEngine({
    store,
    catalog,
    calc,
    config: CONFIG,
    pipelines: [createRevisePipeline(STAGES)],
    calcProfiles: ["default"],
  });
  const app = createApp({
    engine,
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger,
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    findGuide: (id) => store.findGuide(id),
    findRunByGuide: (id) => store.findRunByGuideId(id),
    listSnapshots: (runId) => store.listSnapshots(runId),
    findFileGuide: (id) => store.findFileGuide(id),
    listGuideIds: () => store.listGuideIds(),
    guideOrigin: (id) => store.guideOrigin(id),
    guideNotes: {
      list: (id) => store.listGuideNotes(id),
      add: (id, note) => store.addGuideNote(id, note),
      remove: (id, noteId) => store.deleteGuideNote(id, noteId),
    },
  });
  return { app, store, engine };
}

function task(step: ForgeStep) {
  if (step.kind !== "task") throw new Error(`expected task, got ${JSON.stringify(step)}`);
  return step.task;
}

const url = `/api/guides/${GUIDE_ID}/comments`;
const newSummary = {
  ...stored.summary,
  scalingAxes: [{ type: "text", text: "Scales with the new fixture wording" }],
};
const summaryAnswer = Object.fromEntries(
  Object.entries(newSummary).filter(
    ([key]) => !["classId", "ascendancyId", "mainSkillId", "budgetRange"].includes(key),
  ),
);

describe("a guide from a file that Claude can change", () => {
  it("lists the parts Claude can write again and gives the guide a run of its own", async () => {
    const { app, store } = setup();
    expect(store.guideOrigin(GUIDE_ID)).toBe("imported");
    const res = await app.inject({ method: "GET", url, headers });
    expect(res.statusCode).toBe(200);
    const view = res.json<{ runId?: string; sections: { key: string; effect: string }[] }>();
    expect(view.runId).toBeDefined();
    expect(view.sections.map((s) => s.key)).toEqual(
      expect.arrayContaining(["S9.summary", "S9.mechanics", "S9.faq"]),
    );
    expect(view.sections.every((s) => s.effect === "rewrite")).toBe(true);
    // The file copy is the original and still counts as an imported guide.
    expect(store.guideOrigin(GUIDE_ID)).toBe("imported");
    expect(store.findFileGuide(GUIDE_ID)).toEqual(file.guide);
    // Asking again does not make a second run.
    const again = await app.inject({ method: "GET", url, headers });
    expect(again.json<{ runId?: string }>().runId).toBe(view.runId);
  });

  it("works a comment off with the checks of the pipeline and keeps the original as version 0", async () => {
    const { app, store, engine } = setup();
    const post = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.summary", text: "Say more about scaling." },
    });
    expect(post.statusCode).toBe(201);
    const view = post.json<{
      runId: string;
      comments: { status: string; section: string }[];
    }>();
    expect(view.comments[0]).toMatchObject({ status: "queued", section: "S9.summary" });
    // The guide stays as it was until Claude is done.
    expect(store.findGuide(GUIDE_ID)).toMatchObject({
      summary: { scalingAxes: stored.summary.scalingAxes },
    });

    const { sessionCode } = await engine.issueSessionCode(view.runId);
    const t = task((await engine.attach(sessionCode)).next);
    expect(t.type).toBe("S9.summary");
    expect(JSON.stringify(t.context)).toContain("Fixture scaling");
    expect(t.instructions).toMatch(/player read it and commented/);
    expect(JSON.stringify(t.feedback)).toContain("Say more about scaling.");

    const out = await engine.submit({
      runId: view.runId,
      taskId: t.taskId,
      attempt: 1,
      payload: summaryAnswer,
    });
    expect(out.result).toBe("accepted");
    expect(out.result === "accepted" && out.next.kind).toBe("done");

    const now = store.findGuide(GUIDE_ID) as typeof stored;
    expect(now.summary.scalingAxes).toEqual(newSummary.scalingAxes);
    // class, skill and budget range are never taken from the writer
    expect(now.summary.classId).toBe(stored.summary.classId);
    expect(now.metadata.revision).toBe(1);
    expect((now.metadata as { handEdits?: string[] }).handEdits?.[0]).toMatch(
      /Claude rewrote on your comment: Summary/,
    );
    // plans and measurements are untouched
    expect(now.progression).toEqual(file.guide.progression);

    const versions = await app.inject({
      method: "GET",
      url: `/api/guides/${GUIDE_ID}/versions`,
      headers,
    });
    expect(
      versions
        .json<{ versions: { revision: number; current: boolean; restorable: boolean }[] }>()
        .versions.map((v) => [v.revision, v.current, v.restorable]),
    ).toEqual([
      [1, true, false],
      [0, false, true],
    ]);
    const done = await app.inject({ method: "GET", url, headers });
    expect(done.json<{ comments: { status: string }[] }>().comments[0]?.status).toBe("applied");

    // Put the original back from the versions list.
    const restore = await app.inject({
      method: "POST",
      url: `/api/guides/${GUIDE_ID}/versions/restore`,
      headers,
      payload: { revision: 0 },
    });
    expect(restore.statusCode).toBe(200);
    expect((store.findGuide(GUIDE_ID) as typeof stored).summary.scalingAxes).toEqual(
      stored.summary.scalingAxes,
    );
    // The file copy never changed.
    expect(store.findFileGuide(GUIDE_ID)).toEqual(file.guide);
  });

  it("puts the original guide back whatever the versions are, even with a comment open", async () => {
    const { app, store } = setup();
    const view = (
      await app.inject({
        method: "POST",
        url,
        headers,
        payload: { section: "S9.summary", text: "Rewrite." },
      })
    ).json<{ runId: string }>();
    const versionsUrl = `/api/guides/${GUIDE_ID}/versions`;
    type Versions = { original?: { differs: boolean; generatedAt?: string } };
    // A comment is open: the guide is not the file's yet.
    const open = (await app.inject({ method: "GET", url: versionsUrl, headers })).json<Versions>();
    expect(open.original?.differs).toBe(true);
    expect(open.original?.generatedAt).toBe(stored.metadata.generatedAt);

    const back = await app.inject({
      method: "POST",
      url: `${versionsUrl}/original`,
      headers,
    });
    expect(back.statusCode).toBe(200);
    expect(back.json<Versions>().original?.differs).toBe(false);
    expect(store.findRunByGuideId(GUIDE_ID)?.phase).toBe("done");
    expect((store.findGuide(GUIDE_ID) as typeof stored).summary.scalingAxes).toEqual(
      stored.summary.scalingAxes,
    );
    expect(view.runId).toBe(store.findRunByGuideId(GUIDE_ID)?.runId);

    // Nothing to put back, but no failure either: the guide is the original.
    const again = await app.inject({ method: "POST", url: `${versionsUrl}/original`, headers });
    expect(again.statusCode).toBe(200);
  });

  it("sends a bad answer back with the findings instead of changing the guide", async () => {
    const { app, store, engine } = setup();
    const view = (
      await app.inject({
        method: "POST",
        url,
        headers,
        payload: { section: "S9.summary", text: "Rewrite." },
      })
    ).json<{ runId: string }>();
    const { sessionCode } = await engine.issueSessionCode(view.runId);
    const t = task((await engine.attach(sessionCode)).next);
    const out = await engine.submit({
      runId: view.runId,
      taskId: t.taskId,
      attempt: 1,
      payload: { ...summaryAnswer, scalingAxes: [{ type: "text", text: "Deals 4000 damage" }] },
    });
    expect(out.result).toBe("rejected");
    expect((store.findGuide(GUIDE_ID) as typeof stored).summary.scalingAxes).toEqual(
      stored.summary.scalingAxes,
    );
  });

  it("removes a comment of the run while it waits, and again after Claude was handed it", async () => {
    const { app, engine } = setup();
    const post = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.summary", text: "Say more about scaling." },
    });
    const view = post.json<{ runId: string; comments: { commentId: string }[] }>();
    expect(view.comments).toHaveLength(1);
    const first = view.comments[0]?.commentId ?? "";
    const gone = await app.inject({ method: "DELETE", url: `${url}/${first}`, headers });
    expect(gone.statusCode).toBe(200);
    expect(gone.json<{ comments: unknown[] }>().comments).toEqual([]);

    // A comment already handed to Claude's open task is taken from the task too.
    const again = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.summary", text: "Shorter, please." },
    });
    const second = again.json<{ comments: { commentId: string }[] }>().comments[0]?.commentId ?? "";
    const opened = task(await engine.next(view.runId));
    expect(JSON.stringify(opened)).toMatch(/Shorter, please/);
    const removed = await app.inject({ method: "DELETE", url: `${url}/${second}`, headers });
    expect(removed.statusCode).toBe(200);
    expect(removed.json<{ comments: unknown[] }>().comments).toEqual([]);
    const reopened = task(await engine.next(view.runId));
    expect(JSON.stringify(reopened)).not.toMatch(/Shorter, please/);

    const missing = await app.inject({ method: "DELETE", url: `${url}/${second}`, headers });
    expect(missing.statusCode).toBe(400);
  });

  it("refuses a comment on a part the guide has no prose for", async () => {
    const { app } = setup();
    const bad = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.stage-nowhere", text: "x" },
    });
    expect(bad.statusCode).toBe(409);
  });

  it("puts the file's guide back on reload and keeps the changed guide as a version", async () => {
    const { app, store, engine } = setup();
    const view = (
      await app.inject({
        method: "POST",
        url,
        headers,
        payload: { section: "S9.summary", text: "Rewrite." },
      })
    ).json<{ runId: string }>();
    const { sessionCode } = await engine.issueSessionCode(view.runId);
    const t = task((await engine.attach(sessionCode)).next);
    await engine.submit({
      runId: view.runId,
      taskId: t.taskId,
      attempt: 1,
      payload: summaryAnswer,
    });
    expect((store.findGuide(GUIDE_ID) as typeof stored).metadata.revision).toBe(1);

    // The start-up import leaves a changed guide alone: its file copy is unchanged.
    const startup = importGuideFiles(
      [{ name: "a.json", raw: file }],
      store,
      logger,
      () => new Date(),
    );
    expect(startup).toMatchObject({ imported: 0, alreadyStored: 1 });
    expect((store.findGuide(GUIDE_ID) as typeof stored).metadata.revision).toBe(1);

    const dir = await import("node:fs/promises").then(async (fs) => {
      const d = await fs.mkdtemp(`${(await import("node:os")).tmpdir()}/astrolabe-reload-`);
      await fs.writeFile(`${d}/a.json`, JSON.stringify(file));
      return d;
    });
    const reloaded = await reloadExampleGuides(
      { source: "installed", clearNotes: false },
      {
        store,
        logger,
        now: () => new Date(),
        installedDir: dir,
        github: undefined,
        resetEdited: async (g) => {
          const run = store.findRunByGuideId(g.metadata.guideId);
          if (run === undefined || run.pipelineId !== REVISE_PIPELINE_ID) return false;
          return engine.resetToFileGuide(run.runId, g, "Example guide put back from the file");
        },
      },
    );
    expect(reloaded).toMatchObject({ replaced: 1, unchanged: 0 });
    const back = store.findGuide(GUIDE_ID) as typeof stored;
    expect(back.summary.scalingAxes).toEqual(stored.summary.scalingAxes);
    const versions = await app.inject({
      method: "GET",
      url: `/api/guides/${GUIDE_ID}/versions`,
      headers,
    });
    // the original, the changed guide and the one shown now
    expect(versions.json<{ versions: unknown[] }>().versions).toHaveLength(3);

    // A second reload finds nothing to put back.
    const again = await reloadExampleGuides(
      { source: "installed", clearNotes: false },
      {
        store,
        logger,
        now: () => new Date(),
        installedDir: dir,
        github: undefined,
        resetEdited: async (g) => {
          const run = store.findRunByGuideId(g.metadata.guideId);
          return run === undefined ? false : engine.resetToFileGuide(run.runId, g, "again");
        },
      },
    );
    expect(again).toMatchObject({ replaced: 0, unchanged: 1 });
  });
});

describe("a new app version with a newer copy of an example guide", () => {
  const newer = fileOf({ ...stored, summary: newSummary } as typeof stored);
  const parsed = PublishedGuide.parse(stored);
  const follow = (
    store: RunStore,
    engine: ForgeEngine,
    startup: ReturnType<typeof importGuideFiles>,
  ) =>
    followNewFileCopies(
      startup.guides,
      startup.replaced,
      adoptedRunOf(store),
      (runId, g) => engine.resetToFileGuide(runId, g, "Example guide updated with the app"),
      logger,
    );
  const axes = (store: RunStore) =>
    (store.findGuide(GUIDE_ID) as typeof stored).summary.scalingAxes;

  it("moves a guide the player only commented on to the new copy, and keeps the old as a version", async () => {
    const { store, engine } = setup();
    // Opening the comments gives the example a run of its own; Claude has not changed it.
    engine.adoptGuide(parsed);
    const startup = importGuideFiles(
      [{ name: "a.json", raw: newer }],
      store,
      logger,
      () => new Date(),
    );
    expect(startup.replaced.map((r) => r.guide.metadata.guideId)).toEqual([GUIDE_ID]);
    // Without following, the run still shows the old example.
    expect(axes(store)).toEqual(stored.summary.scalingAxes);
    expect(await follow(store, engine, startup)).toEqual([GUIDE_ID]);
    expect(axes(store)).toEqual(newSummary.scalingAxes);
    expect(store.findRunByGuideId(GUIDE_ID)?.revisions).toHaveLength(1);
    // The next start finds nothing more to do.
    const again = importGuideFiles(
      [{ name: "a.json", raw: newer }],
      store,
      logger,
      () => new Date(),
    );
    expect(await follow(store, engine, again)).toEqual([]);
  });

  it("also moves a run an earlier start left behind, when the file copy is already the new one", async () => {
    const { store, engine } = setup();
    engine.adoptGuide(parsed);
    importGuideFiles([{ name: "a.json", raw: newer }], store, logger, () => new Date());
    // This start finds the file copy already new: nothing was replaced.
    const startup = importGuideFiles(
      [{ name: "a.json", raw: newer }],
      store,
      logger,
      () => new Date(),
    );
    expect(startup.replaced).toEqual([]);
    expect(await follow(store, engine, startup)).toEqual([GUIDE_ID]);
    expect(axes(store)).toEqual(newSummary.scalingAxes);
  });

  it("leaves a guide that was changed for the player as it is", async () => {
    const { store, engine } = setup();
    const run = engine.adoptGuide(parsed);
    const changed = {
      ...parsed,
      summary: { ...parsed.summary, playstyle: newSummary.scalingAxes },
    };
    // A change publishes a version of the run, like a comment Claude worked off.
    await engine.resetToFileGuide(run.runId, changed as never, "player change");
    const startup = importGuideFiles(
      [{ name: "a.json", raw: newer }],
      store,
      logger,
      () => new Date(),
    );
    expect(await follow(store, engine, startup)).toEqual([]);
    expect((store.findGuide(GUIDE_ID) as typeof stored).summary.playstyle).toEqual(
      newSummary.scalingAxes,
    );
  });

  it("waits for an open comment, and a run it cannot read does not stop the others", async () => {
    const logs = createMemoryLogger();
    const moves: string[] = [];
    const other = { ...parsed, metadata: { ...parsed.metadata, guideId: "other" } };
    const moved = await followNewFileCopies(
      [parsed, other],
      [],
      (id) => {
        if (id === "other") throw new Error("unreadable run");
        return { runId: "r1", phase: "planning", guide: { old: true }, versions: 0 };
      },
      (runId) => {
        moves.push(runId);
        return Promise.resolve(true);
      },
      logs,
    );
    expect(moved).toEqual([]);
    expect(moves).toEqual([]);
    expect(logs.entries.some((e) => e.level === "error")).toBe(true);
  });
});
