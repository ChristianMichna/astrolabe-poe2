import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import { createZstdDecompress, zstdDecompress } from "node:zlib";
import { decodeBc1 } from "./bc1.js";
import { decodeBc7 } from "./bc7.js";

/*
 * The texture sheets of Path of Building's tree data: zstd-compressed DDS texture arrays (DX10
 * header) in BC1 or BC7, one picture per slice, each slice with all its mip levels.
 */

const zstd = promisify(zstdDecompress);

/** DDS magic and header (128 bytes), then the DX10 header (20 bytes) of texture arrays. */
const DDS_DATA_OFFSET = 148;
/** DXGI formats of the sheets (UNORM and UNORM_SRGB) and the bytes of one 4x4 block. */
const FORMATS: Readonly<Record<number, { name: "BC1" | "BC7"; blockBytes: number }>> = {
  71: { name: "BC1", blockBytes: 8 },
  72: { name: "BC1", blockBytes: 8 },
  98: { name: "BC7", blockBytes: 16 },
  99: { name: "BC7", blockBytes: 16 },
};

/** Bounds a sheet's header must stay within before anything is allocated for it. */
export interface SheetLimits {
  readonly maxDecompressedBytes: number;
  readonly maxEdge: number;
  readonly maxMips: number;
  readonly maxSlices: number;
}

export interface DdsSheet {
  readonly width: number;
  readonly height: number;
  readonly mips: number;
  readonly slices: number;
  /** Bytes of one slice with all its mip levels. */
  readonly sliceBytes: number;
  readonly format: "BC1" | "BC7";
  readonly blockBytes: number;
  readonly data: Uint8Array;
  /** The slice whose bytes start right after the header (2 and up are absent in a single-slice read). */
  readonly firstSlice: number;
}

export interface DecodedPicture {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
}

const blocks = (edge: number, level: number) => Math.ceil(Math.max(1, edge >> level) / 4);

interface SheetHeader {
  width: number;
  height: number;
  mips: number;
  slices: number;
  sliceBytes: number;
  format: "BC1" | "BC7";
  blockBytes: number;
}

function parseHeader(data: Uint8Array, sheetName: string, limits: SheetLimits): SheetHeader {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < DDS_DATA_OFFSET || view.getUint32(0, true) !== 0x20534444) {
    throw new Error(`${sheetName} is not a DDS texture`);
  }
  const height = view.getUint32(12, true);
  const width = view.getUint32(16, true);
  const mips = view.getUint32(28, true);
  const fourCc = String.fromCharCode(...data.subarray(84, 88));
  const format = fourCc === "DX10" ? FORMATS[view.getUint32(128, true)] : undefined;
  if (format === undefined) {
    throw new Error(`${sheetName} is not a BC1 or BC7 texture array`);
  }
  const slices = view.getUint32(140, true);
  const within = (value: number, min: number, max: number) => value >= min && value <= max;
  if (
    !within(width, 4, limits.maxEdge) ||
    !within(height, 4, limits.maxEdge) ||
    !within(mips, 1, limits.maxMips) ||
    !within(slices, 1, limits.maxSlices)
  ) {
    throw new Error(
      `${sheetName} has an implausible header (${width}x${height}, ${mips} mips, ${slices} slices)`,
    );
  }
  // Each slice holds all its mip levels; a level of a size that is not a multiple of 4 still
  // takes whole blocks.
  let sliceBytes = 0;
  for (let level = 0; level < mips; level++) {
    sliceBytes += blocks(width, level) * blocks(height, level) * format.blockBytes;
  }
  return {
    width,
    height,
    mips,
    slices,
    sliceBytes,
    format: format.name,
    blockBytes: format.blockBytes,
  };
}

/** Reads a DDS texture array from its decompressed bytes. */
export function parseSheet(data: Uint8Array, sheetName: string, limits: SheetLimits): DdsSheet {
  const header = parseHeader(data, sheetName, limits);
  if (DDS_DATA_OFFSET + header.slices * header.sliceBytes > data.length) {
    throw new Error(`${sheetName} is shorter than its header says`);
  }
  return { ...header, data, firstSlice: 1 };
}

/** Reads and decompresses a whole sheet of the tree data folder. */
export async function readSheet(
  treeDir: string,
  sheetName: string,
  limits: SheetLimits,
): Promise<DdsSheet> {
  const compressed = await readFile(join(treeDir, sheetName));
  return parseSheet(
    await zstd(compressed, { maxOutputLength: limits.maxDecompressedBytes }),
    sheetName,
    limits,
  );
}

