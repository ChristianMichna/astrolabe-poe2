import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { z } from "zod";
import {
  decodeLevel,
  readSheet,
  readSheetSlice,
  type DecodedPicture,
  type SheetLimits,
} from "./dds.js";
import { encodePng } from "./png.js";
import { cropToRef, levelForRef, SliceRef, sliceOf } from "./slice-ref.js";

/*
 * What Path of Building draws behind and between the nodes of the passive tree
 * (PassiveTreeView.lua and PassiveTree.lua, v0.23.1): the background tile, the ring around the
 * tree's centre with its lit part, the effect pictures under notables and group centres, the
 * connector pictures and the ascendancy portraits. Built from the tree data at run time, like the
 * icon atlas.
 */

/** Asset names Path of Building uses in its drawing code, not in the tree data (PassiveTreeView.lua, v0.23.1). */
const ART = {
  tile: "Background2",
  ring: "BGTree",
  litRing: "BGTreeActive",
} as const;
/** Connector states and the suffix of their asset names (PassiveTree.lua: `LineConnector<State>`). */
const CONNECTOR_STATES = {
  normal: "Normal",
  intermediate: "Intermediate",
  active: "Active",
} as const;
export type ConnectorState = keyof typeof CONNECTOR_STATES;
/**
 * Longest edge kept per picture: the mip level of the sheet that fits is decoded, nothing is
 * scaled here. The tile is drawn small (100 screen pixels per repeat), effects are faint and
 * large (760 tree units), the ring spans 4000 tree units.
 */
const MAX_EDGE = { tile: 256, ring: 1000, effect: 200, portrait: 1500 } as const;
/** Width of the backdrop picture; rows are filled left to right. */
const PICTURE_WIDTH = 2048;
const LIMITS: SheetLimits = {
  maxDecompressedBytes: 160 * 1024 * 1024,
  maxEdge: 4096,
  maxMips: 16,
  maxSlices: 4096,
};
/** Connector pictures are small PNG files (about 1435 x 29 pixels). */
const MAX_CONNECTOR_BYTES = 4 * 1024 * 1024;
const CONNECTOR_ART_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * File names the tree data may name (sheets, connector pictures): a plain name in the tree data
 * folder, no path. Anything else is treated as not there.
 */
const TREE_FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/;
const isTreeFile = (name: string) => TREE_FILE_NAME.test(name) && !name.includes("..");

const Size = z.object({ width: z.number().positive(), height: z.number().positive() });
const Background = Size.extend({ image: z.string().min(1), x: z.number(), y: z.number() });

const BackdropTreeFile = z.object({
  assets: z.record(z.string(), z.array(z.string())).default({}),
  connectionArt: z.object({ default: z.string(), ascendancy: z.string() }),
  classes: z.array(
    z.object({
      name: z.string(),
      background: Background.extend({ active: Size, bg: Size }).optional(),
      ascendancies: z
        .array(z.object({ name: z.string(), background: Background.optional() }))
        .default([]),
    }),
  ),
  ddsCoords: z.record(z.string(), z.record(z.string(), SliceRef)),
  nodes: z.record(
    z.string(),
    z.object({
      activeEffectImage: z.string().optional(),
      connectionArt: z.string().optional(),
      ascendancyName: z.string().optional(),
    }),
  ),
});
type BackdropTreeFile = z.infer<typeof BackdropTreeFile>;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The backdrop index keyed like Path of Building: node ids and ascendancy names. */
export interface PobBackdropIndex {
  width: number;
  height: number;
  tile: Rect;
  centre: {
    x: number;
    y: number;
    portraitSize: number;
    ring: Rect;
    ringSize: number;
    litRing: Rect;
    litRingSize: number;
  };
  effects: Rect[];
  /** PoB node id to its index in `effects`. */
  nodeEffects: Record<string, number>;
  connectors: Record<string, Record<ConnectorState, { length: number; width: number }>>;
  defaultConnector: string;
  ascendancyConnector: string;
  /** PoB node id to its connector look. */
  nodeConnectors: Record<string, string>;
  /** PoB ascendancy name to the centre and half extent of its portrait. */
  ascendancies: Record<string, { x: number; y: number; size: number }>;
  missing: string[];
}

