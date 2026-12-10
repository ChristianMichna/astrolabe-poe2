import {
  CharacterClassId,
  type BuildHandle,
  type CalcResult,
  type PatchOp,
} from "@astrolabe/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import type { PoolEvent } from "../src/index.ts";
import { golden, havePob, readBuild, startPobPool } from "./pob-setup.ts";

/*
 * build.applyPatch against the real PoB. Every id used here (node ids, gem
 * ids, slot names, item texts) is read from the golden build files, never
 * written from memory. Tests compare PoB results with each other, not with
 * hand-written numbers.
 */

const FIXTURE = "pr2-synthetic-fixture";

describe.skipIf(!havePob)("tree candidates on the fast path with a real build", () => {
  /** Same batch on a pool with and a pool without the fast path; every stat must be equal. */
  it("equals the full path for weapon sets, attribute nodes and a profile with config", async () => {
    const xml = await golden("pobb-ljOBlCON5WGB");
    const set1 = /<WeaponSet1 nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? [];
    const set2 = /<WeaponSet2 nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? [];
    const main = /<Spec [^>]*nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? [];
    expect(set1.length).toBeGreaterThan(3);
    expect(set2.length).toBeGreaterThan(3);
    const events: PoolEvent[] = [];
    const fast = await startPobPool(2, (e) => events.push(e));
    const slow = await startPobPool(2, undefined, { fastTreeEval: false });
    try {
      const run = async (pool: CalcPool) => {
        const handle = (await pool.request("build.load", { format: "xml", payload: xml })).handle;
        const probe = await pool.request("calc.stats", { handle, profile: "test-override" });
        const metrics = Object.keys(probe.stats);
        const dealloc = (nodeIds: string[]) => ({
          op: "deallocateNodes" as const,
          nodeIds: nodeIds as never,
        });
        const alloc = (nodeIds: string[], weaponSet?: number) => ({
          op: "allocateNodes" as const,
          nodeIds: nodeIds as never,
          ...(weaponSet === undefined ? {} : { weaponSet }),
        });
        const res = await pool.request("calc.evalBatch", {
          handle,
          profile: "test-override",
          metrics,
          candidates: [
            { key: "main-off", ops: [dealloc(main.slice(-1))] },
            { key: "ws1-off", ops: [dealloc(set1.slice(-1))] },
            { key: "ws2-off", ops: [dealloc(set2.slice(-1))] },
            { key: "ws1-off-on", ops: [dealloc(set1.slice(-2)), alloc(set1.slice(-2), 1)] },
            { key: "ws2-off-on", ops: [dealloc(set2.slice(-2)), alloc(set2.slice(-2), 2)] },
            { key: "main-off-on", ops: [dealloc(main.slice(0, 1)), alloc(main.slice(0, 1))] },
          ] as never,
        });
        // a patch afterwards must give the state a fresh worker gives
        const patched = await pool.request("build.applyPatch", {
          handle,
          ops: [dealloc(main.slice(-1))] as never,
        });
        const after = await pool.request("calc.stats", {
          handle: patched.handle,
          profile: "test-override",
        });
        return { res, after };
      };
      const a = await run(fast);
      const b = await run(slow);
      expect(a.res.results.map((r) => r.key)).toEqual(b.res.results.map((r) => r.key));
      for (const [i, r] of a.res.results.entries()) {
        const other = b.res.results[i];
        expect(r.ok, r.key).toBe(other?.ok);
        if (r.ok && other?.ok) expect(r.deltas, r.key).toEqual(other.deltas);
      }
      expect(a.res.base.stats).toEqual(b.res.base.stats);
      expect(a.after.stats).toEqual(b.after.stats);
      expect(events.filter((e) => e.type === "tree-drift" || e.type === "tree-fallback")).toEqual(
        [],
      );
      // On one worker, a patch before and after a fast batch is the same state (same saved XML).
      const single = await startPobPool(1);
      try {
        const handle = (await single.request("build.load", { format: "xml", payload: xml })).handle;
        const ops = [{ op: "deallocateNodes" as const, nodeIds: main.slice(-1) as never }];
        const patchHash = async (): Promise<string> => {
          const patched = await single.request("build.applyPatch", { handle, ops });
          return (
            await single.request("calc.stats", { handle: patched.handle, profile: "as-saved" })
          ).inputHash;
        };
        const before = await patchHash();
        await single.request("calc.evalBatch", {
          handle,
          profile: "as-saved",
          metrics: ["Life"],
          candidates: [
            { key: "x", ops: [{ op: "deallocateNodes", nodeIds: set1.slice(-1) as never }] },
          ],
        });
        expect(await patchHash()).toBe(before);
      } finally {
        await single.close();
      }
    } finally {
      await fast.close();
      await slow.close();
    }
  }, 300_000);
});

