import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, install, startPobPool } from "./pob-setup.ts";

/*
 * A passive with an unlock condition (PoB's `unlockConstraint`, catalog `unlockedBy`) cannot be
 * allocated while the passives that unlock it are not, whatever path leads there. The tree editor
 * relies on this: it offers no click path to such a passive (packages/ui tree-edit.ts). The passive
 * is read from PoB's own tree data, never written down from memory.
 */

/** A passive of the newest tree data that has an unlock condition, with the passives that unlock it. */
async function lockedPassive(): Promise<{ id: string; unlockedBy: string[] }> {
  const dir = join(install.srcDir, "TreeData");
  const versions = (await readdir(dir))
    .filter((v) => /^\d+_\d+$/.test(v))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const newest = versions[versions.length - 1] ?? "";
  const lua = await readFile(join(dir, newest, "tree.lua"), "utf8");
  const match =
    /\n\t\t\[(\d+)\]=\{(?:(?!\n\t\t\[)[\s\S])*?unlockConstraint=\{(?:(?!\n\t\t\t\})[\s\S])*?nodes=\{\s*\[1\]=(\d+)/.exec(
      lua,
    );
  if (!match?.[1] || !match[2]) throw new Error("no passive with an unlock condition in the tree");
  return { id: match[1], unlockedBy: [match[2]] };
}

describe.skipIf(!havePob)("passives behind an unlock condition", () => {
  let pool: CalcPool;
  beforeAll(async () => {
    pool = await startPobPool(1);
  });
  afterAll(async () => {
    await pool.close();
  });

  it("refuses to allocate a locked passive while its unlocking passive is not allocated", async () => {
    const locked = await lockedPassive();
    const xml = await golden("guide-boneshatter-act-1-mapping");
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    const allocated = new Set(/<Spec [^>]*nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? []);
    // the build is no one that has what unlocks the passive
    expect(locked.unlockedBy.some((id) => allocated.has(id))).toBe(false);
    await expect(
      pool.request("build.applyPatch", {
        handle,
        ops: [{ op: "allocateNodes", nodeIds: [locked.id as never] }],
      }),
    ).rejects.toMatchObject({
      kind: "invalid_params",
      detail: expect.stringContaining(locked.id),
    });
  });
});