export interface BuiltBackdrop {
  png: Buffer;
  index: PobBackdropIndex;
  /** PoB node id to the name of its ascendancy. */
  ascendancyOfNode: Record<string, string>;
  /** Connector picture file (in the tree data folder) per look and state. */
  connectorFiles: Record<string, Record<ConnectorState, string>>;
  /** PoB ascendancy name to the name of its portrait in the sheets. */
  portraits: Record<string, string>;
}

/** Width and height of a PNG from its header. */
export function pngSize(bytes: Uint8Array, label: string): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isPng =
    bytes.length >= 24 &&
    signature.every((byte, at) => bytes[at] === byte) &&
    String.fromCharCode(...bytes.subarray(12, 16)) === "IHDR";
  if (!isPng) throw new Error(`${label} is not a PNG picture`);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) throw new Error(`${label} has no pixels`);
  return { width, height };
}

/** The sheet and slice that hold a picture, or undefined. */
function locate(
  tree: BackdropTreeFile,
  name: string,
): { sheet: string; ref: SliceRef } | undefined {
  for (const [sheet, coords] of Object.entries(tree.ddsCoords)) {
    if (!isTreeFile(sheet)) continue;
    const ref = Object.hasOwn(coords, name) ? coords[name] : undefined;
    if (ref !== undefined) return { sheet, ref };
  }
  return undefined;
}

/** Places pictures in rows of PICTURE_WIDTH pixels; tallest first, so rows waste little. */
function pack(pictures: readonly DecodedPicture[]): { rects: Rect[]; height: number } {
  const order = pictures
    .map((_, at) => at)
    .sort((a, b) => {
      const pa = pictures[a];
      const pb = pictures[b];
      return (pb?.height ?? 0) - (pa?.height ?? 0);
    });
  const rects: Rect[] = new Array<Rect>(pictures.length);
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const at of order) {
    const picture = pictures[at];
    if (picture === undefined) continue;
    if (picture.width > PICTURE_WIDTH)
      throw new Error("A backdrop picture is wider than the sheet");
    if (x + picture.width > PICTURE_WIDTH) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    rects[at] = { x, y, width: picture.width, height: picture.height };
    x += picture.width;
    rowHeight = Math.max(rowHeight, picture.height);
  }
  return { rects, height: Math.max(1, y + rowHeight) };
}

async function readTree(treeDir: string): Promise<BackdropTreeFile> {
  return BackdropTreeFile.parse(JSON.parse(await readFile(join(treeDir, "tree.json"), "utf8")));
}

/** The fill PoB 0.24 draws behind the tree (Modules/Main.lua, DrawBackground). */
const POB_FILL = [8, 12, 17] as const;

function solidTile(colour: readonly [number, number, number]): DecodedPicture {
  const size = 16;
  const rgba = new Uint8Array(size * size * 4);
  for (let at = 0; at < size * size; at++) {
    rgba.set([colour[0], colour[1], colour[2], 255], at * 4);
  }
  return { width: size, height: size, rgba };
}

/**
 * Builds the backdrop of Path of Building's tree data in one `TreeData/<version>` folder: one
 * picture with the tile, the rings and the node effects, and the index of what lies where.
 * Connector pictures and portraits stay files and slices of their own (see `readConnector` and
 * `buildPortrait`); the index gives their sizes and places.
 */