describe.skipIf(!havePob)("a path of several passives in one patch", () => {
  /*
   * PoB allocates a path of nodes with one AllocNode call (one tree rebuild) when the nodes are
   * exactly its own path to the last one. The result must be the state of allocating them one by
   * one: same nodes in the saved build, same numbers in every stat.
   */
  it("gives the state of allocating the nodes one by one", async () => {
    const xml = await golden("pobb-ljOBlCON5WGB");
    const main = readBuild(xml).nodes;
    const events: PoolEvent[] = [];
    const pool = await startPobPool(1, (e) => events.push(e));
    try {
      const handle = (await pool.request("build.load", { format: "xml", payload: xml })).handle;
      const metrics = Object.keys(
        (await pool.request("calc.stats", { handle, profile: "as-saved" })).stats,
      );
      const exportedNodes = async (h: BuildHandle): Promise<string[]> =>
        readBuild((await pool.request("build.export", { handle: h, format: "xml" })).payload)
          .nodes.slice()
          .sort();
      const dealloc = (ids: string[]): PatchOp => ({
        op: "deallocateNodes",
        nodeIds: ids as never,
      });
      const alloc = (ids: string[]): PatchOp => ({ op: "allocateNodes", nodeIds: ids as never });
      const batch = async (candidates: { key: string; ops: PatchOp[] }[]) => {
        const before = events.length;
        const res = await pool.request("calc.evalBatch", {
          handle,
          profile: "as-saved",
          metrics,
          candidates,
        });
        const timed = events
          .slice(before)
          .filter(
            (e): e is Extract<PoolEvent, { type: "batch-timed" }> => e.type === "batch-timed",
          );
        return { res, pathsAtOnce: timed.reduce((n, e) => n + e.pathsAtOnce, 0) };
      };
      const permutations = (list: string[]): string[][] =>
        list.length <= 1
          ? [list]
          : list.flatMap((x, i) =>
              permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]),
            );
      let checked = 0;
      for (const root of main) {
        if (checked >= 2) break;
        // the nodes that hang on `root`: deallocating it removes them all
        const without = await pool.request("build.applyPatch", { handle, ops: [dealloc([root])] });
        const left = new Set(await exportedNodes(without.handle));
        await pool.request("build.release", { handle: without.handle });
        const hanging = main.filter((n) => !left.has(n));
        if (hanging.length < 2 || hanging.length > 4) continue;
        const rest = hanging.filter((n) => n !== root);
        // one patch with the farthest node last: try each as last, keep those PoB takes as one path
        for (const last of rest) {
          const order = [root, ...rest.filter((n) => n !== last), last];
          const atOnce = await batch([{ key: "at-once", ops: [dealloc([root]), alloc(order)] }]);
          if (atOnce.pathsAtOnce === 0) continue;
          const [one] = atOnce.res.results;
          expect(one?.ok).toBe(true);
          // node by node in every order that starts at the root: one of them is the same state
          const orders = permutations(rest).map((p) => [root, ...p]);
          const byNode = await batch(
            orders.map((o, i) => ({
              key: `by-node-${String(i)}`,
              ops: [dealloc([root]), ...o.map((n) => alloc([n]))],
            })),
          );
          expect(byNode.pathsAtOnce).toBe(0);
          const patched = await pool.request("build.applyPatch", {
            handle,
            ops: [dealloc([root]), alloc(order)],
          });
          const atOnceNodes = await exportedNodes(patched.handle);
          await pool.request("build.release", { handle: patched.handle });
          const same = byNode.res.results.filter(
            (r) => r.ok && one?.ok && metrics.every((m) => r.deltas[m] === one.deltas[m]),
          );
          expect(same.length, `root ${root}, order ${order.join(",")}`).toBeGreaterThan(0);
          for (const r of same) {
            const o = orders[Number(r.key.slice("by-node-".length))] ?? [];
            const seq = await pool.request("build.applyPatch", {
              handle,
              ops: [dealloc([root]), ...o.map((n) => alloc([n]))],
            });
            expect(await exportedNodes(seq.handle)).toEqual(atOnceNodes);
            await pool.request("build.release", { handle: seq.handle });
          }
          checked += 1;
          break;
        }
      }
      // the golden build has such paths; a test that checks none proves nothing
      expect(checked).toBeGreaterThan(0);

      // A chain of hanging nodes, listed far end first, and a far node alone.
      let chain: { root: string; hanging: string[] } | undefined;
      for (const root of main) {
        const without = await pool.request("build.applyPatch", { handle, ops: [dealloc([root])] });
        const left = new Set(await exportedNodes(without.handle));
        await pool.request("build.release", { handle: without.handle });
        const hanging = main.filter((n) => !left.has(n));
        if (hanging.length >= 3) {
          chain = { root, hanging };
          break;
        }
      }
      expect(chain).toBeDefined();
      if (chain === undefined) return;
      const all = [...main].sort();
      // every order of the same nodes gives exactly these nodes, without a warning
      const reversed = await pool.request("build.applyPatch", {
        handle,
        ops: [dealloc([chain.root]), alloc([...chain.hanging].reverse())],
      });
      expect(reversed.warnings).toEqual([]);
      expect(await exportedNodes(reversed.handle)).toEqual(all);
      await pool.request("build.release", { handle: reversed.handle });
      // a node that does not hang on the tree through the patch gets PoB's own path: a warning,
      // and as a candidate no numbers (they would belong to a bigger tree)
      const lone = chain.hanging.filter((n) => n !== chain.root);
      const far: PatchOp[] = [dealloc([chain.root]), alloc(lone)];
      const farPatch = await pool.request("build.applyPatch", { handle, ops: far });
      expect(farPatch.warnings.join(" ")).toMatch(/differs from the patch/);
      await pool.request("build.release", { handle: farPatch.handle });
      // a deallocation that drops a node the patch allocates is caught the same way
      const dropped: PatchOp[] = [alloc(lone.slice(-1)), dealloc([chain.root])];
      const droppedPatch = await pool.request("build.applyPatch", { handle, ops: dropped });
      expect(droppedPatch.warnings.join(" ")).toMatch(/differs from the patch/);
      await pool.request("build.release", { handle: droppedPatch.handle });
      // documented: deallocating a node drops what hangs on it; nothing asked for it to stay
      const plain: PatchOp[] = [dealloc([chain.root])];
      for (const fastTreeEval of [true, false]) {
        const other = fastTreeEval ? pool : await startPobPool(1, undefined, { fastTreeEval });
        try {
          const h = fastTreeEval
            ? handle
            : (await other.request("build.load", { format: "xml", payload: xml })).handle;
          const res = await other.request("calc.evalBatch", {
            handle: h,
            profile: "as-saved",
            metrics: ["Life"],
            candidates: [
              { key: "far", ops: far },
              { key: "dropped", ops: dropped },
              { key: "plain", ops: plain },
            ],
          });
          for (const r of res.results) {
            if (r.key === "plain") {
              expect(r.ok, `plain fast=${String(fastTreeEval)}`).toBe(true);
            } else {
              expect(r.ok, `${r.key} fast=${String(fastTreeEval)}`).toBe(false);
              if (!r.ok) expect(r.error.detail ?? "").toMatch(/differs from the patch/);
            }
          }
        } finally {
          if (!fastTreeEval) await other.close();
        }
      }
    } finally {
      await pool.close();
    }
  }, 600_000);
});

