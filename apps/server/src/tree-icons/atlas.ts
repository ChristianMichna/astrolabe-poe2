import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { z } from "zod";
import { decodeLevel, readSheet, type DdsSheet, type SheetLimits } from "./dds.js";
import { encodePng } from "./png.js";
import { cropToRef, SliceRef, sliceOf } from "./slice-ref.js";

/** Edge of one atlas cell; the sources are 64 to 224 pixels, so notables stay sharp when zoomed in. */
const CELL = 96;
/** Texture sheets with the allocatable node icons; the `-disabled` variants are greyed copies. */
const ICON_SHEET = /^skills_\d+_\d+_BC1\.dds\.zst$/;
/** Sheets that may hold node frames (Path of Building keeps them with the group backgrounds). */
const FRAME_SHEET = /^group-background_\d+_\d+_BC[17]\.dds\.zst$/;
/**
 * The frame Path of Building draws on an ascendancy's start node in every state; it is named in
 * its drawing code, not in the tree data (PassiveTreeView.lua, v0.23.1: "AscendancyMiddle").
 */
const ASCENDANCY_START_FRAME = "AscendancyMiddle";
/** Bounds for what a sheet may claim; the real sheets are far inside them (64 to 224 px, 354 slices, 8 mips). */
const LIMITS: SheetLimits = {
  maxDecompressedBytes: 64 * 1024 * 1024,
  maxEdge: 1024,
  maxMips: 16,
  maxSlices: 4096,
};
const TREE_VERSION_DIR = /^(\d+)_(\d+)$/;

const FrameNames = z.object({ alloc: z.string(), path: z.string(), unalloc: z.string() });
type FrameNames = z.infer<typeof FrameNames>;

const TreeNode = z.object({
  icon: z.string().optional(),
  classesStart: z.array(z.string()).optional(),
  isAscendancyStart: z.boolean().optional(),
  isOnlyImage: z.boolean().optional(),
  isJewelSocket: z.boolean().optional(),
  isKeystone: z.boolean().optional(),
  isNotable: z.boolean().optional(),
  nodeOverlay: FrameNames.optional(),
});
type TreeNode = z.infer<typeof TreeNode>;

const TreeFile = z.object({
  nodes: z.record(z.string(), TreeNode),
  ddsCoords: z.record(z.string(), z.record(z.string(), SliceRef)),
  /** Frames per node type (Normal, Notable, Keystone, Socket); absent in old tree data. */
  nodeOverlay: z.record(z.string(), FrameNames).default({}),
});

/** One frame as cells of the atlas, per allocation state. */
export interface PobFrameSet {
  unallocated: number;
  canAllocate: number;
  allocated: number;
}

/** The picture's grid and which cell holds the icon (and frame) of which PoB node (keyed by PoB's node id). */
export interface PobIconIndex {
  cell: number;
  columns: number;
  width: number;
  height: number;
  icons: Record<string, number>;
  frameSets: PobFrameSet[];
  /** PoB node id to its index in `frameSets`. */
  frames: Record<string, number>;
}

export interface BuiltIconAtlas {
  png: Buffer;
  index: PobIconIndex;
  /** Frame pictures the tree data names but no sheet holds; their nodes are drawn without a frame. */
  missingFrames: string[];
}

/**
 * The newest `<major>_<minor>` folder under `<pobRoot>/src/TreeData` whose pictures this code can
 * read: it has a `tree.json` next to DDS texture sheets. PoB 0.25 ships the 1.0 tree (`1_0`) as
 * `tree.lua` with WebP sprite sheets only, so until those are read the tree view draws with the
 * newest folder that still has the older format.
 */
