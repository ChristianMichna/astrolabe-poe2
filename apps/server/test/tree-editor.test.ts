import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  BuildTree,
  CalcMethodName,
  CalcParams,
  CalcResult,
  CalcResultOf,
  TreePowerNode,
} from "@astrolabe/contracts/calc";
import { TreeEditorRequest } from "@astrolabe/contracts/calc";
import { CalcFake } from "../src/calc/calc-fake.js";
import type { CalcRequester } from "../src/calc/pob-calc.js";
import { TreeEditor } from "../src/calc/tree-editor.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp, type AppOptions } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { TelemetryRecorder } from "../src/telemetry.js";
import { CONFIG, fixtureCatalog } from "./fixtures.js";

/*
 * The tree editor with a scripted engine: what it asks Path of Building and how it answers.
 * Fantasy values; the real PoB methods are tested in apps/calc (tree-power.pob.test.ts).
 */

const START: BuildTree = {
  classId: "FixtureClass" as BuildTree["classId"],
  level: 60,
  tree: {
    allocated: [
      { nodeId: "1" as never, weaponSet: 0 },
      { nodeId: "2" as never, weaponSet: 0 },
    ],
    ascendancy: [],
  },
};

const result = (calcId: string, stats: Record<string, number>): CalcResult => ({
  calcId: calcId as CalcResult["calcId"],
  pobVersion: "v9.9.9" as CalcResult["pobVersion"],
  dataReleaseId: "poe2-0.0+r1" as CalcResult["dataReleaseId"],
  calcProfile: "fixture-profile" as CalcResult["calcProfile"],
  inputHash: "a".repeat(64) as CalcResult["inputHash"],
  computedAt: "2026-12-04T10:00:00Z" as CalcResult["computedAt"],
  stats,
  warnings: [],
  unsupportedMods: [],
});

interface Script {
  /** Warnings PoB gives for a patch. */
  patchWarnings?: string[];
  /** The tree PoB holds after a patch; default = the asked one. */
  held?: BuildTree["tree"];
  /** calcId the power report names; default = the one of the stats. */
  powerCalcId?: string;
}

