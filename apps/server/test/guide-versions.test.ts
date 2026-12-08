import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTask, type Pipeline } from "@astrolabe/agents";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { ForgeStep } from "@astrolabe/contracts/forge";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { buildCommentsView, buildVersionsView } from "../src/guides/comments.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, REQUEST, RELEASE, fixtureCatalog } from "./fixtures.js";

/** One written section (S9.summary), then validation and publishing, like section-comments.test. */
const pipeline: Pipeline = {
  id: "versions-test",
  plan: (ctx) => {
    if (ctx.result("S9.summary") === undefined) {
      return {
        kind: "task",
        spec: defineTask<{ text: string }>({
          key: "S9.summary",
          type: "S9.summary",
          instructions: "Write the summary.",
          promptVersion: "t",
          context: {},
          schema: z.object({ text: z.string() }),
          allowedTools: [],
        }),
      };
    }
    if (ctx.result("S10.report") === undefined) {
      return { kind: "server", key: "S10.report", type: "S10", run: async () => ({ ok: true }) };
    }
    if (ctx.result("S11.guide") === undefined) {
      return {
        kind: "server",
        key: "S11.guide",
        type: "S11",
        run: async () => ({
          metadata: { guideId: ctx.run.runId, revision: 0 },
          summary: ctx.result("S9.summary") ?? null,
        }),
      };
    }
    return { kind: "done" };
  },
};

const task = (step: ForgeStep) => {
  if (step.kind !== "task") throw new Error(`expected task, got ${JSON.stringify(step)}`);
  return step.task;
};

async function twoVersions() {
  const store = new RunStore(":memory:");
  // Every reading of the clock is a second later: comment, result and restore are ordered by time.
  let tick = Date.parse("2026-12-04T10:00:00Z");
  const engine = new ForgeEngine({
    now: () => new Date((tick += 1000)),
    store,
    catalog: fixtureCatalog(),
    calc: new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store),
    config: CONFIG,
    pipelines: [pipeline],
    calcProfiles: CONFIG.pipelines.poc.calcProfiles,
  });
  const { runId, sessionCode } = await engine.createRun(REQUEST, "versions-test");
  const first = task((await engine.attach(sessionCode)).next);
  await engine.submit({
    runId,
    taskId: first.taskId,
    attempt: 1,
    payload: { text: "version zero" },
  });
  await engine.intervene(runId, {
    kind: "comment",
    commentId: "c1",
    section: "S9.summary",
    text: "Make it better.",
  });
  const again = task(await engine.next(runId));
  await engine.submit({
    runId,
    taskId: again.taskId,
    attempt: 1,
    payload: { text: "version one" },
  });
  return { engine, store, runId };
}

const summaryOf = (store: RunStore, runId: string) =>
  store.findGuide(runId) as { summary: { text: string }; metadata: { revision: number } };