describe.skipIf(!havePob)("build.applyPatch with headless Path of Building", () => {
  let pool: CalcPool;
  const events: PoolEvent[] = [];
  let xml: string;
  let base: BuildHandle;
  let baseResult: CalcResult;
  const facts = {
    nodes: [] as string[],
    gemId: "",
    slots: [] as { name: string; itemText: string }[],
  };

  const stats = (
    handle: BuildHandle,
    profile = "as-saved",
    mainSkill?: string,
  ): Promise<CalcResult> =>
    pool.request("calc.stats", { handle, profile, ...(mainSkill ? { mainSkill } : {}) });
  const patch = (ops: PatchOp[], handle = base) =>
    pool.request("build.applyPatch", { handle, ops });
  const ops = (o: unknown[]): PatchOp[] => o as PatchOp[];
  /** The numbers of a state must not depend on whether PoB holds it in memory or loaded it from its XML. */
  const expectRoundTrip = async (handle: BuildHandle): Promise<void> => {
    const inMemory = await stats(handle);
    const exported = await pool.request("build.export", { handle, format: "xml" });
    const reloaded = await pool.request("build.load", { format: "xml", payload: exported.payload });
    const again = await stats(reloaded.handle);
    expect(again.stats).toEqual(inMemory.stats);
    expect(again.calcId).toBe(inMemory.calcId);
    await pool.request("build.release", { handle: reloaded.handle });
  };

  beforeAll(async () => {
    pool = await startPobPool(2, (e) => events.push(e));
    xml = await golden(FIXTURE);
    Object.assign(facts, readBuild(xml));
    expect(facts.nodes.length).toBeGreaterThan(2);
    expect(facts.gemId).not.toBe("");
    expect(facts.slots.length).toBeGreaterThan(0);
    base = (await pool.request("build.load", { format: "xml", payload: xml })).handle;
    baseResult = await stats(base);
  });

  afterAll(async () => {
    await pool.close();
  });

  it("reports an attribute requirement as zero when nothing asks for the attribute", () => {
    // PoB sets ReqStr/ReqDex/ReqInt only above zero; the worker reads its "<name>String" marker.
    for (const key of ["Str", "Dex", "Int", "ReqStr", "ReqDex", "ReqInt"]) {
      expect(baseResult.stats[key]).toBeTypeOf("number");
    }
  });

  it("returns a new state and leaves the original untouched", async () => {
    const { handle } = await patch(ops([{ op: "setConfig", key: "enemyIsBoss", value: "None" }]));
    expect(handle).not.toBe(base);
    const patched = await stats(handle);
    expect(patched.inputHash).not.toBe(baseResult.inputHash);
    // same PoB option as the test-override profile, applied into the build instead
    const viaProfile = await stats(base, "test-override");
    expect(patched.stats).toEqual(viaProfile.stats);
    expect((await stats(base)).stats).toEqual(baseResult.stats);
  });

  it("gives the same numbers in memory, after export and reload, and on every worker", async () => {
    const { handle } = await patch(ops([{ op: "setLevel", level: 61 }]));
    const inMemory = await stats(handle);
    expect(inMemory.stats.Life).not.toBe(baseResult.stats.Life);
    const exported = await pool.request("build.export", { handle, format: "xml" });
    expect(exported.payload).toMatch(/level="61"/);
    const reloaded = await pool.request("build.load", { format: "xml", payload: exported.payload });
    const again = await stats(reloaded.handle);
    expect(again.stats).toEqual(inMemory.stats);
    expect(again.calcId).toBe(inMemory.calcId);
    const spread = await Promise.all(Array.from({ length: 6 }, () => stats(handle)));
    expect(new Set(spread.map((r) => r.calcId))).toEqual(new Set([inMemory.calcId]));
  });

  it("deallocates and reallocates passives", async () => {
    const last = facts.nodes[facts.nodes.length - 1] ?? "";
    const without = await patch(ops([{ op: "deallocateNodes", nodeIds: [last] }]));
    const exportedWithout = (
      await pool.request("build.export", { handle: without.handle, format: "xml" })
    ).payload;
    const nodesWithout = readBuild(exportedWithout).nodes;
    expect(nodesWithout.length).toBeLessThan(facts.nodes.length);
    expect(nodesWithout).not.toContain(last);

    const back = await patch(ops([{ op: "allocateNodes", nodeIds: facts.nodes }]), without.handle);
    const exportedBack = (
      await pool.request("build.export", { handle: back.handle, format: "xml" })
    ).payload;
    expect(new Set(readBuild(exportedBack).nodes)).toEqual(new Set(facts.nodes));
    expect((await stats(back.handle)).stats).toEqual(baseResult.stats);
  });

  it("removes and re-equips an item from its item text", async () => {
    const slot = facts.slots[0];
    if (!slot) throw new Error("fixture has no equipped item");
    const removed = await patch(ops([{ op: "removeItem", slot: slot.name }]));
    expect((await stats(removed.handle)).stats).not.toEqual(baseResult.stats);
    const back = await patch(
      ops([{ op: "setItem", slot: slot.name, itemText: slot.itemText }]),
      removed.handle,
    );
    expect((await stats(back.handle)).stats).toEqual(baseResult.stats);
  });

  it("adds a skill group that can be picked as main skill", async () => {
    const { handle } = await patch(
      ops([
        {
          op: "setSkill",
          groupKey: "astrolabe-test",
          gemId: facts.gemId,
          level: 1,
          quality: 0,
          supports: [],
        },
      ]),
    );
    const res = await stats(handle, "as-saved", "astrolabe-test");
    expect(res.mainSkill).toBe("astrolabe-test");
    expect(res.stats.CombinedDPS).toBeGreaterThan(0);
    expect(res.stats.CombinedDPS).not.toBe(baseResult.stats.CombinedDPS);
    const removed = await patch(ops([{ op: "removeSkill", groupKey: "astrolabe-test" }]), handle);
    expect((await stats(removed.handle)).stats).toEqual(baseResult.stats);
  });

  it("finds a support gem by its gameId, not by PoB's table key", async () => {
    // PoB keys this support gem "…/SkillGemColdMasterySupport"; the catalog names it by gameId.
    const { handle } = await patch(
      ops([
        {
          op: "setSkill",
          groupKey: "astrolabe-test",
          gemId: facts.gemId,
          level: 1,
          quality: 0,
          supports: [{ gemId: "Metadata/Items/Gems/SupportGemColdMastery", level: 1, quality: 0 }],
        },
      ]),
    );
    expect((await stats(handle, "as-saved", "astrolabe-test")).stats.CombinedDPS).toBeGreaterThan(
      0,
    );
  });

  it("sets class and ascendancy by their catalog ids", async () => {
    const other = await golden("pobb-ljOBlCON5WGB");
    const classId = /<Build [^>]*className="([^"]+)"/.exec(other)?.[1] ?? "";
    const ascendancyId = /<Spec [^>]*ascendancyInternalId="([^"]+)"/.exec(other)?.[1] ?? "";
    expect(classId && ascendancyId).toBeTruthy();
    const { handle } = await pool.request("build.load", { format: "xml", payload: other });
    const before = await stats(handle);
    // the build's own class and ascendancy: a no-op that must not change a number
    const same = await patch(
      ops([
        { op: "setClass", classId },
        { op: "setAscendancy", ascendancyId },
      ]),
      handle,
    );
    expect((await stats(same.handle)).stats).toEqual(before.stats);
    // the fixture has no ascendancy yet; this one belongs to another class
    await expect(patch(ops([{ op: "setAscendancy", ascendancyId }]))).rejects.toMatchObject({
      kind: "invalid_params",
    });
  });

  it("gives the same numbers in memory and after reload for every kind of op", async () => {
    const last = facts.nodes[facts.nodes.length - 1] ?? "";
    const slot = facts.slots[0];
    if (!slot) throw new Error("fixture has no equipped item");
    const variants: unknown[][] = [
      [{ op: "setConfig", key: "enemyIsBoss", value: "None" }],
      [{ op: "deallocateNodes", nodeIds: [last] }],
      [
        { op: "deallocateNodes", nodeIds: [last] },
        { op: "allocateNodes", nodeIds: [last], weaponSet: 1 },
      ],
      [{ op: "removeItem", slot: slot.name }],
      [
        {
          op: "setSkill",
          groupKey: "astrolabe-test",
          gemId: facts.gemId,
          level: 1,
          quality: 0,
          supports: [],
        },
      ],
    ];
    for (const o of variants) {
      const { handle } = await patch(ops(o));
      await expectRoundTrip(handle);
    }
  });

  it("accepts weaponSet 0 as the shared tree", async () => {
    const last = facts.nodes[facts.nodes.length - 1] ?? "";
    const without = await patch(ops([{ op: "deallocateNodes", nodeIds: [last] }]));
    // the same ops as without weaponSet, so the result must be the same state
    const plain = await patch(ops([{ op: "allocateNodes", nodeIds: facts.nodes }]), without.handle);
    const zero = await patch(
      ops([{ op: "allocateNodes", nodeIds: facts.nodes, weaponSet: 0 }]),
      without.handle,
    );
    expect((await stats(zero.handle)).calcId).toBe((await stats(plain.handle)).calcId);
  });

  it("keeps profile and main skill out of the patched build", async () => {
    // run a profile and a main skill on the base first; the patch must not carry them
    const viaProfile = await stats(base, "test-override", baseResult.mainSkill ?? undefined);
    expect(viaProfile.stats).not.toEqual(baseResult.stats);
    const { handle } = await patch(ops([{ op: "setLevel", level: 61 }]));
    const plain = await patch(ops([{ op: "setLevel", level: 61 }]), base);
    expect((await stats(handle)).stats).toEqual((await stats(plain.handle)).stats);
    expect((await stats(handle)).calcProfile).toBe("as-saved");
  });

  it("evaluates candidates as deltas against the base, equal to separate calculations", async () => {
    const metrics = ["Life", "CombinedDPS"];
    const res = await pool.request("calc.evalBatch", {
      handle: base,
      profile: "as-saved",
      metrics,
      candidates: [
        { key: "level", ops: ops([{ op: "setLevel", level: 61 }]) },
        { key: "broken", ops: ops([{ op: "setClass", classId: "astrolabe-no-such-class" }]) },
      ],
    });
    expect(res.base.calcId).toBe(baseResult.calcId);
    const [level, broken] = res.results;
    const direct = await stats((await patch(ops([{ op: "setLevel", level: 61 }]))).handle);
    expect(level?.ok).toBe(true);
    if (level?.ok) {
      expect(level.calcId).toBe(direct.calcId);
      for (const m of metrics) {
        expect(level.deltas[m]).toBe((direct.stats[m] ?? NaN) - (baseResult.stats[m] ?? NaN));
      }
    }
    expect(broken).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
  });

  it("values tree candidates in the live build exactly like separate states, in every stat", async () => {
    // Every numeric stat of the base is asked for, so any difference between the fast path
    // (apply, read, restore the tree) and the full path (patch, save, reload) shows up.
    const metrics = Object.keys(baseResult.stats);
    const mine = facts.nodes.slice(-6);
    const candidates = [
      ...mine.map((n) => ({
        key: `off-${n}`,
        ops: ops([{ op: "deallocateNodes", nodeIds: [n] }]),
      })),
      {
        key: "off-two",
        ops: ops([{ op: "deallocateNodes", nodeIds: mine.slice(-2) }]),
      },
      {
        key: "off-on",
        ops: ops([
          { op: "deallocateNodes", nodeIds: [mine[0]] },
          { op: "allocateNodes", nodeIds: [mine[0]] },
        ]),
      },
      { key: "not-in-tree", ops: ops([{ op: "allocateNodes", nodeIds: ["999999999"] }]) },
    ];
    const before = events.length;
    const res = await pool.request("calc.evalBatch", {
      handle: base,
      profile: "as-saved",
      metrics,
      candidates,
    });
    expect(res.results.map((r) => r.key)).toEqual(candidates.map((c) => c.key));
    for (const [i, r] of res.results.entries()) {
      const candidate = candidates[i];
      if (candidate === undefined) continue;
      if (candidate.key === "not-in-tree") {
        expect(r.ok).toBe(false);
        continue;
      }
      expect(r.ok, candidate.key).toBe(true);
      if (!r.ok) continue;
      const direct = await stats((await patch(candidate.ops)).handle);
      for (const m of metrics) {
        expect(r.deltas[m], `${candidate.key} ${m}`).toBe(
          (direct.stats[m] ?? Number.NaN) - (baseResult.stats[m] ?? Number.NaN),
        );
      }
    }
    // the base is as it was, and the tree restored exactly every time
    expect((await stats(base)).stats).toEqual(baseResult.stats);
    expect(events.slice(before).filter((e) => e.type === "tree-drift")).toEqual([]);
  });

  it("values a reachable passive like a separate allocation", async () => {
    const last = facts.nodes[facts.nodes.length - 1] ?? "";
    const without = (await patch(ops([{ op: "deallocateNodes", nodeIds: [last] }]))).handle;
    const metrics = ["Life", "CombinedDPS"];
    const power = await pool.request("calc.nodePower", {
      handle: without,
      profile: "as-saved",
      metrics,
      candidates: [last as never],
    });
    const [entry] = power.results;
    const direct = await stats(
      (await patch(ops([{ op: "allocateNodes", nodeIds: [last] }]), without)).handle,
    );
    const before = await stats(without);
    expect(power.results).toHaveLength(1);
    expect(entry?.nodeId).toBe(last);
    expect(entry?.pathCost).toBe(1);
    // The candidate calcId only identifies the candidate (contract note); the numbers are what counts.
    expect(entry?.calcId).toMatch(/^calc-/);
    for (const m of metrics) {
      expect(entry?.deltas[m]).toBe((direct.stats[m] ?? NaN) - (before.stats[m] ?? NaN));
    }
    // an allocated passive is not a candidate
    await expect(
      pool.request("calc.nodePower", {
        handle: base,
        profile: "as-saved",
        metrics,
        candidates: [last as never],
      }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
  });

  it("reports the path cost PoB would allocate for a passive far from the tree", async () => {
    // removing an early node drops everything behind it; the node then needs a longer path
    const early = facts.nodes[Math.min(3, facts.nodes.length - 1)] ?? "";
    const without = (await patch(ops([{ op: "deallocateNodes", nodeIds: [early] }]))).handle;
    const count = async (handle: BuildHandle): Promise<number> =>
      readBuild((await pool.request("build.export", { handle, format: "xml" })).payload).nodes
        .length;
    const power = await pool.request("calc.nodePower", {
      handle: without,
      profile: "as-saved",
      metrics: ["Life"],
      candidates: [early as never],
    });
    const after = (await patch(ops([{ op: "allocateNodes", nodeIds: [early] }]), without)).handle;
    expect(power.results[0]?.pathCost).toBe((await count(after)) - (await count(without)));
  });

  it("values a passive whose path is several nodes long", async () => {
    // Dropping the last nodes of the tree leaves some of them behind a path of several. PoB's
    // AllocNode adds that path, and the patch check must not reject it as passives not asked for.
    const tail = facts.nodes.slice(-8);
    const without = (await patch(ops([{ op: "deallocateNodes", nodeIds: tail }]))).handle;
    const kept = new Set(
      readBuild((await pool.request("build.export", { handle: without, format: "xml" })).payload)
        .nodes,
    );
    // Each dropped node on its own (one that cannot be connected any more is refused, not valued).
    const costs: { nodeId: string; pathCost: number }[] = [];
    for (const n of tail.filter((x) => !kept.has(x))) {
      const r = await pool
        .request("calc.nodePower", {
          handle: without,
          profile: "as-saved",
          metrics: ["Life"],
          candidates: [n as never],
        })
        .catch(() => undefined);
      if (r?.results[0] !== undefined) costs.push(r.results[0]);
    }
    // the dropped node that needs the longest path
    const last = [...costs].sort((a, b) => b.pathCost - a.pathCost)[0]?.nodeId ?? "";
    const power = await pool.request("calc.nodePower", {
      handle: without,
      profile: "as-saved",
      metrics: ["Life"],
      candidates: [last as never],
    });
    expect(power.results[0]?.nodeId).toBe(last);
    expect(power.results[0]?.pathCost).toBeGreaterThan(1);
    expect(Number.isFinite(power.results[0]?.deltas.Life)).toBe(true);
  });

  it("creates a fresh build of a class that loads and exports unchanged", async () => {
    const other = await golden("pobb-ljOBlCON5WGB");
    const classId = /<Build [^>]*className="([^"]+)"/.exec(other)?.[1] ?? "";
    expect(classId).not.toBe("");
    const template = await pool.baseBuild(CharacterClassId.parse(classId));
    expect(template.payload).toMatch(/<Build [^>]*level="1"/);
    expect(template.payload).toContain(`className="${classId}"`);
    // PoB allocates only the class start itself; no items; level pinned
    const fresh = readBuild(template.payload);
    expect(fresh.nodes.filter((n) => n !== "")).toHaveLength(1);
    expect(fresh.slots).toEqual([]);
    expect(template.payload).toMatch(/characterLevelAutoMode="false"/);
    const { handle } = await pool.request("build.load", template);
    expect((await pool.request("build.export", { handle, format: "xml" })).payload).toBe(
      template.payload,
    );
    await expect(
      pool.baseBuild(CharacterClassId.parse("astrolabe-no-such-class")),
    ).rejects.toMatchObject({
      kind: "invalid_params",
    });
  });

  it("keeps a fresh build at level 1 when passives are allocated", async () => {
    const classId = /<Build [^>]*className="([^"]+)"/.exec(xml)?.[1] ?? "";
    const template = await pool.baseBuild(CharacterClassId.parse(classId));
    const { handle } = await pool.request("build.load", template);
    const grown = await patch(ops([{ op: "allocateNodes", nodeIds: facts.nodes }]), handle);
    const exported = (await pool.request("build.export", { handle: grown.handle, format: "xml" }))
      .payload;
    expect(readBuild(exported).nodes.length).toBeGreaterThan(2);
    expect(exported).toMatch(/<Build [^>]*level="1"/);
  });

  it("rejects bad ops with the op index and leaves no half-patched state", async () => {
    const bad: [unknown[], RegExp][] = [
      [
        [
          { op: "setLevel", level: 70 },
          { op: "allocateNodes", nodeIds: ["999999999"] },
        ],
        /op 2 \(allocateNodes\)/,
      ],
      [[{ op: "setClass", classId: "astrolabe-no-such-class" }], /op 1 \(setClass\)/],
      [[{ op: "setAscendancy", ascendancyId: "astrolabe-no-such-ascendancy" }], /op 1/],
      [
        [
          {
            op: "setSkill",
            groupKey: "x",
            gemId: "astrolabe/no-such-gem",
            level: 1,
            quality: 0,
            supports: [],
          },
        ],
        /op 1/,
      ],
      [[{ op: "removeSkill", groupKey: "astrolabe-no-such-group" }], /op 1/],
      [[{ op: "setItem", slot: "astrolabe-no-such-slot", itemText: "x" }], /op 1/],
      [[{ op: "allocateNodes", nodeIds: [facts.nodes[0] ?? ""], weaponSet: 7 }], /op 1/],
      [[{ op: "setLevel", level: 101 }], /op 1/],
      [
        [
          {
            op: "setSkill",
            groupKey: "x",
            gemId: facts.gemId,
            level: 1,
            quality: 0,
            supports: [],
            weaponSet: 1,
          },
        ],
        /op 1/,
      ],
      [[{ op: "setItem", slot: facts.slots[0]?.name ?? "", itemText: "not an item" }], /op 1/],
      [[{ op: "setConfig", key: "astrolabeNoSuchOption", value: true }], /op 1/],
      [[{ op: "setConfig", key: "enemyIsBoss", value: "astrolabe-no-such-value" }], /op 1/],
    ];
    for (const [o, detail] of bad) {
      await expect(patch(ops(o))).rejects.toMatchObject({
        kind: "invalid_params",
        detail: expect.stringMatching(detail),
      });
    }
    expect((await stats(base)).stats).toEqual(baseResult.stats);
  });
});