export async function findTreeDataDir(pobRoot: string): Promise<string> {
  const base = join(pobRoot, "src", "TreeData");
  const versions = (await readdir(base))
    .map((name) => ({ name, match: TREE_VERSION_DIR.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({ name, major: Number(match[1]), minor: Number(match[2]) }))
    .sort((a, b) => b.major - a.major || b.minor - a.minor);
  for (const { name } of versions) {
    if (await exists(join(base, name, "tree.json"))) return join(base, name);
  }
  throw new Error(`No passive tree data folder with a tree.json in ${base}`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`Cannot check ${path}`, { cause });
  }
}

/** RGBA pixels of the top mip level of one picture (its slice, cut to its rectangle where it has one). */
const decodeSlice = (sheet: DdsSheet, ref: SliceRef, sheetName: string, name: string) =>
  cropToRef(decodeLevel(sheet, sliceOf(ref), 0, `${sheetName} (${name})`), ref, 0);

/**
 * Scales RGBA pixels to a CELL x CELL cell. Each cell pixel averages a grid of bilinear samples
 * (more for larger sources) with premultiplied alpha, so transparent texels do not darken edges.
 * `round` cuts a round, feathered edge (the icons); frames keep their own transparency.
 */
function toCell(src: Uint8Array, width: number, height: number, round: boolean): Uint8Array {
  const out = new Uint8Array(CELL * CELL * 4);
  const steps = Math.max(2, Math.ceil(Math.max(width, height) / CELL));
  const at = (px: number, py: number, channel: number) => src[(py * width + px) * 4 + channel] ?? 0;
  const sum = [0, 0, 0, 0];
  const sample = (u: number, v: number) => {
    const x = Math.min(width - 1, Math.max(0, u * width - 0.5));
    const y = Math.min(height - 1, Math.max(0, v * height - 0.5));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const corners: readonly (readonly [number, number, number])[] = [
      [x0, y0, (1 - fx) * (1 - fy)],
      [x1, y0, fx * (1 - fy)],
      [x0, y1, (1 - fx) * fy],
      [x1, y1, fx * fy],
    ];
    for (const [px, py, weight] of corners) {
      const alpha = (at(px, py, 3) / 255) * weight;
      sum[0] = (sum[0] ?? 0) + at(px, py, 0) * alpha;
      sum[1] = (sum[1] ?? 0) + at(px, py, 1) * alpha;
      sum[2] = (sum[2] ?? 0) + at(px, py, 2) * alpha;
      sum[3] = (sum[3] ?? 0) + alpha;
    }
  };
  const radius = CELL / 2 - 0.5;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const mask = round
        ? Math.min(1, Math.max(0, radius - Math.hypot(x + 0.5 - CELL / 2, y + 0.5 - CELL / 2)))
        : 1;
      if (mask === 0) continue;
      sum.fill(0);
      for (let sy = 0; sy < steps; sy++) {
        for (let sx = 0; sx < steps; sx++) {
          sample((x + (sx + 0.5) / steps) / CELL, (y + (sy + 0.5) / steps) / CELL);
        }
      }
      const coverage = (sum[3] ?? 0) / (steps * steps);
      const pixel = (y * CELL + x) * 4;
      if (coverage > 0) {
        for (let channel = 0; channel < 3; channel++) {
          out[pixel + channel] = Math.round((sum[channel] ?? 0) / (sum[3] ?? 1));
        }
      }
      out[pixel + 3] = Math.round(coverage * mask * 255);
    }
  }
  return out;
}

/**
 * The frame Path of Building draws around a node (PassiveTree.lua and PassiveTreeView.lua,
 * v0.23.1): none for class starts and the art-only group centres, one fixed frame for an
 * ascendancy start, the node's own frames where the tree data gives them, else the frames of its
 * type.
 */
export function frameNamesOf(
  node: TreeNode,
  byType: Readonly<Record<string, FrameNames>>,
): FrameNames | undefined {
  if ((node.classesStart?.length ?? 0) > 0 || node.isOnlyImage === true) return undefined;
  if (node.isAscendancyStart === true) {
    return {
      alloc: ASCENDANCY_START_FRAME,
      path: ASCENDANCY_START_FRAME,
      unalloc: ASCENDANCY_START_FRAME,
    };
  }
  if (node.nodeOverlay !== undefined) return node.nodeOverlay;
  const type =
    node.isJewelSocket === true
      ? "Socket"
      : node.isKeystone === true
        ? "Keystone"
        : node.isNotable === true
          ? "Notable"
          : "Normal";
  return byType[type];
}

/**
 * Builds the node icon atlas from the passive tree data of Path of Building (`tree.json` and the
 * texture sheets of one `TreeData/<version>` folder). Every node with an icon in the `skills_*`
 * sheets gets a round cell; every node with a frame gets the frame's three state cells. Nodes
 * without an icon are absent from `icons`; frames no sheet holds are listed in `missingFrames`.
 */