describe("guide versions", () => {
  it("lists the replaced version with what replaced it and the current one", async () => {
    const { store, runId } = await twoVersions();
    const run = store.findRunByGuideId(runId);
    const view = buildVersionsView(runId, run, store.listSnapshots(runId));
    expect(view.versions.map((v) => [v.revision, v.current, v.restorable])).toEqual([
      [1, true, false],
      [0, false, true],
    ]);
    expect(view.versions[1]?.replacedBy).toMatch(/Comment on S9\.summary: Make it better/);
    expect(view.restoreBlocked).toBeUndefined();
  });

  it("puts an earlier version back as a new version, and the comment shows as reverted", async () => {
    const { engine, store, runId } = await twoVersions();
    await engine.restoreRevision(runId, 0);
    expect(summaryOf(store, runId)).toMatchObject({
      summary: { text: "version zero" },
      metadata: { revision: 2 },
    });
    const run = store.findRunByGuideId(runId);
    expect(run?.revisions).toHaveLength(2);
    expect(buildCommentsView(runId, run).comments[0]?.status).toBe("reverted");
    expect(buildVersionsView(runId, run, store.listSnapshots(runId)).versions).toHaveLength(3);

    // Nothing is lost: version 1 (with the comment applied) can be put back too.
    await engine.restoreRevision(runId, 1);
    expect(summaryOf(store, runId)).toMatchObject({
      summary: { text: "version one" },
      metadata: { revision: 3 },
    });
    expect(buildCommentsView(runId, store.findRunByGuideId(runId)).comments[0]?.status).toBe(
      "applied",
    );
  });

  it("refuses a revision that does not exist and one whose results were dropped", async () => {
    const { engine, store, runId } = await twoVersions();
    await expect(engine.restoreRevision(runId, 5)).rejects.toMatchObject({
      code: "invalid_request",
    });
    // CONFIG keeps two snapshots: after two more restores revision 0 has lost its results.
    await engine.restoreRevision(runId, 0);
    await engine.restoreRevision(runId, 1);
    expect(store.listSnapshots(runId).has(0)).toBe(false);
    await expect(engine.restoreRevision(runId, 0)).rejects.toMatchObject({
      message: expect.stringMatching(/results were not kept/),
    });
  });

  it("puts a version back while a comment is still open, and the comment shows as undone", async () => {
    const { engine, store, runId } = await twoVersions();
    await engine.intervene(runId, {
      kind: "comment",
      commentId: "c2",
      section: "S9.summary",
      text: "Again.",
    });
    const open = store.findRunByGuideId(runId);
    expect(open?.phase).not.toBe("done");
    expect(buildVersionsView(runId, open, store.listSnapshots(runId)).restoreBlocked).toMatch(
      /still open/,
    );

    await engine.restoreRevision(runId, 1);
    const run = store.findRunByGuideId(runId);
    expect(run?.phase).toBe("done");
    expect(run?.current).toBeNull();
    expect(summaryOf(store, runId)).toMatchObject({ summary: { text: "version one" } });
    const view = buildVersionsView(runId, run, store.listSnapshots(runId));
    expect(view.restoreBlocked).toBeUndefined();
    expect(buildCommentsView(runId, run).comments.find((c) => c.commentId === "c2")?.status).toBe(
      "reverted",
    );
  });

  it("does not hand a reverted comment to Claude again when a later comment comes", async () => {
    const { engine, store, runId } = await twoVersions();
    await engine.restoreRevision(runId, 0);
    await engine.intervene(runId, {
      kind: "comment",
      commentId: "c2",
      section: "S9.summary",
      text: "Different change.",
    });
    const t = task(await engine.next(runId));
    const handed = t.feedback.filter((f) => f.kind === "comment").map((f) => f.commentId);
    expect(handed).toEqual(["c2"]);
    expect(buildCommentsView(runId, store.findRunByGuideId(runId)).comments[0]?.status).toBe(
      "reverted",
    );
  });

  it("keeps the guide shown before a hand edit as a version, carries the edit into the results and refuses a stale edit", async () => {
    const { engine, store, runId } = await twoVersions();
    const edited = { metadata: { guideId: runId, revision: 0 }, summary: { text: "by hand" } };
    const patch = (key: string, value: JsonValue): JsonValue =>
      key === "S9.summary" ? { text: "by hand" } : value;
    await expect(
      engine.applyHandEdit(runId, { expectedRevision: 0, replacedBy: "x", guide: edited, patch }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/changed while you edited/) });
    await engine.applyHandEdit(runId, {
      expectedRevision: 1,
      replacedBy: "Edited by hand: gem",
      guide: edited,
      patch,
    });
    expect(summaryOf(store, runId)).toMatchObject({
      summary: { text: "by hand" },
      metadata: { revision: 2 },
    });
    const run = store.findRunByGuideId(runId);
    expect(run?.results["S9.summary"]?.value).toEqual({ text: "by hand" });
    const versions = buildVersionsView(runId, run, store.listSnapshots(runId)).versions;
    expect(versions.map((v) => [v.revision, v.current, v.restorable])).toEqual([
      [2, true, false],
      [1, false, true],
      [0, false, true],
    ]);
    expect(versions[1]?.replacedBy).toBe("Edited by hand: gem");
    // the version shown before the edit can be put back
    await engine.restoreRevision(runId, 1);
    expect(summaryOf(store, runId)).toMatchObject({ summary: { text: "version one" } });
  });
});
