import { describe, expect, it } from "vitest";
import { TreeBackdrop } from "../src/guide/tree.js";

// Fantasy values: the schema is checked, not the engine's art.
const rect = (x: number, y: number, width = 10, height = 10) => ({ x, y, width, height });
const image = { length: 300, width: 12 };
const look = { normal: image, intermediate: image, active: image };
const backdrop = {
  width: 100,
  height: 50,
  tile: rect(0, 0),
  centre: {
    x: 0,
    y: 0,
    portraitSize: 700,
    ring: rect(10, 0),
    ringSize: 900,
    litRing: rect(20, 0),
    litRingSize: 900,
  },
  effects: [rect(30, 0), rect(90, 40)],
  nodeEffects: { "node-a": 1 },
  connectors: { "look-a": look, "look-b": look },
  defaultConnector: "look-a",
  ascendancyConnector: "look-b",
  nodeConnectors: { "node-b": "look-b" },
  ascendancies: { "asc-a": { x: 1200, y: -300, size: 700 } },
  missing: [],
};
const bad = (patch: Record<string, unknown>) =>
  TreeBackdrop.safeParse({ ...backdrop, ...patch }).success;

describe("TreeBackdrop", () => {
  it("accepts a complete backdrop", () => {
    expect(TreeBackdrop.parse(backdrop).nodeEffects).toEqual({ "node-a": 1 });
  });
  it("rejects a rectangle outside the picture", () => {
    expect(bad({ tile: rect(95, 0) })).toBe(false);
    expect(bad({ effects: [rect(0, 45)] })).toBe(false);
    expect(bad({ centre: { ...backdrop.centre, ring: rect(91, 0) } })).toBe(false);
    expect(bad({ centre: { ...backdrop.centre, litRing: rect(0, 41) } })).toBe(false);
    expect(bad({ tile: rect(90, 40) })).toBe(true);
  });
  it("rejects an effect index without an effect", () => {
    expect(bad({ nodeEffects: { "node-a": 2 } })).toBe(false);
    expect(bad({ nodeEffects: { "node-a": -1 } })).toBe(false);
  });
  it("rejects a connector look that is not listed", () => {
    expect(bad({ defaultConnector: "look-c" })).toBe(false);
    expect(bad({ ascendancyConnector: "look-c" })).toBe(false);
    expect(bad({ nodeConnectors: { "node-b": "look-c" } })).toBe(false);
  });
  it("rejects names an object already has, so a lookup cannot reach its members", () => {
    for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__", "prototype"]) {
      expect(bad({ defaultConnector: name })).toBe(false);
      expect(bad({ nodeConnectors: { "node-b": name } })).toBe(false);
    }
    expect(bad({ connectors: { ...backdrop.connectors, toString: look } })).toBe(false);
  });
  it("rejects a connector look whose name does not fit a URL", () => {
    expect(bad({ connectors: { ...backdrop.connectors, "../x": look } })).toBe(false);
  });
  it("rejects connector sizes that are not positive", () => {
    const zero = { ...look, normal: { length: 0, width: 12 } };
    expect(bad({ connectors: { ...backdrop.connectors, "look-a": zero } })).toBe(false);
  });
  it("rejects a missing picture listed twice", () => {
    expect(bad({ missing: ["pic-a", "pic-a"] })).toBe(false);
    expect(bad({ missing: ["pic-a", "pic-b"] })).toBe(true);
  });
});