/**
 * Reads one slice (1-based, as `ddsCoords` counts) of a sheet without keeping the others: the
 * decompressed stream is passed through and only the header and that slice's bytes are kept.
 * For the large sheets (the ascendancy portraits are about 100 MB decompressed).
 */
export async function readSheetSlice(
  treeDir: string,
  sheetName: string,
  slice: number,
  limits: SheetLimits,
): Promise<DdsSheet> {
  const head = new Uint8Array(DDS_DATA_OFFSET);
  let header: SheetHeader | undefined;
  let body: Uint8Array | undefined;
  let start = 0;
  let seen = 0;
  const keep = (chunk: Uint8Array, at: number) => {
    // copies the part of a chunk that starts at stream offset `at` into the header or the slice
    const headPart = Math.max(0, Math.min(chunk.length, DDS_DATA_OFFSET - at));
    if (headPart > 0) head.set(chunk.subarray(0, headPart), at);
    if (header === undefined && at + chunk.length >= DDS_DATA_OFFSET) {
      header = parseHeader(head, sheetName, limits);
      if (slice < 1 || slice > header.slices) {
        throw new Error(`${sheetName} has no slice ${slice}`);
      }
      start = DDS_DATA_OFFSET + (slice - 1) * header.sliceBytes;
      body = new Uint8Array(header.sliceBytes);
    }
    if (header === undefined || body === undefined) return;
    const from = Math.max(at, start);
    const to = Math.min(at + chunk.length, start + body.length);
    if (to > from) body.set(chunk.subarray(from - at, to - at), from - start);
  };
  await pipeline(
    createReadStream(join(treeDir, sheetName)),
    createZstdDecompress(),
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        try {
          seen += chunk.length;
          if (seen > limits.maxDecompressedBytes) {
            throw new Error(`${sheetName} decompresses to more than its limit`);
          }
          keep(chunk, seen - chunk.length);
          done();
        } catch (error) {
          done(error instanceof Error ? error : new Error(String(error)));
        }
      },
    }),
  );
  if (header === undefined || body === undefined || seen < start + body.length) {
    throw new Error(`${sheetName} is shorter than its header says`);
  }
  const data = new Uint8Array(DDS_DATA_OFFSET + body.length);
  data.set(head);
  data.set(body, DDS_DATA_OFFSET);
  return { ...header, slices: header.slices, data, firstSlice: slice };
}

/** The highest-detail mip level whose longer edge is at most `maxEdge` (the smallest level if none is). */
export function levelFor(sheet: Pick<DdsSheet, "width" | "height" | "mips">, maxEdge: number) {
  for (let level = 0; level < sheet.mips; level++) {
    if (Math.max(sheet.width >> level, sheet.height >> level) <= maxEdge) return level;
  }
  return sheet.mips - 1;
}

/**
 * RGBA pixels of one mip level of one slice (1-based). A level whose size is not a multiple of 4
 * is decoded in whole blocks and cut to its size.
 */
export function decodeLevel(
  sheet: DdsSheet,
  slice: number,
  level: number,
  label: string,
): DecodedPicture {
  if (sheet.firstSlice !== 1 && slice !== sheet.firstSlice) {
    throw new Error(`${label}: only slice ${sheet.firstSlice} was read`);
  }
  if (slice < 1 || slice > sheet.slices) {
    throw new Error(`${label}: the sheet has no slice ${slice}`);
  }
  if (level < 0 || level >= sheet.mips) throw new Error(`${label}: the sheet has no mip ${level}`);
  let offset = DDS_DATA_OFFSET + (slice - sheet.firstSlice) * sheet.sliceBytes;
  for (let l = 0; l < level; l++) {
    offset += blocks(sheet.width, l) * blocks(sheet.height, l) * sheet.blockBytes;
  }
  const width = Math.max(1, sheet.width >> level);
  const height = Math.max(1, sheet.height >> level);
  const paddedWidth = blocks(sheet.width, level) * 4;
  const paddedHeight = blocks(sheet.height, level) * 4;
  const decode = sheet.format === "BC1" ? decodeBc1 : decodeBc7;
  const padded = decode(sheet.data, offset, paddedWidth, paddedHeight);
  if (paddedWidth === width && paddedHeight === height) return { rgba: padded, width, height };
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    rgba.set(padded.subarray(y * paddedWidth * 4, (y * paddedWidth + width) * 4), y * width * 4);
  }
  return { rgba, width, height };
}
