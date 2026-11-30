import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CharacterClassId,
  PassiveNodeId,
  type BuildHandle,
  type CalcMethodName,
  type CalcParams,
} from "@astrolabe/contracts";
import {
  CalcPool,
  CalcServiceError,
  decodeBuildCode,
  encodeBuildCode,
  loadCalcProfiles,
  type CalcPoolOptions,
  type PoolEvent,
} from "../src/index.ts";

const fixture = (p: string): string => fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url));

const XML = '<PathOfBuilding2><Build level="1"/></PathOfBuilding2>';
const BASE_CONFIG: CalcPoolOptions["config"] = {
  startTimeoutMs: 10_000,
  requestTimeoutMs: 5_000,
  recycleAfterRequests: 1_000,
  fastTreeEval: true,
  fastTreeChunk: 4,
  fastTreeMaxFailures: 3,
  maxStartFailures: 2,
  restartBackoffMs: 10,
  stopGraceMs: 1_000,
  luaGc: { pause: 150, stepmul: 200 },
};

const pools: CalcPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.close()));
});

async function fakePool(
  overrides: Partial<CalcPoolOptions["config"]> = {},
  extra: Partial<CalcPoolOptions> = {},
): Promise<{ pool: CalcPool; events: PoolEvent[] }> {
  const events: PoolEvent[] = [];
  const pool = await CalcPool.start({
    install: {
      srcDir: fixture("fake-pob/src"),
      luajit: process.execPath,
      workerLua: fixture("fake-worker.mjs"),
    },
    profiles: await loadCalcProfiles(fixture("calc-profiles")),
    size: 1,
    config: { ...BASE_CONFIG, ...overrides },
    onEvent: (e) => events.push(e),
    ...extra,
  });
  pools.push(pool);
  return { pool, events };
}

async function expectKind(
  promise: Promise<unknown>,
  kind: CalcServiceError["kind"],
): Promise<void> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(CalcServiceError);
  expect((err as CalcServiceError).kind).toBe(kind);
}

/** Sends deliberately invalid params past the static types. */
function untyped<M extends CalcMethodName>(value: unknown): CalcParams<M> {
  return value as CalcParams<M>;
}

