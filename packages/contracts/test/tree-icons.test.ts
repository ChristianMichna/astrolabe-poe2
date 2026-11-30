import { describe, expect, it } from "vitest";
import { TreeBackdrop, TreeIconAtlas } from "../src/guide/tree.js";

const atlas = {
  cell: 96,
  columns: 4,
  width: 384,
  height: 192,
  icons: { "123": 0, "456": 5 },
  missing: ["789"],
};
const bad = (patch: Record<string, unknown>) => TreeIconAtlas.safeParse({ ...atlas, ...patch });

describe("TreeIconAtlas", () => {
  it("accepts an index with missing icons listed, and an empty one", () => {
    expect(TreeIconAtlas.parse(atlas).missing).toEqual(["789"]);
    expect(bad({ icons: {}, missing: [] }).success).toBe(true);
  });
  it("rejects a negative cell index and an empty node id", () => {
    expect(bad({ icons: { "123": -1 } }).success).toBe(false);
    expect(bad({ icons: { "": 0 } }).success).toBe(false);
    expect(bad({ missing: [""] }).success).toBe(false);
  });
  it("rejects zero, fractional and missing sizes", () => {
    for (const field of ["cell", "columns", "width", "height"]) {
      expect(bad({ [field]: 0 }).success).toBe(false);
      expect(bad({ [field]: 1.5 }).success).toBe(false);
      expect(bad({ [field]: undefined }).success).toBe(false);
    }
  });
  it("rejects sizes that contradict each other", () => {
    expect(bad({ width: 380 }).success).toBe(false);
    expect(bad({ height: 100 }).success).toBe(false);
  });
  it("rejects a cell outside the picture", () => {
    expect(bad({ icons: { "123": 8 } }).success).toBe(false);
    expect(bad({ icons: { "123": 7 } }).success).toBe(true);
  });
  it("rejects a node that is missing twice or missing and pictured", () => {
    expect(bad({ missing: ["789", "789"] }).success).toBe(false);
    expect(bad({ missing: ["123"] }).success).toBe(false);
  });
  it("defaults frames to none, so an index without them still reads", () => {
    const parsed = TreeIconAtlas.parse(atlas);
    expect(parsed.frameSets).toEqual([]);
    expect(parsed.frames).toEqual({});
  });
  it("accepts frames that point at cells and sets inside the picture", () => {
    const parsed = TreeIconAtlas.parse({
      ...atlas,
      frameSets: [{ unallocated: 1, canAllocate: 2, allocated: 3 }],
      frames: { "123": 0, "789": 0 },
    });
    expect(Object.values(parsed.frames)).toEqual([0, 0]);
  });
  it("rejects a frame cell outside the picture and an unknown frame set", () => {
    const frameSets = [{ unallocated: 1, canAllocate: 2, allocated: 3 }];
    expect(
      bad({ frameSets: [{ unallocated: 1, canAllocate: 8, allocated: 3 }], frames: {} }).success,
    ).toBe(false);
    expect(bad({ frameSets, frames: { "123": 1 } }).success).toBe(false);
    expect(bad({ frameSets, frames: { "123": -1 } }).success).toBe(false);
    expect(bad({ frameSets: [{ unallocated: 1, allocated: 3 }] }).success).toBe(false);
  });
});

describe("TreeBackdrop", () => {
  const rect = (x: number, y: number, width = 10, height = 10) => ({ x, y, width, height });
  const image = { length: 1435, width: 29 };
  const backdrop = {
    width: 100,
    height: 50,
    tile: rect(0, 0),
    centre: {
      x: 0,
      y: 0,
      portraitSize: 1500,
      ring: rect(10, 0),
      ringSize: 2000,
      litRing: rect(20, 0),
      litRingSize: 2000,
    },
    effects: [rect(30, 0), rect(90, 40)],
    nodeEffects: { "123": 1 },
    connectors: {
      Character: { normal: image, intermediate: image, active: image },
      CharacterAscendancy: { normal: image, intermediate: image, active: image },
    },
    defaultConnector: "Character",
    ascendancyConnector: "CharacterAscendancy",
    nodeConnectors: { "456": "CharacterAscendancy" },
    ascendancies: { deadeye: { x: 15451.7, y: 1623.2, size: 1500 } },
    missing: [],
  };
  const bad = (patch: Record<string, unknown>) =>
    TreeBackdrop.safeParse({ ...backdrop, ...patch }).success;

  it("accepts a complete backdrop", () => {
    expect(TreeBackdrop.parse(backdrop).nodeEffects).toEqual({ "123": 1 });
  });
  it("rejects a rectangle outside the picture", () => {
    expect(bad({ tile: rect(95, 0) })).toBe(false);
    expect(bad({ effects: [rect(0, 45)] })).toBe(false);
    expect(bad({ centre: { ...backdrop.centre, litRing: rect(0, 41) } })).toBe(false);
  });
  it("rejects an effect index without an effect", () => {
    expect(bad({ nodeEffects: { "123": 2 } })).toBe(false);
    expect(bad({ nodeEffects: { "123": -1 } })).toBe(false);
  });
  it("rejects a connector look that is not listed", () => {
    expect(bad({ defaultConnector: "Other" })).toBe(false);
    expect(bad({ ascendancyConnector: "Other" })).toBe(false);
    expect(bad({ nodeConnectors: { "456": "Other" } })).toBe(false);
  });
  it("rejects a connector look whose name does not fit a URL", () => {
    const connectors = { ...backdrop.connectors, "../x": backdrop.connectors.Character };
    expect(bad({ connectors })).toBe(false);
  });
  it("rejects connector sizes that are not positive", () => {
    const zero = { normal: { length: 0, width: 29 }, intermediate: image, active: image };
    expect(bad({ connectors: { ...backdrop.connectors, Character: zero } })).toBe(false);
  });
});
