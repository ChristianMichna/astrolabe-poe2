import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Pipeline } from "@astrolabe/agents";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createMemoryLogger } from "../src/logger.js";
import { startServer, type PobPool } from "../src/start.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, REQUEST, RELEASE, fixtureCatalog, writeFixtureRelease } from "./fixtures.js";

const root = join(import.meta.dirname, "../../..");

function fakePool(): PobPool & { closed: number } {
  const pool = {
    closed: 0,
    request: vi.fn(() => Promise.reject(new Error("not used"))),
    baseBuild: vi.fn(() => Promise.reject(new Error("not used"))),
    close: () => {
      pool.closed += 1;
      return Promise.resolve();
    },
  };
  return pool as unknown as PobPool & { closed: number };
}

function options(pool: PobPool, optimizerConfigPath: string) {
  const dir = mkdtempSync(join(tmpdir(), "astrolabe-start-"));
  return {
    port: 0,
    databasePath: join(dir, "db.sqlite"),
    catalogDir: writeFixtureRelease(),
    configPath: join(root, "config/forge/forge.json"),
    stagesConfigPath: join(root, "config/agents/stages.json"),
    calc: { engine: "pob" as const, pool, optimizerConfigPath, pobVersion: "v9.9.9" },
    allowedOrigins: [],
    tokenFile: join(dir, "token"),
    logger: createMemoryLogger(),
  };
}

describe("startServer with the PoB engine", () => {
  it("uses the forge pipeline by default and closes the pool with the app", async () => {
    const pool = fakePool();
    const { app } = await startServer(options(pool, join(root, "config/optimizer/tree.json")));
    expect(pool.closed).toBe(0);
    await app.close();
    expect(pool.closed).toBe(1);
  });

  it("closes the pool when startup fails", async () => {
    const pool = fakePool();
    await expect(startServer(options(pool, join(root, "does-not-exist.json")))).rejects.toThrow();
    expect(pool.closed).toBe(1);
  });

  it("looks at runs that were running a job when the app stopped (marker of a run the pipeline plans differently now is dropped)", async () => {
    const opts = options(fakePool(), join(root, "config/optimizer/tree.json"));
    // An earlier start of the app left a run with a job marker behind.
    const oldPipeline: Pipeline = {
      id: "forge",
      plan: () => ({
        kind: "job",
        key: "J.old",
        type: "S3.evaluate",
        label: "calculating",
        run: () => new Promise<never>(() => undefined),
      }),
    };
    const store = new RunStore(opts.databasePath);
    const engine = new ForgeEngine({
      store,
      catalog: fixtureCatalog(),
      calc: new CalcFake({ dataReleaseId: RELEASE }),
      config: CONFIG,
      pipelines: [oldPipeline],
      calcProfiles: ["default"],
    });
    const { runId, sessionCode } = await engine.createRun(REQUEST, "forge");
    await engine.attach(sessionCode);
    expect(store.load(runId)?.job?.key).toBe("J.old");
    engine.stopJobs();
    store.close();

    const { app } = await startServer(opts);
    await app.close();

    const after = new RunStore(opts.databasePath);
    try {
      // The real forge pipeline plans something else now (the fixture request does not fit it, so
      // the run stops visibly with its own error); the old job is not started again.
      expect(after.load(runId)?.job).toBeUndefined();
    } finally {
      after.close();
    }
  });
});
