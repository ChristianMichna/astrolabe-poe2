import type { BuildHandle, CalcResultOf } from "@astrolabe/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, readBuild, startPobPool } from "./pob-setup.ts";

/*
 * build.describeTree and calc.treePower (the tree editor) against the real PoB. The tree is read
 * from the golden build file; the expected changes are PoB results of separately calculated
 * states (the passive allocated or taken out with a patch), not hand-written numbers.
 */

const FIXTURE = "guide-boneshatter-endgame-mapping";
const METRICS = ["Life", "CombinedDPS", "TotalEHP", "Str", "Dex", "Int"];
/** PoB's power report uses its calculator, the full calculation its main pass: they agree closely. */
const RELATIVE_TOLERANCE = 1e-6;

describe.skipIf(!havePob)("tree editor methods with a real build", () => {
  let pool: CalcPool;
  let base: BuildHandle;
  let report: CalcResultOf<"calc.treePower">;
  let tree: CalcResultOf<"build.describeTree">;

  beforeAll(async () => {
    pool = await startPobPool(1);
    base = (await pool.request("build.load", { format: "xml", payload: await golden(FIXTURE) }))
      .handle;
    tree = await pool.request("build.describeTree", { handle: base });
    report = await pool.request("calc.treePower", {
      handle: base,
      profile: "as-saved",
      metrics: METRICS,
    });
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
  });

  it("reads the tree PoB holds: every allocated passive of the file, nothing else", async () => {
    const inFile = new Set(readBuild(await golden(FIXTURE)).nodes);
    const described = [...tree.tree.allocated.map((a) => a.nodeId), ...tree.tree.ascendancy];
    expect(described.length).toBeGreaterThan(0);
    for (const id of described) expect(inFile.has(id)).toBe(true);
    // the file also lists the class and ascendancy starts, which are no points
    expect(inFile.size - described.length).toBeLessThanOrEqual(2);
    expect(tree.classId.length).toBeGreaterThan(0);
    expect(tree.ascendancy?.name.length ?? 1).toBeGreaterThan(0);
  });

  it("measures every passive once, allocated ones as taken out", () => {
    const ids = report.nodes.map((n) => n.nodeId);
    expect(new Set(ids).size).toBe(ids.length);
    const allocated = new Set<string>([
      ...tree.tree.allocated.map((a) => a.nodeId),
      ...tree.tree.ascendancy,
    ]);
    for (const n of report.nodes) {
      expect(n.change === "remove").toBe(allocated.has(n.nodeId));
      if (n.change === "remove") expect(n.distance).toBeUndefined();
    }
    expect(report.nodes.filter((n) => n.change === "allocate").length).toBeGreaterThan(100);
    expect(report.max.offence).toBeGreaterThan(0);
    expect(report.base.stats.Life).toBeGreaterThan(0);
  });

  it("gives the same change as allocating the passive in a patch", async () => {
    const near = report.nodes.find(
      (n) => n.change === "allocate" && n.distance === 1 && n.deltas.Life !== undefined,
    );
    if (near === undefined) throw new Error("fixture has no neighbouring passive that adds life");
    const patched = await pool.request("build.applyPatch", {
      handle: base,
      ops: [{ op: "allocateNodes", nodeIds: [near.nodeId] }],
    });
    expect(patched.warnings).toEqual([]);
    const after = await pool.request("calc.stats", { handle: patched.handle, profile: "as-saved" });
    for (const metric of METRICS) {
      const expected = (after.stats[metric] ?? NaN) - (report.base.stats[metric] ?? NaN);
      const delta = near.deltas[metric] ?? 0;
      expect(Math.abs(delta - expected)).toBeLessThanOrEqual(
        Math.max(1e-9, Math.abs(expected) * RELATIVE_TOLERANCE),
      );
    }
  }, 60_000);

  it("gives the same change as taking an allocated passive out in a patch", async () => {
    // A notable at the end of a branch: taking it out drops nothing else.
    const leaf = report.nodes.find(
      (n) =>
        n.change === "remove" &&
        n.deltas.Life !== undefined &&
        tree.tree.allocated.some((a) => a.nodeId === n.nodeId),
    );
    if (leaf === undefined) throw new Error("fixture has no allocated passive that gives life");
    const patched = await pool.request("build.applyPatch", {
      handle: base,
      ops: [{ op: "deallocateNodes", nodeIds: [leaf.nodeId] }],
    });
    const left = await pool.request("build.describeTree", { handle: patched.handle });
    const dropped =
      tree.tree.allocated.length - left.tree.allocated.length !== 1 ||
      left.tree.allocated.some((a) => a.nodeId === leaf.nodeId);
    if (dropped) return; // the passive carried others; PoB's power report measures it alone
    const after = await pool.request("calc.stats", { handle: patched.handle, profile: "as-saved" });
    const expected = (after.stats.Life ?? NaN) - (report.base.stats.Life ?? NaN);
    expect(Math.abs((leaf.deltas.Life ?? 0) - expected)).toBeLessThanOrEqual(
      Math.max(1e-9, Math.abs(expected) * RELATIVE_TOLERANCE),
    );
  }, 60_000);

  it("measures a fresh class build without skills or items", async () => {
    const empty = await pool.baseBuild(tree.classId);
    const handle = (await pool.request("build.load", empty)).handle;
    const bare = await pool.request("calc.treePower", {
      handle,
      profile: "as-saved",
      metrics: ["Life"],
    });
    expect(bare.nodes.length).toBeGreaterThan(100);
    expect(bare.nodes.some((n) => n.defence > 0)).toBe(true);
    expect(bare.nodes.every((n) => n.change === "allocate")).toBe(true);
  }, 60_000);

  it("fails for a metric the build does not report instead of giving zeros", async () => {
    await expect(
      pool.request("calc.treePower", {
        handle: base,
        profile: "as-saved",
        metrics: ["NoSuchPobStat"],
      }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
  });
});
