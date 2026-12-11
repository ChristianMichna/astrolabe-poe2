// electron-builder afterPack hook: the tree view reads its pictures (node icons, frames,
// connections and backgrounds) only from the newest passive tree folder of PoB that has readable art (ADR-0009), so the
// pictures the packaging filter took in for the older folders are removed again. That keeps the
// installer from carrying every earlier tree version's art (about 190 MB at PoB v0.23.1) without
// naming a tree version in the filter.
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/** Tree data folders are named <major>_<minor>, as the server finds them (findTreeDataDir). */
const TREE_VERSION_DIR = /^(\d+)_(\d+)$/;
/** The tree art the filter packs: compressed texture sheets and the connector pictures. */
const TREE_ART = /\.(dds\.zst|png|webp)$/;
/** What marks a folder the server can draw from: PoB up to 0.24 has a tree.json, 0.25 WebP sheets. */
const DRAWABLE = /^tree\.json$|\.webp$/;

/**
 * Removes the tree art from every tree data folder but the newest. Returns the removed paths.
 * @param {string} treeDataDir PoB's src/TreeData in the packed app
 * @returns {Promise<string[]>}
 */
export async function pruneTreeArt(treeDataDir) {
  const versions = (await readdir(treeDataDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, match: TREE_VERSION_DIR.exec(entry.name) }))
    .filter((entry) => entry.match !== null)
    .map(({ name, match }) => ({ name, major: Number(match[1]), minor: Number(match[2]) }))
    .sort((a, b) => b.major - a.major || b.minor - a.minor);
  if (versions.length === 0) throw new Error(`No passive tree data folder in ${treeDataDir}`);
  // the folder the server draws from: the newest one with a tree.json or WebP sheets (see findTreeDataDir)
  let keep;
  for (const { name } of versions) {
    if ((await readdir(join(treeDataDir, name))).some((file) => DRAWABLE.test(file))) {
      keep = name;
      break;
    }
  }
  if (keep === undefined)
    throw new Error(`No passive tree data folder with tree art in ${treeDataDir}`);
  const removed = [];
  for (const { name } of versions.filter((v) => v.name !== keep)) {
    const dir = join(treeDataDir, name);
    for (const file of await readdir(dir)) {
      if (!TREE_ART.test(file)) continue;
      await rm(join(dir, file));
      removed.push(join(dir, file));
    }
  }
  return removed;
}

/** @param {{ appOutDir: string }} context */
export default async function afterPack(context) {
  const treeDataDir = join(
    context.appOutDir,
    "resources",
    "pob",
    "PathOfBuilding-PoE2",
    "src",
    "TreeData",
  );
  const removed = await pruneTreeArt(treeDataDir);
  console.log(`afterPack: removed ${removed.length} tree pictures of older tree versions`);
}