export async function buildBackdrop(treeDir: string): Promise<BuiltBackdrop> {
  const tree = await readTree(treeDir);
  const missing = new Set<string>();

  // tile, rings, effects: decoded at the level that fits, grouped by sheet so each is read once
  const wanted = new Map<string, number>([
    [ART.tile, MAX_EDGE.tile],
    [ART.ring, MAX_EDGE.ring],
    [ART.litRing, MAX_EDGE.ring],
  ]);
  const effectNames = [
    ...new Set(Object.values(tree.nodes).flatMap((node) => node.activeEffectImage ?? [])),
  ].sort();
  for (const name of effectNames) wanted.set(name, MAX_EDGE.effect);
  const bySheet = new Map<string, { name: string; ref: SliceRef; maxEdge: number }[]>();
  for (const [name, maxEdge] of wanted) {
    const place = locate(tree, name);
    if (place === undefined) {
      missing.add(name);
      continue;
    }
    bySheet.set(place.sheet, [...(bySheet.get(place.sheet) ?? []), { name, ...place, maxEdge }]);
  }
  const decoded = new Map<string, DecodedPicture>();
  for (const [sheetName, entries] of bySheet) {
    const sheet = await readSheet(treeDir, sheetName, LIMITS);
    for (const entry of entries) {
      const level = levelForRef(sheet, entry.ref, entry.maxEdge);
      decoded.set(
        entry.name,
        cropToRef(
          decodeLevel(sheet, sliceOf(entry.ref), level, `${sheetName} (${entry.name})`),
          entry.ref,
          level,
        ),
      );
      // keep the server responsive (live status, MCP) while the pictures are decoded
      await yieldToEventLoop();
    }
  }
  // PoB 0.24 dropped the background tile from the tree data and draws a plain fill instead
  // (Main.lua: DrawBackground, colour 8/12/17). Where the tile is missing, the same fill is
  // built as a small tile, so the tree looks like PoB's either way.
  if (!decoded.has(ART.tile) && missing.has(ART.tile)) {
    decoded.set(ART.tile, solidTile(POB_FILL));
    missing.delete(ART.tile);
  }
  for (const name of [ART.ring, ART.litRing, ART.tile]) {
    if (!decoded.has(name)) throw new Error(`The tree data has no ${name} picture`);
  }

  const names = [...decoded.keys()];
  const pictures = names.map((name) => decoded.get(name) as DecodedPicture);
  const { rects, height } = pack(pictures);
  const pixels = new Uint8Array(PICTURE_WIDTH * height * 4);
  const rectOf = new Map<string, Rect>();
  names.forEach((name, at) => {
    const picture = pictures[at];
    const rect = rects[at];
    if (picture === undefined || rect === undefined) return;
    rectOf.set(name, rect);
    for (let row = 0; row < picture.height; row++) {
      pixels.set(
        picture.rgba.subarray(row * picture.width * 4, (row + 1) * picture.width * 4),
        ((rect.y + row) * PICTURE_WIDTH + rect.x) * 4,
      );
    }
  });
  const rect = (name: string) => rectOf.get(name) as Rect;

  const effects: Rect[] = [];
  const effectIndex = new Map<string, number>();
  for (const name of effectNames) {
    const at = rectOf.get(name);
    if (at !== undefined) effectIndex.set(name, effects.push(at) - 1);
  }
  const nodeEffects: Record<string, number> = {};
  const nodeConnectors: Record<string, string> = {};
  const ascendancyOfNode: Record<string, string> = {};
  for (const [nodeId, node] of Object.entries(tree.nodes)) {
    const effect =
      node.activeEffectImage === undefined ? undefined : effectIndex.get(node.activeEffectImage);
    if (effect !== undefined) nodeEffects[nodeId] = effect;
    if (node.connectionArt !== undefined) nodeConnectors[nodeId] = node.connectionArt;
    if (node.ascendancyName !== undefined) ascendancyOfNode[nodeId] = node.ascendancyName;
  }

  // connectors: one PNG per look and state, read for its size only
  const looks = new Set([
    tree.connectionArt.default,
    tree.connectionArt.ascendancy,
    ...Object.values(nodeConnectors),
  ]);
  const connectors: PobBackdropIndex["connectors"] = {};
  const connectorFiles: BuiltBackdrop["connectorFiles"] = {};
  for (const look of looks) {
    if (!CONNECTOR_ART_NAME.test(look) || look in Object.prototype) {
      missing.add(look);
      continue;
    }
    const images: Partial<PobBackdropIndex["connectors"][string]> = {};
    const files: Partial<Record<ConnectorState, string>> = {};
    for (const [state, suffix] of Object.entries(CONNECTOR_STATES) as [ConnectorState, string][]) {
      const asset = `${look}LineConnector${suffix}`;
      const file = Object.hasOwn(tree.assets, asset) ? tree.assets[asset]?.[0] : undefined;
      if (file === undefined || !isTreeFile(file)) {
        missing.add(asset);
        continue;
      }
      try {
        const size = pngSize(await readHead(join(treeDir, file)), file);
        // the tree data's scale is one tree unit per pixel (PassiveTree.lua: scaleImage = 1)
        images[state] = { length: size.width, width: size.height };
        files[state] = file;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
          // named but not shipped: listed, and the look falls back (see below)
          missing.add(file);
          continue;
        }
        throw new Error(`Could not read the connector picture ${file}`, { cause });
      }
    }
    if (images.normal && images.intermediate && images.active) {
      connectors[look] = {
        normal: images.normal,
        intermediate: images.intermediate,
        active: images.active,
      };
      connectorFiles[look] = files as Record<ConnectorState, string>;
    }
  }
  for (const look of [tree.connectionArt.default, tree.connectionArt.ascendancy]) {
    if (!Object.hasOwn(connectors, look))
      throw new Error(`The tree data has no connector pictures for ${look}`);
  }
  // a node whose look has no pictures is drawn with the default look; the look is in `missing`
  const shownConnectors = Object.fromEntries(
    Object.entries(nodeConnectors).filter(([, look]) => Object.hasOwn(connectors, look)),
  );

  // centre and portraits
  const centreOf = tree.classes.find((entry) => entry.background !== undefined)?.background;
  if (centreOf === undefined) throw new Error("The tree data gives no centre for the classes");
  const ascendancies: PobBackdropIndex["ascendancies"] = {};
  const portraits: Record<string, string> = {};
  for (const entry of tree.classes.flatMap((c) => c.ascendancies)) {
    const background = entry.background;
    if (background === undefined) continue;
    if (locate(tree, background.image) === undefined) {
      missing.add(background.image);
      continue;
    }
    // drawn with a half extent of its width (PassiveTreeView.lua: DrawAsset doubles it)
    ascendancies[entry.name] = { x: background.x, y: background.y, size: background.width };
    portraits[entry.name] = background.image;
  }

  return {
    png: encodePng(pixels, PICTURE_WIDTH, height),
    index: {
      width: PICTURE_WIDTH,
      height,
      tile: rect(ART.tile),
      centre: {
        x: centreOf.x,
        y: centreOf.y,
        portraitSize: centreOf.width,
        ring: rect(ART.ring),
        ringSize: centreOf.bg.width,
        litRing: rect(ART.litRing),
        litRingSize: centreOf.active.width,
      },
      effects,
      nodeEffects,
      connectors,
      defaultConnector: tree.connectionArt.default,
      ascendancyConnector: tree.connectionArt.ascendancy,
      nodeConnectors: shownConnectors,
      ascendancies,
      missing: [...missing].sort(),
    },
    ascendancyOfNode,
    connectorFiles,
    portraits,
  };
}

