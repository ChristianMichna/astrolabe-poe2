import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pipeline } from "@astrolabe/agents";
import type { RunEvent } from "@astrolabe/contracts/events";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, REQUEST, RELEASE, fixtureCatalog } from "./fixtures.js";

/*
 * Background jobs survive a restart of the app: the run keeps a marker of its running job, and the
 * next start runs the job again by itself (same stored inputs, so the same answer).
 */

const dirs: string[] = [];
const stores: RunStore[] = [];
const closed = new WeakSet<RunStore>();

/** The app closes its database connection (restart, update). */
function closeStore(store: RunStore): void {
  closed.add(store);
  store.close();
}

afterEach(() => {
  for (const store of stores.splice(0)) if (!closed.has(store)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function databasePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "astrolabe-resume-"));
  dirs.push(dir);
  return join(dir, "runs.sqlite");
}

/** One "app start": a new engine (and store connection) on the same database file. */
function start(path: string, pipeline: Pipeline, config = CONFIG) {
  const store = new RunStore(path);
  stores.push(store);
  const engine = new ForgeEngine({
    store,
    catalog: fixtureCatalog(),
    calc: new CalcFake({ dataReleaseId: RELEASE }),
    config,
    pipelines: [pipeline],
    calcProfiles: ["default"],
  });
  return { engine, store };
}

function jobPipeline(run: () => Promise<unknown>, key = "J.calc"): Pipeline {
  return {
    id: "job",
    plan: (ctx) =>
      ctx.result(key) === undefined
        ? {
            kind: "job",
            key,
            type: "S3.evaluate",
            label: "calculating",
            run: async () => (await run()) as never,
          }
        : { kind: "done" },
  };
}

const never = () => new Promise<never>(() => undefined);

function jobEvents(store: RunStore, runId: string): RunEvent[] {
  return store.eventsAfter(runId, -1).filter((e) => e.type === "job.state");
}

