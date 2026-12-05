import { describe, expect, it } from "vitest";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { guide } from "./guide-fixture.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

const TOKEN = "d".repeat(64);
const headers = { host: "127.0.0.1:1", authorization: `Bearer ${TOKEN}` };
const GUIDE_ID = guide.metadata.guideId;

function setup() {
  const store = new RunStore(":memory:");
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: RELEASE });
  const app = createApp({
    engine: new ForgeEngine({
      store,
      catalog,
      calc,
      config: CONFIG,
      pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
      calcProfiles: ["default"],
    }),
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    findGuide: (id) => (id === GUIDE_ID ? guide : undefined),
    findRunByGuide: (id) => store.findRunByGuideId(id),
    guideNotes: {
      list: (id) => store.listGuideNotes(id),
      add: (id, note) => store.addGuideNote(id, note),
      remove: (id, noteId) => store.deleteGuideNote(id, noteId),
    },
  });
  return { app, store };
}

const url = `/api/guides/${GUIDE_ID}/comments`;

describe("notes on a guide from a file", () => {
  it("lists the sections of the document and no notes at first", async () => {
    const res = await setup().app.inject({ method: "GET", url, headers });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ runId?: string; reason: string; sections: { key: string }[] }>();
    expect(body.runId).toBeUndefined();
    expect(body.reason).toMatch(/notes on this computer/);
    expect(body.sections.map((s) => s.key)).toContain("S9.summary");
  });

  it("stores a note as status note, keeps it and removes it again", async () => {
    const { app, store } = setup();
    const post = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.summary", text: "Buy the belt later" },
    });
    expect(post.statusCode).toBe(201);
    const view = post.json<{ comments: { commentId: string; status: string; text: string }[] }>();
    expect(view.comments).toHaveLength(1);
    expect(view.comments[0]).toMatchObject({ status: "note", text: "Buy the belt later" });
    expect(store.listGuideNotes(GUIDE_ID)).toHaveLength(1);

    const del = await app.inject({
      method: "DELETE",
      url: `${url}/${view.comments[0]?.commentId ?? ""}`,
      headers,
    });
    expect(del.statusCode).toBe(200);
    expect(del.json<{ comments: unknown[] }>().comments).toEqual([]);
  });

  it("keeps the element a note is pinned to, also for a part the note list does not name", async () => {
    const { app, store } = setup();
    const anchor = {
      id: "S9.slot-start-helmet|li#0~x",
      label: "Modifier in Helmet",
      excerpt: "+1",
    };
    const post = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.slot-start-helmet", text: "Wrong stat.", anchor },
    });
    expect(post.statusCode).toBe(201);
    expect(post.json<{ comments: { anchor?: unknown }[] }>().comments[0]?.anchor).toEqual(anchor);
    expect(store.listGuideNotes(GUIDE_ID)[0]?.anchor).toEqual(anchor);
  });

  it("refuses a section the guide does not have and an unknown guide", async () => {
    const { app } = setup();
    const bad = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { section: "S9.stage-nowhere", text: "x" },
    });
    expect(bad.statusCode).toBe(400);
    const none = await app.inject({
      method: "GET",
      url: "/api/guides/unknown/comments",
      headers,
    });
    expect(none.statusCode).toBe(404);
  });

  it("refuses to delete a note that does not exist", async () => {
    const res = await setup().app.inject({ method: "DELETE", url: `${url}/nope`, headers });
    expect(res.statusCode).toBe(400);
  });
});