describe.skipIf(!havePob)("the stat set PoB calculates for a skill", () => {
  let pool: CalcPool;

  beforeAll(async () => {
    pool = await startPobPool(1);
  });

  afterAll(async () => {
    await pool.close();
  });

  /** The main group of a golden build as a setSkill op: gems, levels and qualities from the XML. */
  function mainGroupOp(xml: string): PatchOp & { op: "setSkill" } {
    const group = /<Skill [^>]*label="([^"]+)"[^>]*>([\s\S]*?)<\/Skill>/.exec(xml);
    const gems = [...(group?.[2] ?? "").matchAll(/<Gem ([^>]*)\/>/g)].map((m) => {
      const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(m[1] ?? "")?.[1];
      return {
        gemId: attr("gemId") as never,
        level: Number(attr("level")),
        quality: Number(attr("quality")),
      };
    });
    const [main, ...supports] = gems;
    if (!group?.[1] || !main) throw new Error("golden build has no skill group");
    return { op: "setSkill", groupKey: group[1], ...main, supports };
  }

  it("calculates the chosen stat set, keeps it through export and refuses one the skill lacks", async () => {
    // A golden build whose main skill PoB lists with two stat sets (read from the build, not memory).
    const xml = await golden("guide-lightning-arrow-endgame-mapping");
    const op = mainGroupOp(xml);
    const { handle: base } = await pool.request("build.load", { format: "xml", payload: xml });
    const stats = (handle: BuildHandle) =>
      pool.request("calc.stats", { handle, profile: "as-saved" });
    const baseResult = await stats(base);
    const apply = (statSet?: number) =>
      pool.request("build.applyPatch", {
        handle: base,
        ops: [{ ...op, ...(statSet === undefined ? {} : { statSet }) }],
      });

    // the same group again: without a stat set and with the first one, PoB's default
    expect((await stats((await apply()).handle)).stats).toEqual(baseResult.stats);
    const first = await stats((await apply(1)).handle);
    expect(first.stats).toEqual(baseResult.stats);
    expect(first.inputHash).toBe((await stats((await apply()).handle)).inputHash);

    const second = (await apply(2)).handle;
    const secondResult = await stats(second);
    expect(secondResult.stats.CombinedDPS).toBeGreaterThan(0);
    expect(secondResult.stats.CombinedDPS).not.toBe(baseResult.stats.CombinedDPS);

    const exported = await pool.request("build.export", { handle: second, format: "xml" });
    const reloaded = await pool.request("build.load", { format: "xml", payload: exported.payload });
    const again = await stats(reloaded.handle);
    expect(again.stats).toEqual(secondResult.stats);
    expect(again.calcId).toBe(secondResult.calcId);

    await expect(apply(99)).rejects.toMatchObject({
      kind: "invalid_params",
      detail: expect.stringMatching(/op 1 \(setSkill\)[\s\S]*99/),
    });
  }, 120_000);
});
