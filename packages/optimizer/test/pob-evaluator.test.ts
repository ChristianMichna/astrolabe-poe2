import type {
  BuildHandle,
  CalcMethodName,
  CalcParams,
  CalcProfileId,
  CalcResult,
  CalcResultOf,
  PassiveNodeId,
} from "@astrolabe/contracts";
import { describe, expect, it } from "vitest";
import { createPobTreeEvaluator, TreePatchDivergedError } from "../src/index.ts";

const handle = "h-base" as BuildHandle;
const profile = "fixture-profile" as CalcProfileId;
const ids = (...s: string[]): PassiveNodeId[] => s as PassiveNodeId[];

function result(stats: Record<string, number>, calcId: string): CalcResult {
  return {
    calcId,
    pobVersion: "0.0.0",
    dataReleaseId: "fixture+r1",
    calcProfile: profile,
    inputHash: "0".repeat(64),
    computedAt: "2026-01-01T00:00:00Z",
    stats,
    warnings: [],
    unsupportedMods: [],
  } as unknown as CalcResult;
}

class FakePool {
  calls: { method: string; params: unknown }[] = [];
  patchWarnings: string[] = [];
  patchError: unknown;
  nodePowerError: unknown;
  private patched = 0;
  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>> {
    this.calls.push({ method, params });
    const out = this.answer(method, params as never);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out as CalcResultOf<M>);
  }
  private answer(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case "calc.stats":
        return result({ Life: 100, Dps: 50 }, params["handle"] === handle ? "base" : "patched");
      case "calc.evalBatch": {
        const candidates = params["candidates"] as { key: string }[];
        return {
          base: result({ Life: 100, Dps: 50 }, "base"),
          results: candidates.map((c) =>
            c.key === "1"
              ? { key: c.key, ok: false, error: { kind: "calc_failed", detail: "boom" } }
              : { key: c.key, ok: true, calcId: `c${c.key}`, deltas: { Life: 5, Dps: -2 } },
          ),
        };
      }
      case "build.applyPatch":
        if (this.patchError instanceof Error) return this.patchError;
        this.patched += 1;
        return {
          handle: this.patched === 1 ? "h-temp" : `h-temp${String(this.patched)}`,
          warnings: this.patchWarnings,
        };
      case "build.release":
        return {};
      case "calc.nodePower":
        return this.nodePowerError instanceof Error
          ? this.nodePowerError
          : {
              base: result({ Life: 100 }, "base"),
              results: [{ nodeId: "n1", calcId: "x", deltas: { Life: 3 }, pathCost: 2 }],
            };
      default:
        return new Error(`unexpected ${method}`);
    }
  }
}