/** The first bytes of a file, enough for a PNG header. */
async function readHead(path: string): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const head = new Uint8Array(32);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A connector picture as it lies in the tree data folder, checked to be a PNG of bounded size. */
export async function readConnector(treeDir: string, file: string): Promise<Buffer> {
  if (!isTreeFile(file)) throw new Error(`${file} is not a file name of the tree data`);
  const bytes = await readFile(join(treeDir, file));
  if (bytes.length > MAX_CONNECTOR_BYTES) throw new Error(`${file} is larger than expected`);
  pngSize(bytes, file);
  return bytes;
}

/** The portrait of one ascendancy (its name in the sheets) as a PNG; only its slice is kept in memory. */
export async function buildPortrait(treeDir: string, image: string): Promise<Buffer> {
  const tree = await readTree(treeDir);
  const place = locate(tree, image);
  if (place === undefined) throw new Error(`The tree data has no picture ${image}`);
  const sheet = await readSheetSlice(treeDir, place.sheet, sliceOf(place.ref), LIMITS);
  const level = levelForRef(sheet, place.ref, MAX_EDGE.portrait);
  const picture = cropToRef(
    decodeLevel(sheet, sliceOf(place.ref), level, `${place.sheet} (${image})`),
    place.ref,
    level,
  );
  return encodePng(picture.rgba, picture.width, picture.height);
}
