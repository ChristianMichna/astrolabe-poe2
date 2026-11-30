import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pruneTreeArt } from "../scripts/prune-tree-art.mjs";

async function treeData(folders: Record<string, string[]>) {
  const base = await mkdtemp(join(tmpdir(), "ef-tree-art-"));
  for (const [folder, files] of Object.entries(folders)) {
    await mkdir(join(base, folder), { recursive: true });
    for (const file of files) await writeFile(join(base, folder, file), "x");
  }
  return base;
}

describe("pruneTreeArt (installer afterPack)", () => {
  it("keeps the tree art of the newest tree folder only, and every other file", async () => {
    // fantasy folder names: 2_10 is newer than 2_9 (numeric, not text order)
    const base = await treeData({
      "2_9": ["sheet_a.dds.zst", "look_orbit_normal0.png", "tree.lua"],
      "2_10": ["sheet_a.dds.zst", "look_orbit_normal0.png", "tree.lua"],
      "1_0": ["sheet_b.dds.zst"],
      shared: ["picture.png"],
    });
    const removed = await pruneTreeArt(base);
    expect(removed).toHaveLength(3);
    expect((await readdir(join(base, "2_10"))).sort()).toEqual([
      "look_orbit_normal0.png",
      "sheet_a.dds.zst",
      "tree.lua",
    ]);
    expect(await readdir(join(base, "2_9"))).toEqual(["tree.lua"]);
    expect(await readdir(join(base, "1_0"))).toEqual([]);
    expect(await readdir(join(base, "shared"))).toEqual(["picture.png"]);
  });

  it("fails when there is no tree folder at all", async () => {
    const base = await treeData({ shared: [] });
    await expect(pruneTreeArt(base)).rejects.toThrow(/No passive tree data folder/);
  });
});