describe("createPobTreeEvaluator", () => {
  it("turns states into patch ops and adds deltas to the base values", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: ids("a", "b"),
    });
    const out = await evaluator.evaluate(
      [ids("a", "b", "c"), ids("a", "d"), ids("a", "b")],
      ["Life", "Dps"],
    );
    const batch = pool.calls.find((c) => c.method === "calc.evalBatch")?.params as {
      candidates: { key: string; ops: unknown[] }[];
    };
    expect(batch.candidates[0]?.ops).toEqual([{ op: "allocateNodes", nodeIds: ["c"] }]);
    // allocate before deallocating: PoB's DeallocNode drops what hangs only on the removed node,
    // judged by the tree at that moment
    expect(batch.candidates[1]?.ops).toEqual([
      { op: "allocateNodes", nodeIds: ["d"] },
      { op: "deallocateNodes", nodeIds: ["b"] },
    ]);
    expect(out[0]).toEqual({ ok: true, metrics: { Life: 105, Dps: 48 }, calcId: "c0" });
    expect(out[1]).toEqual({ ok: false, error: { kind: "calc_failed", detail: "boom" } });
    // Unchanged state: the loaded build's own result.
    expect(out[2]).toEqual({ ok: true, metrics: { Life: 100, Dps: 50 }, calcId: "base" });
  });

  it("sends the player's overrides with every calculation, and none when there are none", async () => {
    const overrides = { enemyIsBoss: "Uber" };
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: ids("a"),
      overrides,
    });
    await evaluator.evaluate([ids("a", "c"), ids("a")], ["Life"]);
    await evaluator.nodePower?.(ids("a", "b"), ids("n1"), ["Life"]);
    await evaluator.confirm?.(ids("a", "b"), ["Life"]);
    const calcs = pool.calls.filter((c) => c.method.startsWith("calc."));
    expect(calcs.map((c) => c.method).sort()).toEqual([
      "calc.evalBatch",
      "calc.nodePower",
      "calc.stats",
      "calc.stats",
    ]);
    for (const call of calcs) {
      expect((call.params as { overrides?: unknown }).overrides).toEqual(overrides);
    }
    const plainPool = new FakePool();
    await createPobTreeEvaluator({
      pool: plainPool,
      handle,
      profile,
      baseAllocated: ids("a"),
    }).evaluate([ids("a", "c")], ["Life"]);
    expect(JSON.stringify(plainPool.calls)).not.toContain("overrides");
  });

  it("marks a metric PoB does not report as failure", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    const [out] = await evaluator.evaluate([ids("a", "c")], ["Life", "Missing"]);
    expect(out).toMatchObject({ ok: false, error: { kind: "missing_metric" } });
  });

  it("returns undefined node power when the worker lacks the method", async () => {
    const pool = new FakePool();
    pool.nodePowerError = Object.assign(new Error("no"), { kind: "unknown_method" });
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    expect(await evaluator.nodePower?.(ids("a"), undefined, ["Life"])).toBeUndefined();
  });

  it("rethrows other node power errors and releases temporary handles", async () => {
    const pool = new FakePool();
    pool.nodePowerError = Object.assign(new Error("crash"), { kind: "worker_crashed" });
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    await expect(evaluator.nodePower?.(ids("a", "b"), undefined, ["Life"])).rejects.toThrow(
      "crash",
    );
    expect(pool.calls.at(-1)?.method).toBe("build.release");
  });

  it("maps node power results", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    expect(await evaluator.nodePower?.(ids("a"), undefined, ["Life"])).toEqual([
      { nodeId: "n1", deltas: { Life: 3 }, pathCost: 2 },
    ]);
  });

  it("confirmResult throws when PoB reports patch warnings", async () => {
    const pool = new FakePool();
    pool.patchWarnings = ["node not reachable"];
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    await expect(evaluator.confirmResult(ids("a", "b"))).rejects.toBeInstanceOf(
      TreePatchDivergedError,
    );
    expect(pool.calls.at(-1)?.method).toBe("build.release");
  });

  it("confirmResult returns the full result of the patched state", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated: ids("a") });
    const confirmed = await evaluator.confirmResult(ids("a", "b"));
    expect(confirmed.calcId).toBe("patched");
    expect(pool.calls.map((c) => c.method)).toEqual([
      "build.applyPatch",
      "calc.stats",
      "build.release",
    ]);
  });
});

