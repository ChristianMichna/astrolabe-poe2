import { describe, expect, it } from "vitest";
import { cropToRef, levelForRef, SliceRef, sliceOf } from "../src/tree-icons/slice-ref.js";

const picture = (width: number, height: number) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at++) rgba.set([at % 256, 0, 0, 255], at * 4);
  return { rgba, width, height };
};

describe("SliceRef (PoB 0.24 ddsCoords)", () => {
  it("accepts a slice number and a rectangle with its slice", () => {
    expect(SliceRef.parse(3)).toBe(3);
    expect(sliceOf(SliceRef.parse([0, 0, 90, 90, 2]))).toBe(2);
    expect(() => SliceRef.parse([0, 0, 0, 90, 2])).toThrow();
    expect(() => SliceRef.parse("x")).toThrow();
  });

  it("passes a whole-slice ref through and cuts a rectangle out", () => {
    const whole = picture(8, 8);
    expect(cropToRef(whole, 1, 0)).toBe(whole);
    const cut = cropToRef(whole, [2, 4, 3, 2, 1], 0);
    expect([cut.width, cut.height]).toEqual([3, 2]);
    // first pixel of the cut is pixel (2, 4) of the slice
    expect(cut.rgba[0]).toBe(4 * 8 + 2);
  });

  it("scales the rectangle with the mip level and stays inside the picture", () => {
    const level1 = picture(4, 4);
    const cut = cropToRef(level1, [2, 2, 4, 4, 1], 1);
    expect([cut.width, cut.height]).toEqual([2, 2]);
    const clamped = cropToRef(level1, [6, 6, 8, 8, 1], 1);
    expect(clamped.width).toBeGreaterThanOrEqual(1);
    expect(clamped.width).toBeLessThanOrEqual(4);
  });

  it("picks the mip level from the rectangle, not the sheet", () => {
    const sheet = { width: 4008, height: 4008, mips: 6 };
    expect(levelForRef(sheet, 1, 1000)).toBe(3);
    expect(levelForRef(sheet, [0, 0, 90, 90, 1], 1000)).toBe(0);
    expect(levelForRef(sheet, [0, 0, 3999, 3999, 1], 1000)).toBe(2);
  });
});