describe("background jobs after a restart", () => {
  it("runs an interrupted job again by itself, without a call from Claude", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    // The app closes: the old store connection and engine are gone.
    first.engine.stopJobs();
    closeStore(first.store);

    const run = vi.fn(() => Promise.resolve({ ok: true }));
    const second = start(path, jobPipeline(run));
    const resumed = await second.engine.resumeInterruptedJobs();

    expect(resumed).toEqual([runId]);
    await vi.waitFor(() => expect(second.store.load(runId)?.results["J.calc"]).toBeDefined());
    expect(run).toHaveBeenCalledTimes(1);
    expect((await second.engine.next(runId)).kind).toBe("done");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("resumes after a crash too (no stopJobs, the marker is already stored)", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    // No stopJobs: the process was killed (update, crash).
    closeStore(first.store);

    const second = start(
      path,
      jobPipeline(() => Promise.resolve({})),
    );
    expect(await second.engine.resumeInterruptedJobs()).toEqual([runId]);
    await vi.waitFor(() => expect(second.store.load(runId)?.phase).toBe("planning"));
    await vi.waitFor(async () => expect((await second.engine.next(runId)).kind).toBe("done"));
  });

  it("makes the state visible: running, then resuming with its count, then finished", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    closeStore(first.store);

    const second = start(
      path,
      jobPipeline(() => Promise.resolve({})),
    );
    await second.engine.resumeInterruptedJobs();
    await vi.waitFor(() => expect(jobEvents(second.store, runId)).toHaveLength(3));

    expect(jobEvents(second.store, runId)).toMatchObject([
      { state: "running", jobKey: "J.calc", label: "calculating", resumes: 0 },
      { state: "resuming", jobKey: "J.calc", resumes: 1 },
      { state: "finished", jobKey: "J.calc", resumes: 1 },
    ]);
  });

  it("does not start the job twice when Claude calls forge_next right after the resume", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    closeStore(first.store);

    let release: (v: unknown) => void = () => undefined;
    const run = vi.fn(() => new Promise((resolve) => (release = resolve)));
    const second = start(path, jobPipeline(run));
    await second.engine.resumeInterruptedJobs();
    expect((await second.engine.next(runId)).kind).toBe("wait_user");
    expect(run).toHaveBeenCalledTimes(1);
    release({});
    await vi.waitFor(async () => expect((await second.engine.next(runId)).kind).toBe("done"));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is idempotent: a second resume while the job runs starts nothing", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    closeStore(first.store);

    const run = vi.fn(never);
    const second = start(path, jobPipeline(run));
    expect(await second.engine.resumeInterruptedJobs()).toHaveLength(1);
    expect(await second.engine.resumeInterruptedJobs()).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not resume a paused run; the job starts with the next planning", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    await first.engine.intervene(runId, { kind: "pause" });
    closeStore(first.store);

    const run = vi.fn(() => Promise.resolve({}));
    const second = start(path, jobPipeline(run));
    expect(await second.engine.resumeInterruptedJobs()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    await second.engine.intervene(runId, { kind: "resume" });
    await vi.waitFor(async () => expect((await second.engine.next(runId)).kind).toBe("done"));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("drops the marker when the run no longer wants the job", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    closeStore(first.store);

    // A newer version of the pipeline plans a different job under another key.
    const run = vi.fn(() => Promise.resolve({}));
    const second = start(path, jobPipeline(run, "J.other"));
    expect(await second.engine.resumeInterruptedJobs()).toEqual([runId]);
    await vi.waitFor(() => expect(second.store.load(runId)?.results["J.other"]).toBeDefined());
    // The new job started fresh: no "resuming" for a job the run never ran before.
    expect(jobEvents(second.store, runId).map((e) => e.type === "job.state" && e.state)).toEqual([
      "running",
      "running",
      "finished",
    ]);
  });

  it("stops after the configured number of interruptions and fails the run visibly", async () => {
    const path = databasePath();
    const config = { ...CONFIG, jobMaxResumes: 2 };
    let runId = "";
    for (let startNo = 0; startNo < 3; startNo += 1) {
      const app = start(path, jobPipeline(never), config);
      if (startNo === 0) {
        const created = await app.engine.createRun(REQUEST, "job");
        runId = created.runId;
        await app.engine.attach(created.sessionCode);
      } else {
        await app.engine.resumeInterruptedJobs();
      }
      closeStore(app.store);
    }
    const last = start(path, jobPipeline(never), config);
    await last.engine.resumeInterruptedJobs();
    const record = last.store.load(runId);
    expect(record?.phase).toBe("failed");
    expect(record?.error).toMatchObject({
      code: "job_failed",
      message: expect.stringContaining("interrupted 3 times"),
    });
    expect(jobEvents(last.store, runId).at(-1)).toMatchObject({ state: "failed" });
    // The player resumes by hand: the job runs again with a fresh count.
    await last.engine.intervene(runId, { kind: "resume" });
    await last.engine.next(runId);
    expect(last.store.load(runId)?.job).toMatchObject({ key: "J.calc", resumes: 0 });
  });

  it("says so when a redone stage cancels the running job", async () => {
    const path = databasePath();
    const { engine, store } = start(path, jobPipeline(never));
    const { runId, sessionCode } = await engine.createRun(REQUEST, "job");
    await engine.attach(sessionCode);
    await engine.intervene(runId, { kind: "redoStage", stage: "S3" });
    expect(store.load(runId)?.job).toBeUndefined();
    expect(jobEvents(store, runId).map((e) => e.type === "job.state" && e.state)).toEqual([
      "running",
      "cancelled",
    ]);
  });

  it("ends a run visibly when its job cannot be continued, instead of leaving it calculating", async () => {
    const path = databasePath();
    const first = start(path, jobPipeline(never));
    const { runId, sessionCode } = await first.engine.createRun(REQUEST, "job");
    await first.engine.attach(sessionCode);
    closeStore(first.store);

    const broken: Pipeline = {
      id: "job",
      plan: () => {
        throw new Error("plan is broken");
      },
    };
    const second = start(path, broken);
    expect(await second.engine.resumeInterruptedJobs()).toEqual([]);
    const record = second.store.load(runId);
    expect(record?.phase).toBe("failed");
    expect(record?.error).toMatchObject({
      code: "job_failed",
      message: expect.stringContaining("plan is broken"),
    });
    expect(record?.job).toBeUndefined();
    expect(jobEvents(second.store, runId).at(-1)).toMatchObject({ state: "failed" });
  });

  it("starts the job only after its marker is stored", async () => {
    const path = databasePath();
    const run = vi.fn(() => Promise.resolve({}));
    const { engine, store } = start(path, jobPipeline(run));
    const { runId, sessionCode } = await engine.createRun(REQUEST, "job");
    vi.spyOn(store, "save").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await expect(engine.attach(sessionCode)).rejects.toThrow("disk full");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Nothing was stored, so nothing may run: a job without a marker would be lost in a crash.
    expect(run).not.toHaveBeenCalled();
    expect(store.load(runId)?.job).toBeUndefined();
    // The failed attempt left no stale "running" entry behind: the next call starts the job.
    await engine.next(runId);
    await vi.waitFor(async () => expect((await engine.next(runId)).kind).toBe("done"));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("clears the marker when the job finishes or fails", async () => {
    const path = databasePath();
    const ok = start(
      path,
      jobPipeline(() => Promise.resolve({})),
    );
    const created = await ok.engine.createRun(REQUEST, "job");
    await ok.engine.attach(created.sessionCode);
    await vi.waitFor(() => expect(ok.store.load(created.runId)?.results["J.calc"]).toBeDefined());
    expect(ok.store.load(created.runId)?.job).toBeUndefined();
    expect(ok.store.listRunIdsWithJob()).toEqual([]);

    const bad = start(
      path,
      jobPipeline(() => Promise.reject(new Error("pob down"))),
    );
    const other = await bad.engine.createRun(REQUEST, "job");
    await bad.engine.attach(other.sessionCode);
    await vi.waitFor(() => expect(bad.store.load(other.runId)?.phase).toBe("failed"));
    expect(bad.store.load(other.runId)?.job).toBeUndefined();
    expect(bad.store.listRunIdsWithJob()).toEqual([]);
  });
});

describe("shutting down", () => {
  it("starts no job after stopJobs: a late forge_next must not fail the run on a closed pool", async () => {
    const path = databasePath();
    const run = vi.fn(() => Promise.reject(new Error("PobCalc is closed")));
    const { engine, store } = start(path, jobPipeline(run));
    const { runId, sessionCode } = await engine.createRun(REQUEST, "job");
    engine.stopJobs();
    // A long-poll that was already waiting wakes up while the server closes.
    const step = (await engine.attach(sessionCode)).next;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(step.kind).toBe("wait_user");
    expect(run).not.toHaveBeenCalled();
    expect(store.load(runId)?.phase).not.toBe("failed");
    expect(store.load(runId)?.job).toBeUndefined();
  });

  it("keeps the marker of the job it interrupted", async () => {
    const path = databasePath();
    const { engine, store } = start(path, jobPipeline(never));
    const { runId, sessionCode } = await engine.createRun(REQUEST, "job");
    await engine.attach(sessionCode);
    engine.stopJobs();
    expect(store.load(runId)?.job).toMatchObject({ key: "J.calc", resumes: 0 });
  });
});