describe("CalcPool with the fake worker", () => {
  it("reports meta.version with the data hash and a local release id", async () => {
    const { pool } = await fakePool();
    const meta = await pool.request("meta.version", {});
    expect(meta.protocolVersion).toBe(1);
    expect(meta.dataReleaseId).toBe("poe2-0.5+r0");
    expect(meta.dataHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("loads XML and build codes and calculates with a profile", async () => {
    const { pool } = await fakePool();
    const fromXml = await pool.request("build.load", { format: "xml", payload: XML });
    const fromCode = await pool.request("build.load", {
      format: "code",
      payload: encodeBuildCode(XML),
    });
    expect(fromXml.handle).not.toBe(fromCode.handle);
    expect(fromXml.warnings).toEqual(["fake loaded w1"]);
    const a = await pool.request("calc.stats", { handle: fromXml.handle, profile: "as-saved" });
    const b = await pool.request("calc.stats", { handle: fromCode.handle, profile: "as-saved" });
    expect(a.inputHash).toBe(createHash("sha256").update(XML).digest("hex"));
    expect(b.inputHash).toBe(a.inputHash);
    expect(a.calcProfile).toBe("as-saved");
  });

  it("exports XML and build codes", async () => {
    const { pool } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    expect((await pool.request("build.export", { handle, format: "xml" })).payload).toBe(XML);
    const code = (await pool.request("build.export", { handle, format: "code" })).payload;
    expect(decodeBuildCode(code)).toBe(XML);
  });

  it("rejects invalid input with contract error kinds", async () => {
    const { pool } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    await expectKind(
      pool.request("calc.stats", untyped<"calc.stats">({ handle })),
      "invalid_params",
    );
    await expectKind(
      pool.request("calc.stats", { handle, profile: "no-such-profile" }),
      "invalid_params",
    );
    await expectKind(
      pool.request("calc.stats", untyped<"calc.stats">({ handle: "b999", profile: "as-saved" })),
      "unknown_handle",
    );
    await expectKind(
      pool.request(
        "calc.itemPower",
        untyped<"calc.itemPower">({
          handle,
          profile: "as-saved",
          metrics: ["X"],
          slot: "S",
          modLines: ["m"],
        }),
      ),
      "invalid_params",
    );
    await expectKind(
      pool.request("build.load", { format: "xml", payload: "<PathOfBuilding/>" }),
      "build_load_failed",
    );
    await expectKind(
      pool.request("build.load", { format: "code", payload: "%%%" }),
      "build_load_failed",
    );
  });

  it("serves patched states on every worker", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const patched = await pool.request("build.applyPatch", {
      handle,
      ops: [{ op: "setLevel", level: 2 }],
    });
    expect(patched.handle).not.toBe(handle);
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        pool.request("calc.stats", { handle: patched.handle, profile: "as-saved" }),
      ),
    );
    expect(new Set(results.map((r) => r.stats.FakePid)).size).toBe(2);
    expect(new Set(results.map((r) => r.inputHash)).size).toBe(1);
    const base = await pool.request("calc.stats", { handle, profile: "as-saved" });
    expect(results[0]?.inputHash).not.toBe(base.inputHash);
    await expectKind(
      pool.request("build.applyPatch", { handle, ops: [{ op: "setLevel", level: 101 }] }),
      "invalid_params",
    );
  });

  it("applies setAttribute to attribute passives only and keeps the state deterministic", async () => {
    const { pool } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const op = (nodeId: string) =>
      ({ op: "setAttribute", nodeId: PassiveNodeId.parse(nodeId), attribute: "int" }) as const;
    const a = await pool.request("build.applyPatch", { handle, ops: [op("fake_attribute_1")] });
    const b = await pool.request("build.applyPatch", { handle, ops: [op("fake_attribute_1")] });
    const sa = await pool.request("calc.stats", { handle: a.handle, profile: "as-saved" });
    const sb = await pool.request("calc.stats", { handle: b.handle, profile: "as-saved" });
    expect(sa.inputHash).toBe(sb.inputHash);
    const base = await pool.request("calc.stats", { handle, profile: "as-saved" });
    expect(sa.inputHash).not.toBe(base.inputHash);
    await expectKind(
      pool.request("build.applyPatch", { handle, ops: [op("fake_plain_1")] }),
      "invalid_params",
    );
  });

  it("passes overrides on to the base and candidate calculations", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const run = (overrides?: Record<string, boolean | number | string>) =>
      pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        ...(overrides === undefined ? {} : { overrides }),
        metrics: ["FakeLength"],
        candidates: [{ key: "lvl2", ops: [{ op: "setLevel", level: 2 }] }],
      });
    const plain = await run();
    const changed = await run({ enemyIsBoss: "Uber" });
    expect(plain.base.overrides).toBeUndefined();
    expect(changed.base.overrides).toEqual({ enemyIsBoss: "Uber" });
    expect(changed.base.calcId).not.toBe(plain.base.calcId);
    const first = plain.results[0];
    const second = changed.results[0];
    expect(first?.ok && second?.ok && first.calcId !== second.calcId).toBe(true);
  });

  it("evaluates candidates against a base and reports failures one by one", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const res = await pool.request("calc.evalBatch", {
      handle,
      profile: "as-saved",
      metrics: ["FakeLength"],
      candidates: [
        { key: "lvl2", ops: [{ op: "setLevel", level: 2 }] },
        { key: "too-high", ops: [{ op: "setLevel", level: 101 }] },
        { key: "lvl3", ops: [{ op: "setLevel", level: 3 }] },
      ],
    });
    expect(res.base.stats.FakeLength).toBe(XML.length);
    expect(res.results.map((r) => r.key)).toEqual(["lvl2", "too-high", "lvl3"]);
    const [a, bad, c] = res.results;
    expect(a).toMatchObject({ ok: true });
    expect(a?.ok && a.deltas.FakeLength).toBeGreaterThan(0);
    expect(bad).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
    expect(c).toMatchObject({ ok: true });
    // candidate states are temporary
    expect(pool.status().builds).toBe(1);
    await expectKind(
      pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["NoSuchMetric"],
        candidates: [{ key: "a", ops: [{ op: "setLevel", level: 2 }] }],
      }),
      "invalid_params",
    );
    const same = { key: "a", ops: [{ op: "setLevel" as const, level: 2 }] };
    await expectKind(
      pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeLength"],
        candidates: [same, same],
      }),
      "invalid_params",
    );
  });

  it("fails single candidates for a missing metric or a failed calculation and cleans up", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const res = await pool.request("calc.evalBatch", {
      handle,
      profile: "as-saved",
      metrics: ["FakeLength"],
      candidates: [
        { key: "no-metric", ops: [{ op: "setConfig", key: "dropMetric", value: true }] },
        { key: "calc-fails", ops: [{ op: "setConfig", key: "failCalc", value: true }] },
        { key: "fine", ops: [{ op: "setLevel", level: 2 }] },
      ],
    });
    expect(res.results[0]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
    expect(res.results[1]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
    expect(res.results[2]).toMatchObject({ ok: true });
    // the patched states of failed candidates are released as well
    expect(pool.status().builds).toBe(1);
    await expectKind(
      pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["constructor"],
        candidates: [{ key: "a", ops: [{ op: "setLevel", level: 2 }] }],
      }),
      "invalid_params",
    );
  });

  describe("tree candidates on the fast path", () => {
    const tree = (key: string, nodeId: string) => ({
      key,
      ops: [{ op: "allocateNodes" as const, nodeIds: [PassiveNodeId.parse(nodeId)] }],
    });

    it("values tree-only candidates in the live build, the rest the slow way", async () => {
      const { pool } = await fakePool({}, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeLength", "FakeFast"],
        candidates: [
          tree("t1", "11"),
          { key: "lvl", ops: [{ op: "setLevel", level: 2 }] },
          tree("t2", "12"),
          tree("bad", "badNode"),
          tree("t3", "13"),
          tree("t4", "14"),
          tree("t5", "15"),
          tree("t6", "16"),
        ],
      });
      expect(res.results.map((r) => r.key)).toEqual([
        "t1",
        "lvl",
        "t2",
        "bad",
        "t3",
        "t4",
        "t5",
        "t6",
      ]);
      const fast = (key: string) => {
        const r = res.results.find((x) => x.key === key);
        return r?.ok ? r.deltas.FakeFast : undefined;
      };
      expect(fast("t1")).toBe(1);
      expect(fast("t6")).toBe(1);
      expect(fast("lvl")).toBe(0);
      expect(res.results.find((r) => r.key === "bad")).toMatchObject({
        ok: false,
        error: { kind: "invalid_params" },
      });
      // candidate ids differ per candidate and are stable
      const ids = res.results.flatMap((r) => (r.ok ? [r.calcId] : []));
      expect(new Set(ids).size).toBe(ids.length);
      expect(pool.status().builds).toBe(1);
    });

    it("gives the same deltas as the slow path", async () => {
      const run = async (fastTreeEval: boolean) => {
        const { pool } = await fakePool({ fastTreeEval }, { size: 2 });
        const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
        const res = await pool.request("calc.evalBatch", {
          handle,
          profile: "as-saved",
          metrics: ["FakeLength"],
          candidates: [tree("a", "21"), tree("b", "22")],
        });
        return res.results.map((r) => (r.ok ? r.deltas.FakeLength : r));
      };
      expect(await run(true)).toEqual(await run(false));
    });

    it("calculates the base of a build once for all its batches, and again after a new load", async () => {
      const { pool } = await fakePool({}, { size: 1 });
      const batch = async (handle: string, profile = "as-saved") =>
        pool.request("calc.evalBatch", {
          handle,
          profile,
          metrics: ["FakeLength"],
          candidates: [tree("a", "21")],
        } as never);
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const first = await batch(handle);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = await batch(handle);
      expect(second.base.computedAt).toBe(first.base.computedAt);
      expect(second.results).toEqual(first.results);
      // another build has its own base
      const other = await pool.request("build.load", { format: "xml", payload: XML });
      const third = await batch(other.handle);
      expect(third.base.computedAt).not.toBe(first.base.computedAt);
      // a released handle leaves nothing behind
      await pool.request("build.release", { handle });
      await expect(batch(handle)).rejects.toThrow(/Unknown build handle/);
    });

    it("calculates a chunk the slow way when the tree did not restore, and says so", async () => {
      const { pool, events } = await fakePool({}, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeLength", "FakeFast"],
        candidates: [tree("ok-1", "31"), tree("drift", "driftNode")],
      });
      expect(events.filter((e) => e.type === "tree-drift")).toHaveLength(1);
      for (const r of res.results) expect(r.ok && r.deltas.FakeFast).toBe(0);
      expect(pool.status().builds).toBe(1);
    });

    it("reports the timing of each batch once, with the discarded fast chunks apart", async () => {
      const { pool, events } = await fakePool({}, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      await pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeFast"],
        candidates: [tree("a", "41"), tree("drift", "driftNode")],
      });
      const timed = events.filter((e) => e.type === "batch-timed");
      expect(timed).toHaveLength(1);
      expect(timed[0]).toMatchObject({ candidates: 2, fast: 2, slow: 0, ok: true });
    });

    it("keeps a build on the slow path after too many drifted chunks, with the same results", async () => {
      const { pool, events } = await fakePool({ fastTreeMaxFailures: 2 }, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const batch = () =>
        pool.request("calc.evalBatch", {
          handle,
          profile: "as-saved",
          metrics: ["FakeLength", "FakeFast"],
          candidates: [tree("ok", "31"), tree("drift", "driftNode")],
        });
      const first = await batch();
      const second = await batch();
      // the second failure reaches the limit; from then on the fast path is not tried
      const third = await batch();
      const fourth = await batch();
      expect(events.filter((e) => e.type === "tree-drift")).toHaveLength(2);
      expect(events.filter((e) => e.type === "tree-fast-disabled")).toHaveLength(1);
      expect(third.results).toEqual(first.results);
      expect(fourth.results).toEqual(second.results);
      for (const r of third.results) expect(r.ok && r.deltas.FakeFast).toBe(0);
      // another build starts with a clean count
      const other = await pool.request("build.load", { format: "xml", payload: XML });
      await pool.request("calc.evalBatch", {
        handle: other.handle,
        profile: "as-saved",
        metrics: ["FakeFast"],
        candidates: [tree("drift", "driftNode")],
      });
      expect(events.filter((e) => e.type === "tree-drift")).toHaveLength(3);
    });

    it("does not fail the batch when a fast chunk fails; its candidates are calculated the slow way", async () => {
      const { pool, events } = await fakePool({}, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeFast"],
        candidates: [
          tree("a", "failChunk"),
          tree("b", "52"),
          tree("c", "53"),
          tree("d", "54"),
          tree("e", "55"),
        ],
      });
      expect(events.filter((e) => e.type === "tree-fallback")).toHaveLength(1);
      expect(res.results).toHaveLength(5);
      // the failed chunk (4 candidates) ran the slow way, the next chunk stayed fast
      const fast = res.results.map((r) => (r.ok ? r.deltas.FakeFast : undefined));
      expect(fast).toEqual([0, 0, 0, 0, 1]);
    });

    it("keeps the slow path when the fast path is switched off", async () => {
      const { pool } = await fakePool({ fastTreeEval: false }, { size: 1 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await pool.request("calc.evalBatch", {
        handle,
        profile: "as-saved",
        metrics: ["FakeFast"],
        candidates: [tree("a", "41")],
      });
      expect(res.results[0]).toMatchObject({ ok: true, deltas: { FakeFast: 0 } });
    });
  });

  it("values reachable passives with their path cost", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const all = await pool.request("calc.nodePower", {
      handle,
      profile: "as-saved",
      metrics: ["FakeLength"],
    });
    expect(all.base.stats.FakeLength).toBe(XML.length);
    expect(all.results.map((r) => [r.nodeId, r.pathCost])).toEqual([
      ["101", 1],
      ["102", 3],
    ]);
    expect(all.results[0]?.deltas.FakeLength).toBeGreaterThan(0);
    const some = await pool.request("calc.nodePower", {
      handle,
      profile: "as-saved",
      metrics: ["FakeLength"],
      candidates: [PassiveNodeId.parse("102")],
    });
    expect(some.results).toHaveLength(1);
    expect(pool.status().builds).toBe(1);
    await expectKind(
      pool.request("calc.nodePower", {
        handle,
        profile: "as-saved",
        metrics: ["FakeLength"],
        candidates: [PassiveNodeId.parse("999")],
      }),
      "invalid_params",
    );
  });

  describe("calc.itemPower", () => {
    const run = (pool: CalcPool, handle: BuildHandle, slot: string, metrics = ["FakeLength"]) =>
      pool.request("calc.itemPower", {
        handle,
        profile: "as-saved",
        metrics,
        slot,
        candidates: [
          { key: "mod", kind: "mod", modLine: "Fixture mod line" },
          { key: "bad-mod", kind: "mod", modLine: "Fixture badItem line" },
          { key: "item", kind: "item", itemText: "Fixture item odd" },
          { key: "calc-fails", kind: "item", itemText: "Fixture item failCalc" },
        ],
      });

    it("values each candidate in the slot and reports failures one by one", async () => {
      const { pool } = await fakePool({}, { size: 2 });
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await run(pool, handle, "FixtureSlot");
      expect(res.base.stats.FakeLength).toBe(XML.length);
      expect(res.results.map((r) => r.key)).toEqual(["mod", "bad-mod", "item", "calc-fails"]);
      const [mod, badMod, item, calcFails] = res.results;
      expect(mod).toMatchObject({
        ok: true,
        itemText: "Fake item\nFixture mod line",
        unsupportedLines: [],
      });
      expect(mod?.ok && mod.deltas.FakeLength).toBeGreaterThan(0);
      expect(badMod).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
      expect(item).toMatchObject({ ok: true, unsupportedLines: ["odd"] });
      expect(calcFails).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
      // the item went into the slot through a setItem patch, so its calcId is the patched state's
      expect(mod?.ok && item?.ok && mod.calcId !== item.calcId).toBe(true);
      // candidate states are temporary
      expect(pool.status().builds).toBe(1);
    });

    it("still returns the base when no candidate gets as far as PoB", async () => {
      const { pool } = await fakePool();
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      const res = await pool.request("calc.itemPower", {
        handle,
        profile: "as-saved",
        metrics: ["FakeLength"],
        slot: "FixtureSlot",
        candidates: [{ key: "bad", kind: "item", itemText: "badItem" }],
      });
      expect(res.base.stats.FakeLength).toBe(XML.length);
      expect(res.results).toEqual([
        { key: "bad", ok: false, error: { kind: "invalid_params", detail: "unreadable" } },
      ]);
      await expectKind(
        pool.request("calc.itemPower", {
          handle,
          profile: "as-saved",
          metrics: ["NoSuchMetric"],
          slot: "FixtureSlot",
          candidates: [{ key: "bad", kind: "item", itemText: "badItem" }],
        }),
        "invalid_params",
      );
    });

    it("fails the request for an unknown slot, a missing metric, a bad answer or twin keys", async () => {
      const { pool } = await fakePool();
      const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
      await expectKind(run(pool, handle, "NoSlot"), "invalid_params");
      await expectKind(run(pool, handle, "FixtureSlot", ["NoSuchMetric"]), "invalid_params");
      await expectKind(run(pool, handle, "Garbage"), "calc_failed");
      const same = { key: "a", kind: "mod" as const, modLine: "Fixture mod line" };
      await expectKind(
        pool.request("calc.itemPower", {
          handle,
          profile: "as-saved",
          metrics: ["FakeLength"],
          slot: "FixtureSlot",
          candidates: [same, same],
        }),
        "invalid_params",
      );
    });
  });

  it("offers a fresh build of a class as the starting point", async () => {
    const { pool } = await fakePool();
    const base = await pool.baseBuild(CharacterClassId.parse("FixtureClass"));
    expect(base.format).toBe("xml");
    const { handle } = await pool.request("build.load", base);
    expect((await pool.request("build.export", { handle, format: "xml" })).payload).toBe(
      base.payload,
    );
  });

  it("refuses a base build on a closed pool", async () => {
    const { pool } = await fakePool();
    await pool.close();
    await expectKind(pool.baseBuild(CharacterClassId.parse("FixtureClass")), "worker_crashed");
  });

  it("forgets released builds", async () => {
    const { pool } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    await pool.request("build.release", { handle });
    await expectKind(pool.request("calc.stats", { handle, profile: "as-saved" }), "unknown_handle");
    await expectKind(pool.request("build.release", { handle }), "unknown_handle");
    // the worker-side release happens before the next job on that worker
    await pool.request("build.load", { format: "xml", payload: XML });
    expect(pool.status().builds).toBe(1);
  });

  it("queues requests and spreads them over all workers", async () => {
    const { pool } = await fakePool({}, { size: 2 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const results = await Promise.all(
      Array.from({ length: 12 }, () => pool.request("calc.stats", { handle, profile: "as-saved" })),
    );
    const pids = new Set(results.map((r) => r.stats.FakePid));
    expect(pids.size).toBe(2);
    expect(new Set(results.map((r) => r.inputHash)).size).toBe(1);
    expect(pool.status()).toMatchObject({ busy: 0, queued: 0 });
  });

  it("restarts a crashed worker and reloads builds into it", async () => {
    const { pool, events } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const before = pool.workerPids()[0];
    await expectKind(
      pool.request("calc.stats", { handle, profile: "as-saved", mainSkill: "crash" }),
      "worker_crashed",
    );
    const res = await pool.request("calc.stats", { handle, profile: "as-saved" });
    expect(res.stats.FakePid).not.toBe(before);
    expect(events.some((e) => e.type === "worker-exited")).toBe(true);
  });

  it("kills a worker that exceeds the request timeout", async () => {
    const { pool } = await fakePool({ requestTimeoutMs: 300 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    await expectKind(
      pool.request("calc.stats", { handle, profile: "as-saved", mainSkill: "hang" }),
      "timeout",
    );
    const res = await pool.request("calc.stats", { handle, profile: "as-saved" });
    expect(res.stats.FakeLength).toBe(XML.length);
  });

  it("treats protocol violations as a crashed worker", async () => {
    const { pool } = await fakePool();
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    for (const mainSkill of ["garbage", "wrong-id"]) {
      await expectKind(
        pool.request("calc.stats", { handle, profile: "as-saved", mainSkill }),
        "worker_crashed",
      );
    }
    await expectKind(
      pool.request("calc.stats", { handle, profile: "as-saved", mainSkill: "bad-result" }),
      "calc_failed",
    );
    await pool.request("calc.stats", { handle, profile: "as-saved" });
  });

  it("recycles workers after the configured number of requests", async () => {
    const { pool, events } = await fakePool({ recycleAfterRequests: 3 });
    const { handle } = await pool.request("build.load", { format: "xml", payload: XML });
    const pids = new Set<number | undefined>();
    for (let i = 0; i < 7; i++) {
      pids.add((await pool.request("calc.stats", { handle, profile: "as-saved" })).stats.FakePid);
    }
    expect(events.filter((e) => e.type === "worker-recycled").length).toBeGreaterThanOrEqual(2);
    expect(pids.size).toBeGreaterThanOrEqual(2);
  });

  it("fails start when the worker cannot start or speaks another protocol", async () => {
    await expectKind(fakePool({}, { workerEnv: { FAKE_MODE: "fail-start" } }), "worker_crashed");
    await expectKind(fakePool({}, { workerEnv: { FAKE_MODE: "protocol-2" } }), "protocol_mismatch");
  });

  it("fails start when the install is missing", async () => {
    await expectKind(
      fakePool({}, { install: { srcDir: fixture("nowhere"), luajit: process.execPath } }),
      "worker_crashed",
    );
  });

  it("rejects requests after close", async () => {
    const { pool } = await fakePool();
    await pool.close();
    await expectKind(pool.request("meta.version", {}), "worker_crashed");
  });
});
