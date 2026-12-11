import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  decodeLevel,
  readSheet,
  readSheetSlice,
  type DecodedPicture,
  type SheetLimits,
} from "./dds.js";
import { parseLuaTable } from "./lua-table.js";
import { cropToRef, levelForRef, sliceOf, type PictureRef, type SpriteRect } from "./slice-ref.js";
import { decodeWebp, shrinkTo } from "./webp.js";

/** Largest WebP sheet file read (the real ones are a few hundred kilobytes). */
const MAX_WEBP_BYTES = 32 * 1024 * 1024;

/**
 * The passive tree data of one `TreeData/<version>` folder as one JSON object: `tree.json` up to
 * Path of Building 0.24, and from 0.25 `tree.lua`, whose `spriteCoords` (WebP sheets with
 * rectangles) stand where `ddsCoords` (DDS sheets with slices) stood.
 */
export async function readTreeData(treeDir: string): Promise<unknown> {
  const jsonFile = join(treeDir, "tree.json");
  if (await exists(jsonFile)) return JSON.parse(await readFile(jsonFile, "utf8"));
  const luaFile = join(treeDir, "tree.lua");
  let text: string;
  try {
    text = await readFile(luaFile, "utf8");
  } catch (cause) {
    throw new Error(`No tree.json or tree.lua in ${treeDir}`, { cause });
  }
  const tree = parseLuaTable(text);
  if (typeof tree !== "object" || tree === null || Array.isArray(tree)) {
    throw new Error(`${luaFile} does not hold a table`);
  }
  const { spriteCoords, nodes, ...rest } = tree as Record<string, unknown>;
  // `nodes` is keyed by skill id; a tree whose ids happen to be 1 to n would read as a list
  const nodeRecord = Array.isArray(nodes)
    ? Object.fromEntries(nodes.map((node, at) => [String(at + 1), node]))
    : nodes;
  return { ...rest, nodes: nodeRecord, ddsCoords: spriteCoords ?? {} };
}

/** True when a folder has tree data this code reads: `tree.json`, or `tree.lua` with WebP sheets next to it. */
export async function hasTreeData(treeDir: string): Promise<boolean> {
  if (await exists(join(treeDir, "tree.json"))) return true;
  if (!(await exists(join(treeDir, "tree.lua")))) return false;
  return (await readdir(treeDir)).some((file) => file.endsWith(".webp"));
}

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`Cannot check ${path}`, { cause });
  }
}

/** One texture sheet, ready to give out its pictures. */
export interface Sheet {
  /**
   * The picture a reference names. DDS sheets give the highest-detail mip level whose longer edge
   * is at most `maxEdge` (all of it when omitted); WebP sheets are halved until they fit.
   */
  picture(ref: PictureRef, label: string, maxEdge?: number): DecodedPicture;
}

const isRect = (ref: PictureRef): ref is SpriteRect =>
  typeof ref === "object" && !Array.isArray(ref);

function cropRect(picture: DecodedPicture, rect: SpriteRect): DecodedPicture {
  const x = Math.min(rect.x, picture.width - 1);
  const y = Math.min(rect.y, picture.height - 1);
  const width = Math.min(rect.w, picture.width - x);
  const height = Math.min(rect.h, picture.height - y);
  const rgba = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * picture.width + x) * 4;
    rgba.set(picture.rgba.subarray(from, from + width * 4), row * width * 4);
  }
  return { rgba, width, height };
}

/**
 * Opens a sheet of the tree data folder by its file name. `onlyRef` keeps just that picture's DDS
 * slice in memory (for the very large portrait sheets); WebP sheets are small and read whole.
 */
export async function openSheet(
  treeDir: string,
  sheetName: string,
  limits: SheetLimits,
  onlyRef?: PictureRef,
): Promise<Sheet> {
  if (sheetName.endsWith(".webp")) {
    const bytes = await readFile(join(treeDir, sheetName));
    if (bytes.length > MAX_WEBP_BYTES) throw new Error(`${sheetName} is larger than expected`);
    const whole = await decodeWebp(bytes, sheetName);
    return {
      picture(ref, label, maxEdge) {
        if (!isRect(ref)) throw new Error(`${label}: ${sheetName} needs a rectangle, not a slice`);
        const cut = cropRect(whole, ref);
        return maxEdge === undefined ? cut : shrinkTo(cut, maxEdge);
      },
    };
  }
  const sheet =
    onlyRef !== undefined && !isRect(onlyRef)
      ? await readSheetSlice(treeDir, sheetName, sliceOf(onlyRef), limits)
      : await readSheet(treeDir, sheetName, limits);
  return {
    picture(ref, label, maxEdge) {
      if (isRect(ref)) throw new Error(`${label}: ${sheetName} needs a slice, not a rectangle`);
      const level = maxEdge === undefined ? 0 : levelForRef(sheet, ref, maxEdge);
      return cropToRef(
        decodeLevel(sheet, sliceOf(ref), level, `${sheetName} (${label})`),
        ref,
        level,
      );
    },
  };
}