/** A stand-in engine that records every call. */
function scripted(script: Script = {}) {
  const calls: { method: CalcMethodName; params: unknown }[] = [];
  let next = 1;
  const trees = new Map<string, BuildTree["tree"]>();
  const released = new Set<string>();
  const pool: CalcRequester = {
    request: async <M extends CalcMethodName>(method: M, params: CalcParams<M>) => {
      calls.push({ method, params });
      const answer = (value: unknown) => value as CalcResultOf<M>;
      const p = params as Record<string, unknown>;
      if (typeof p.handle === "string" && released.has(p.handle)) {
        throw Object.assign(new Error("Unknown build handle"), { kind: "unknown_handle" });
      }
      switch (method) {
        case "meta.version":
          return answer({ pobVersion: "v9.9.9", dataReleaseId: "poe2-0.0+r1" });
        case "build.load": {
          const handle = `b${String(next++)}`;
          trees.set(handle, START.tree);
          return answer({ handle, warnings: ["fixture notice"] });
        }
        case "build.describeTree":
          return answer({ ...START, tree: trees.get(String(p.handle)) ?? START.tree });
        case "build.applyPatch": {
          const handle = `b${String(next++)}`;
          const ops = p.ops as { op: string; nodeIds?: string[] }[];
          const before = trees.get(String(p.handle)) ?? START.tree;
          const removed = new Set(
            ops.flatMap((o) => (o.op === "deallocateNodes" ? (o.nodeIds ?? []) : [])),
          );
          const added = ops.flatMap((o) => (o.op === "allocateNodes" ? (o.nodeIds ?? []) : []));
          const ids = [
            ...before.allocated.map((a) => a.nodeId as string).filter((id) => !removed.has(id)),
            ...added,
          ];
          trees.set(
            handle,
            script.held ?? {
              allocated: [...new Set(ids)].map((nodeId) => ({
                nodeId: nodeId as never,
                weaponSet: 0,
              })),
              ascendancy: [],
            },
          );
          return answer({ handle, warnings: script.patchWarnings ?? [] });
        }
        case "build.release":
          released.add(String(p.handle));
          return answer({});
        case "calc.stats":
          return answer(result(`calc-${String(p.handle)}`, { Life: 100, CombinedDPS: 50 }));
        case "calc.treePower": {
          const node: TreePowerNode = {
            nodeId: "3" as never,
            change: "allocate",
            offence: 0.1,
            defence: 0.02,
            distance: 1,
            deltas: { Life: 5 },
          };
          return answer({
            base: result(script.powerCalcId ?? `calc-${String(p.handle)}`, { Life: 100 }),
            max: { offence: 0.1, defence: 0.02 },
            nodes: [node],
          });
        }
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return { pool, calls, released };
}

const editor = (script?: Script) => {
  const engine = scripted(script);
  return {
    ...engine,
    editor: new TreeEditor({
      pool: engine.pool,
      profiles: ["fixture-profile" as never],
      logger: createMemoryLogger(),
    }),
  };
};

const ask = (raw: Record<string, unknown>) =>
  TreeEditorRequest.parse({ code: "fixture-code", ...raw });

describe("TreeEditor", () => {
  it("calculates the build as pasted without a patch", async () => {
    const { editor: e, calls } = editor();
    const view = await e.calc(ask({}));
    expect(view.start).toEqual(START);
    expect(view.tree).toEqual(START.tree);
    expect(view.loadWarnings).toEqual(["fixture notice"]);
    expect(view.power).toBeUndefined();
    expect(calls.some((c) => c.method === "build.applyPatch")).toBe(false);
  });

  it("patches the asked tree and keeps the pasted build for the next request", async () => {
    const { editor: e, calls } = editor();
    const tree = { allocated: [{ nodeId: "1" }, { nodeId: "2" }, { nodeId: "3" }], ascendancy: [] };
    const first = await e.calc(ask({ tree }));
    expect(first.tree.allocated.map((a) => a.nodeId)).toEqual(["1", "2", "3"]);
    const patch = calls.find((c) => c.method === "build.applyPatch");
    expect(patch?.params).toMatchObject({ ops: [{ op: "allocateNodes", nodeIds: ["3"] }] });
    // stats first, then the power report of the same tree: one load, one patch
    const second = await e.calc(ask({ tree, power: true, metrics: ["Life", "NoSuchStat"] }));
    expect(calls.filter((c) => c.method === "build.load")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "build.applyPatch")).toHaveLength(1);
    expect(second.power?.nodes[0]?.nodeId).toBe("3");
    expect(second.missingMetrics).toEqual(["NoSuchStat"]);
    const power = calls.find((c) => c.method === "calc.treePower");
    expect(power?.params).toMatchObject({ metrics: ["Life"] });
  });

  it("refuses a tree PoB did not take as asked, and releases the patched build", async () => {
    const { editor: e, calls } = editor({ patchWarnings: ["allocated without being asked [9]"] });
    const tree = { allocated: [{ nodeId: "1" }, { nodeId: "2" }, { nodeId: "4" }], ascendancy: [] };
    await expect(e.calc(ask({ tree }))).rejects.toMatchObject({ kind: "invalid_tree" });
    expect(calls.filter((c) => c.method === "build.release")).toHaveLength(1);
  });

  it("refuses when PoB holds another tree than asked", async () => {
    const { editor: e } = editor({ held: START.tree });
    const tree = { allocated: [{ nodeId: "1" }, { nodeId: "3" }], ascendancy: [] };
    await expect(e.calc(ask({ tree }))).rejects.toMatchObject({ kind: "invalid_tree" });
  });

  it("fails when the power report is of another calculation than the stats", async () => {
    const { editor: e } = editor({ powerCalcId: "calc-other" });
    await expect(e.calc(ask({ power: true, metrics: ["Life"] }))).rejects.toMatchObject({
      kind: "engine",
    });
  });

  it("refuses an attribute choice PoB did not take", async () => {
    // the scripted PoB reports no choice after the patch, i.e. its default
    const { editor: e } = editor();
    const tree = {
      allocated: [{ nodeId: "1" }, { nodeId: "2" }, { nodeId: "3", attribute: "dex" }],
      ascendancy: [],
    };
    await expect(e.calc(ask({ tree }))).rejects.toMatchObject({ kind: "invalid_tree" });
  });

  it("loads a build again after the cache dropped it, never using a freed handle", async () => {
    const { editor: e, released, calls } = editor();
    await e.calc(ask({ code: "code-a" }));
    for (const code of ["code-b", "code-c", "code-d", "code-e"]) await e.calc(ask({ code }));
    expect(released.size).toBeGreaterThan(0);
    const again = await e.calc(ask({ code: "code-a" }));
    expect(again.tree).toEqual(START.tree);
    expect(calls.filter((c) => c.method === "build.load")).toHaveLength(6);
  });

  it("keeps a dropped build until the request using it is done", async () => {
    const { editor: e, released } = editor();
    const tree = { allocated: [{ nodeId: "1" }, { nodeId: "2" }, { nodeId: "3" }], ascendancy: [] };
    // the power report of code-a runs while four other builds push it out of the cache
    const slow = e.calc(ask({ code: "code-a", tree, power: true, metrics: ["Life"] }));
    const others = Promise.all(
      ["code-b", "code-c", "code-d", "code-e"].map((code) => e.calc(ask({ code }))),
    );
    await expect(slow).resolves.toMatchObject({ power: { max: { offence: 0.1 } } });
    await others;
    expect(released.size).toBeGreaterThan(0);
  });

  it("refuses a profile it does not offer", async () => {
    const { editor: e } = editor();
    await expect(e.calc(ask({ profile: "other" }))).rejects.toMatchObject({
      kind: "invalid_request",
    });
  });
});

const TOKEN = "c".repeat(64);
const headers = { authorization: `Bearer ${TOKEN}`, host: "127.0.0.1:1" };

function appWith(extra: Partial<AppOptions>): FastifyInstance {
  const catalog = fixtureCatalog();
  const calc = new CalcFake({ dataReleaseId: catalog.dataReleaseId });
  const store = new RunStore(":memory:");
  const engine = new ForgeEngine({
    store,
    telemetry: new TelemetryRecorder(store),
    catalog,
    calc,
    config: CONFIG,
    pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
    calcProfiles: ["default"],
  });
  return createApp({
    engine,
    catalog,
    calc,
    calcProfiles: ["default"],
    waitLongPollSeconds: 0,
    logger: createMemoryLogger(),
    port: 1,
    allowedOrigins: [],
    defaultPipelineId: "poc",
    accessToken: TOKEN,
    ...extra,
  });
}

describe("/api/tree-editor/calc", () => {
  const apps: FastifyInstance[] = [];
  afterAll(async () => {
    for (const app of apps) await app.close();
  });
  const make = (extra: Partial<AppOptions>) => {
    const app = appWith(extra);
    apps.push(app);
    return app;
  };

  it("answers with the checked view", async () => {
    const { editor: e } = editor();
    const app = make({ treeEditor: (r) => e.calc(r) });
    const res = await app.inject({
      method: "POST",
      url: "/api/tree-editor/calc",
      headers,
      payload: { code: "fixture-code", power: true, metrics: ["Life"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ power: { max: { offence: 0.1 } } });
  });

  it("says a tree PoB refuses is the request's problem (400)", async () => {
    const { editor: e } = editor({ patchWarnings: ["no"] });
    const app = make({ treeEditor: (r) => e.calc(r) });
    const res = await app.inject({
      method: "POST",
      url: "/api/tree-editor/calc",
      headers,
      payload: { code: "fixture-code", tree: { allocated: [{ nodeId: "7" }], ascendancy: [] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "invalid_request" } });
  });

  it("says the engine is missing without PoB", async () => {
    const app = make({});
    const res = await app.inject({
      method: "POST",
      url: "/api/tree-editor/calc",
      headers,
      payload: { code: "fixture-code" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: "calc_unavailable" } });
  });
});
