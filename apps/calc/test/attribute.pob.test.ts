import { PassiveNodeId } from "@astrolabe/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, startPobPool } from "./pob-setup.ts";

/*
 * setAttribute against the real PoB. The attribute passives come from the AttributeOverride of a
 * golden build (nodes PoB itself saved as attribute passives), never from memory. Tests compare
 * PoB results with each other.
 */

const GOLDEN = "guide-boneshatter-act-2-mapping";
const PROFILE = "test-override";

describe.skipIf(!havePob)("setAttribute", () => {
  let pool: CalcPool;
  let xml: string;
  let nodeIds: string[];

  beforeAll(async () => {
    pool = await startPobPool(1);
    xml = await golden(GOLDEN);
    const saved = /<AttributeOverride strNodes="([^"]*)"/.exec(xml)?.[1] ?? "";
    nodeIds = saved.split(",").filter((id) => id !== "");
    expect(nodeIds.length).toBeGreaterThan(2);
  });
  afterAll(async () => {
    await pool.close();
  });

  const setOp = (nodeId: string, attribute: "str" | "dex" | "int") =>
    ({
      op: "setAttribute" as const,
      nodeId: PassiveNodeId.parse(nodeId),
      attribute,
    }) as const;

  async function stats(ops: ReturnType<typeof setOp>[]) {
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    const patched = ops.length
      ? (await pool.request("build.applyPatch", { handle, ops })).handle
      : handle;
    return (await pool.request("calc.stats", { handle: patched, profile: PROFILE })).stats;
  }

  it("moves 5 points from Strength to Intelligence for one attribute node set to int", async () => {
    const base = await stats([]);
    const [first] = nodeIds;
    const after = await stats([setOp(first ?? "", "int")]);
    expect(after.Int).toBeGreaterThan(base.Int ?? 0);
    expect(after.Str).toBeLessThan(base.Str ?? 0);
    expect(after.Dex).toBe(base.Dex);
  });

  it("is idempotent for the default and the same for str as for no choice", async () => {
    const base = await stats([]);
    const same = await stats([setOp(nodeIds[0] ?? "", "str")]);
    expect(same.Str).toBe(base.Str);
    expect(same.Int).toBe(base.Int);
  });

  it("gives dexterity to a node set to dex and keeps the choice after export and reload", async () => {
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    const patched = await pool.request("build.applyPatch", {
      handle,
      ops: [setOp(nodeIds[0] ?? "", "dex")],
    });
    const exported = (await pool.request("build.export", { handle: patched.handle, format: "xml" }))
      .payload;
    expect(/dexNodes="([^"]*)"/.exec(exported)?.[1]).toContain(nodeIds[0]);
    const direct = (await pool.request("calc.stats", { handle: patched.handle, profile: PROFILE }))
      .stats;
    const reload = await pool.request("build.load", { format: "xml", payload: exported });
    const again = (await pool.request("calc.stats", { handle: reload.handle, profile: PROFILE }))
      .stats;
    expect(again.Dex).toBe(direct.Dex);
    const base = await stats([]);
    expect(direct.Dex).toBeGreaterThan(base.Dex ?? 0);
  });

  it("rejects a node that is not an attribute passive", async () => {
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    const main = /<Spec [^>]*nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? [];
    const plain = main.find((id) => !nodeIds.includes(id)) ?? "";
    await expect(
      pool.request("build.applyPatch", { handle, ops: [setOp(plain, "int")] }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
  });
});
