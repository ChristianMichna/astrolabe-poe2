import { z } from "zod";
import { levelFor, type DdsSheet, type DecodedPicture } from "./dds.js";

/**
 * Where a picture lies in a texture sheet (`ddsCoords` of the tree data). PoB up to 0.23 names the
 * slice only (the picture is the whole slice); PoB 0.24 also gives `[x, y, width, height, slice]`,
 * a rectangle in pixels of the full-size slice (Modules/Common.lua: applyDDSCoords).
 */
export const SliceRef = z.union([
  z.number().int().positive(),
  z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().positive(),
    z.number().int().positive(),
    z.number().int().positive(),
  ]),
]);
export type SliceRef = z.infer<typeof SliceRef>;

/** The 1-based slice of the sheet that holds the picture. */
export const sliceOf = (ref: SliceRef): number => (typeof ref === "number" ? ref : ref[4]);

/** The highest-detail mip level at which the picture's longer edge is at most `maxEdge`. */
export function levelForRef(
  sheet: Pick<DdsSheet, "width" | "height" | "mips">,
  ref: SliceRef,
  maxEdge: number,
): number {
  if (typeof ref === "number") return levelFor(sheet, maxEdge);
  const edge = Math.max(ref[2], ref[3]);
  for (let level = 0; level < sheet.mips; level++) {
    if (edge >> level <= maxEdge) return level;
  }
  return sheet.mips - 1;
}

/** Cuts the picture's rectangle out of a decoded slice at mip `level`; a whole-slice ref passes through. */
export function cropToRef(picture: DecodedPicture, ref: SliceRef, level: number): DecodedPicture {
  if (typeof ref === "number") return picture;
  const x = Math.min(ref[0] >> level, picture.width - 1);
  const y = Math.min(ref[1] >> level, picture.height - 1);
  const width = Math.min(Math.max(1, ref[2] >> level), picture.width - x);
  const height = Math.min(Math.max(1, ref[3] >> level), picture.height - y);
  if (x === 0 && y === 0 && width === picture.width && height === picture.height) return picture;
  const rgba = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * picture.width + x) * 4;
    rgba.set(picture.rgba.subarray(from, from + width * 4), row * width * 4);
  }
  return { rgba, width, height };
}

/**
 * Where a picture lies in a WebP sheet (`spriteCoords` of the tree data, Path of Building 0.25 and
 * later): a rectangle in pixels of the sheet.
 */
export const SpriteRect = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
});
export type SpriteRect = z.infer<typeof SpriteRect>;

/** A picture's place in any sheet of the tree data: a DDS slice reference or a WebP rectangle. */
export const PictureRef = z.union([SliceRef, SpriteRect]);
export type PictureRef = z.infer<typeof PictureRef>;