describe("createPobTreeEvaluator with the search's tree as base", () => {
  type Call = { method: string; params: Record<string, unknown> };
  const callsOf = (pool: FakePool): Call[] => pool.calls as Call[];
  const batches = (pool: FakePool): Call[] =>
    callsOf(pool).filter((c) => c.method === "calc.evalBatch");

  it("patches the states from a build of the hinted tree, not from the loaded build", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
    });
    const out = await evaluator.evaluate([ids("a", "b", "c"), ids("a", "b", "d")], ["Life"], {
      base: ids("a", "b"),
    });
    const patch = callsOf(pool).find((c) => c.method === "build.applyPatch");
    expect(patch?.params).toEqual({
      handle,
      ops: [{ op: "allocateNodes", nodeIds: ["a", "b"] }],
    });
    const [batch] = batches(pool);
    expect(batch?.params["handle"]).toBe("h-temp");
    expect(batch?.params["candidates"]).toEqual([
      { key: "0", ops: [{ op: "allocateNodes", nodeIds: ["c"] }] },
      { key: "1", ops: [{ op: "allocateNodes", nodeIds: ["d"] }] },
    ]);
    // the values are still base + delta of that batch
    expect(out[0]).toEqual({ ok: true, metrics: { Life: 105 }, calcId: "c0" });
  });

  it("moves the base along with the hint and releases the build it leaves", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
    });
    await evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a") });
    await evaluator.evaluate([ids("a", "c", "d")], ["Life"], { base: ids("a", "c") });
    const methods = callsOf(pool).map((c) => `${c.method} ${String(c.params["handle"])}`);
    expect(methods).toEqual([
      `build.applyPatch ${handle}`,
      "calc.evalBatch h-temp",
      // the second base is a patch of the first one: only the new node is allocated
      "build.applyPatch h-temp",
      "build.release h-temp",
      "calc.evalBatch h-temp2",
    ]);
    expect(callsOf(pool)[2]?.params["ops"]).toEqual([{ op: "allocateNodes", nodeIds: ["c"] }]);
  });

  it("answers the hinted tree itself from its build's own result", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
    });
    const [out] = await evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a", "b") });
    expect(out).toEqual({ ok: true, metrics: { Life: 100 }, calcId: "patched" });
    expect(batches(pool)).toEqual([]);
  });

  it("close releases the intermediate build; later states start from the loaded build", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
    });
    await evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a") });
    await evaluator.close?.();
    expect(callsOf(pool).at(-1)).toEqual({ method: "build.release", params: { handle: "h-temp" } });
    await evaluator.evaluate([ids("a", "b")], ["Life"]);
    expect(batches(pool).at(-1)?.params["handle"]).toBe(handle);
    // closing twice does nothing
    const count = pool.calls.length;
    await evaluator.close?.();
    expect(pool.calls.length).toBe(count);
  });

  it("goes back to the loaded build when the hint is its tree", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: ids("a"),
      rebaseMinNodes: 1,
    });
    await evaluator.evaluate([ids("a", "b", "c")], ["Life"], { base: ids("a", "b") });
    await evaluator.evaluate([ids("a", "c")], ["Life"], { base: ids("a") });
    expect(callsOf(pool).filter((c) => c.method === "build.applyPatch")).toHaveLength(1);
    expect(batches(pool).at(-1)?.params["handle"]).toBe(handle);
    expect(callsOf(pool).some((c) => c.method === "build.release")).toBe(true);
  });

  it("keeps the current build when the difference is below rebaseMinNodes", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 3,
    });
    await evaluator.evaluate([ids("a", "b", "c")], ["Life"], { base: ids("a", "b") });
    expect(callsOf(pool).some((c) => c.method === "build.applyPatch")).toBe(false);
    expect(batches(pool)[0]?.params["candidates"]).toEqual([
      { key: "0", ops: [{ op: "allocateNodes", nodeIds: ["a", "b", "c"] }] },
    ]);
  });

  it("patches from the current build and reports it when the request for the tree fails", async () => {
    const pool = new FakePool();
    pool.patchError = new Error("invalid_params");
    const reported: unknown[] = [];
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
      onRebaseFailed: (e) => reported.push(e),
    });
    await evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a") });
    // a second hint is not tried again: the failure would repeat for every batch
    await evaluator.evaluate([ids("a", "b", "c")], ["Life"], { base: ids("a", "b") });
    expect(callsOf(pool).filter((c) => c.method === "build.applyPatch")).toHaveLength(1);
    expect(batches(pool).map((b) => b.params["handle"])).toEqual([handle, handle]);
    expect(reported).toEqual([pool.patchError]);
    // after close the next search tries again
    await evaluator.close?.();
    pool.patchError = undefined;
    await evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a") });
    expect(batches(pool).at(-1)?.params["handle"]).toBe("h-temp");
  });

  it("fails when PoB builds another tree than the hinted one", async () => {
    const pool = new FakePool();
    pool.patchWarnings = ["Path of Building's passive tree differs from the patch"];
    const reported: unknown[] = [];
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: 1,
      onRebaseFailed: (e) => reported.push(e),
    });
    await expect(
      evaluator.evaluate([ids("a", "b")], ["Life"], { base: ids("a") }),
    ).rejects.toBeInstanceOf(TreePatchDivergedError);
    // the build PoB made is released, nothing was measured on it
    expect(callsOf(pool).at(-1)).toEqual({ method: "build.release", params: { handle: "h-temp" } });
    expect(batches(pool)).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("orders the move to a new base as allocate, then deallocate", async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: ids("a", "r"),
      rebaseMinNodes: 1,
    });
    await evaluator.evaluate([ids("a", "x")], ["Life"], { base: ids("a", "x") });
    expect(callsOf(pool).find((c) => c.method === "build.applyPatch")?.params["ops"]).toEqual([
      { op: "allocateNodes", nodeIds: ["x"] },
      { op: "deallocateNodes", nodeIds: ["r"] },
    ]);
  });

  it('never builds a tree of its own with rebaseMinNodes "off"', async () => {
    const pool = new FakePool();
    const evaluator = createPobTreeEvaluator({
      pool,
      handle,
      profile,
      baseAllocated: [],
      rebaseMinNodes: "off",
    });
    await evaluator.evaluate([ids("a", "b", "c", "d", "e")], ["Life"], {
      base: ids("a", "b", "c", "d"),
    });
    expect(callsOf(pool).some((c) => c.method === "build.applyPatch")).toBe(false);
  });
});