export async function buildIconAtlas(treeDir: string): Promise<BuiltIconAtlas> {
  const tree = TreeFile.parse(JSON.parse(await readFile(join(treeDir, "tree.json"), "utf8")));
  const iconSheets = Object.keys(tree.ddsCoords).filter((name) => ICON_SHEET.test(name));
  if (iconSheets.length === 0) throw new Error(`No icon sheet in ${treeDir}`);

  const cells: Uint8Array[] = [];
  const addCell = async (pixels: Uint8Array): Promise<number> => {
    cells.push(pixels);
    // keep the server responsive (live status, MCP) while the atlas is built
    if (cells.length % 25 === 0) await yieldToEventLoop();
    return cells.length - 1;
  };

  const wantedIcons = new Set(
    Object.values(tree.nodes).flatMap((node) => (node.icon === undefined ? [] : [node.icon])),
  );
  const cellOfIcon = new Map<string, number>();
  for (const sheetName of iconSheets) {
    const sheet = await readSheet(treeDir, sheetName, LIMITS);
    for (const [icon, slice] of Object.entries(tree.ddsCoords[sheetName] ?? {})) {
      if (cellOfIcon.has(icon) || !wantedIcons.has(icon)) continue;
      const { rgba, width, height } = decodeSlice(sheet, slice, sheetName, icon);
      cellOfIcon.set(icon, await addCell(toCell(rgba, width, height, true)));
    }
  }

  const frameOfNode = new Map<string, FrameNames>();
  for (const [nodeId, node] of Object.entries(tree.nodes)) {
    const names = frameNamesOf(node, tree.nodeOverlay);
    if (names !== undefined) frameOfNode.set(nodeId, names);
  }
  const wantedFrames = new Set(
    [...frameOfNode.values()].flatMap((names) => [names.unalloc, names.path, names.alloc]),
  );
  const cellOfFrame = new Map<string, number>();
  for (const sheetName of Object.keys(tree.ddsCoords).filter((name) => FRAME_SHEET.test(name))) {
    const coords = Object.entries(tree.ddsCoords[sheetName] ?? {}).filter(
      ([name]) => wantedFrames.has(name) && !cellOfFrame.has(name),
    );
    if (coords.length === 0) continue;
    const sheet = await readSheet(treeDir, sheetName, LIMITS);
    for (const [name, slice] of coords) {
      const { rgba, width, height } = decodeSlice(sheet, slice, sheetName, name);
      cellOfFrame.set(name, await addCell(toCell(rgba, width, height, false)));
    }
  }

  const columns = Math.max(1, Math.ceil(Math.sqrt(cells.length)));
  const rows = Math.max(1, Math.ceil(cells.length / columns));
  const width = columns * CELL;
  const height = rows * CELL;
  const pixels = new Uint8Array(width * height * 4);
  cells.forEach((cell, index) => {
    const left = (index % columns) * CELL;
    const top = Math.floor(index / columns) * CELL;
    for (let y = 0; y < CELL; y++) {
      pixels.set(cell.subarray(y * CELL * 4, (y + 1) * CELL * 4), ((top + y) * width + left) * 4);
    }
  });

  const icons: Record<string, number> = {};
  for (const [nodeId, node] of Object.entries(tree.nodes)) {
    const cell = node.icon === undefined ? undefined : cellOfIcon.get(node.icon);
    if (cell !== undefined) icons[nodeId] = cell;
  }

  const frameSets: PobFrameSet[] = [];
  const setOfKey = new Map<string, number>();
  const frames: Record<string, number> = {};
  const missingFrames = new Set<string>();
  for (const [nodeId, names] of frameOfNode) {
    const unallocated = cellOfFrame.get(names.unalloc);
    const canAllocate = cellOfFrame.get(names.path);
    const allocated = cellOfFrame.get(names.alloc);
    if (unallocated === undefined || canAllocate === undefined || allocated === undefined) {
      for (const name of [names.unalloc, names.path, names.alloc]) {
        if (!cellOfFrame.has(name)) missingFrames.add(name);
      }
      continue;
    }
    const key = `${unallocated}/${canAllocate}/${allocated}`;
    let set = setOfKey.get(key);
    if (set === undefined) {
      set = frameSets.push({ unallocated, canAllocate, allocated }) - 1;
      setOfKey.set(key, set);
    }
    frames[nodeId] = set;
  }

  return {
    png: encodePng(pixels, width, height),
    index: { cell: CELL, columns, width, height, icons, frameSets, frames },
    missingFrames: [...missingFrames].sort(),
  };
}
