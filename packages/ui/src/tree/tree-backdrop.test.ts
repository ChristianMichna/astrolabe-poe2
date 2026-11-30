import { describe, expect, it } from "vitest";
import {
  StripBuilder,
  addConnection,
  connectorLook,
  effectAlpha,
  litRingRotation,
} from "./tree-backdrop";
import { arcBetween, type TreeNodeShape, type TreeNodeView } from "./tree-model";

const node = (
  id: string,
  x = 0,
  y = 0,
  extra: { shape?: TreeNodeShape; ascendancyId?: string } = {},
): TreeNodeView => ({
  id,
  name: id,
  kind: extra.shape ?? "small",
  shape: extra.shape ?? "small",
  x,
  y,
  groupId: "g1",
  stats: [],
  classStartFor: [],
  ...(extra.ascendancyId === undefined ? {} : { ascendancyId: extra.ascendancyId }),
});

const looks = {
  defaultConnector: "look-main",
  ascendancyConnector: "look-asc",
  nodeConnectors: { "own-a": "look-own" },
};

describe("connectorLook", () => {
  it("takes a node's own look first, from either end", () => {
    expect(connectorLook(node("own-a"), node("b"), looks)).toBe("look-own");
    expect(connectorLook(node("b"), node("own-a"), looks)).toBe("look-own");
  });
  it("takes the ascendancy look inside an ascendancy, else the default", () => {
    const asc = { ascendancyId: "asc-1" };
    expect(connectorLook(node("a", 0, 0, asc), node("b", 0, 0, asc), looks)).toBe("look-asc");
    expect(connectorLook(node("a"), node("b"), looks)).toBe("look-main");
  });
  it("does not read names an object already has as looks", () => {
    expect(connectorLook(node("toString"), node("b"), looks)).toBe("look-main");
  });
});

describe("effectAlpha", () => {
  it("lights the glow under a node once it is allocated", () => {
    expect(effectAlpha(node("n", 0, 0, { shape: "notable" }), true)).toBe(1);
    expect(effectAlpha(node("n", 0, 0, { shape: "notable" }), false)).toBeLessThan(0.5);
  });
  it("keeps group-centre art faint", () => {
    const art = node("d", 0, 0, { shape: "decoration" });
    expect(effectAlpha(art, true)).toBe(effectAlpha(art, false));
    expect(effectAlpha(art, true)).toBeLessThan(0.5);
  });
});

describe("litRingRotation", () => {
  it("turns the ring's mark (drawn at the top) towards the class start", () => {
    const centre = { x: 0, y: 0 };
    expect(litRingRotation(centre, { x: 0, y: -100 })).toBeCloseTo(0);
    expect(litRingRotation(centre, { x: 100, y: 0 })).toBeCloseTo(Math.PI / 2);
    expect(litRingRotation(centre, { x: 0, y: 100 })).toBeCloseTo(Math.PI);
  });
});

/** Points of a built strip as pairs. */
function points(built: { positions: Float32Array }): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < built.positions.length; i += 2) {
    out.push([built.positions[i] ?? NaN, built.positions[i + 1] ?? NaN]);
  }
  return out;
}

describe("StripBuilder", () => {
  it("draws a straight connection as one quad of the given thickness, repeated along it", () => {
    const strip = new StripBuilder(5, 40);
    strip.line({ x: 0, y: 0 }, { x: 100, y: 0 });
    const built = strip.build();
    expect(points(built)).toEqual([
      [0, 5],
      [0, -5],
      [100, 5],
      [100, -5],
    ]);
    // 100 units at a repeat of 40: the picture runs 2.5 times
    expect([...built.uvs]).toEqual([0, 0, 0, 1, 2.5, 0, 2.5, 1]);
    expect([...built.indices]).toEqual([0, 1, 2, 1, 3, 2]);
  });

  it("bends an arc along its orbit, at constant distance from the centre", () => {
    const centre = { x: 10, y: 20 };
    const arc = arcBetween({ x: 110, y: 20 }, { x: 10, y: 120 }, centre, 100);
    const strip = new StripBuilder(4, 50);
    strip.arc(arc);
    const built = strip.build();
    const pts = points(built);
    expect(pts.length).toBeGreaterThan(4);
    pts.forEach(([x, y], at) => {
      expect(Math.hypot(x - centre.x, y - centre.y)).toBeCloseTo(at % 2 === 0 ? 104 : 96);
    });
    // ends at the two nodes' angles
    expect(pts[0]?.[1]).toBeCloseTo(20);
    expect(pts.at(-1)?.[0]).toBeCloseTo(10);
    // repeats along the arc length (a quarter circle of radius 100)
    expect(built.uvs.at(-2)).toBeCloseTo((Math.PI * 50) / 50);
  });

  it("follows the short way round in both directions", () => {
    const centre = { x: 0, y: 0 };
    const clockwise = new StripBuilder(1, 10);
    clockwise.arc(arcBetween({ x: 10, y: 0 }, { x: 0, y: 10 }, centre, 10));
    const anticlockwise = new StripBuilder(1, 10);
    anticlockwise.arc(arcBetween({ x: 0, y: 10 }, { x: 10, y: 0 }, centre, 10));
    // both cover a quarter circle, so their lengths agree
    expect(clockwise.build().uvs.at(-2)).toBeCloseTo(anticlockwise.build().uvs.at(-2) ?? NaN);
    expect(clockwise.build().uvs.at(-2)).toBeCloseTo((Math.PI * 5) / 10);
  });

  it("adds a connection of the view as a line or as its arc, and skips unknown ends", () => {
    const nodes = new Map([
      ["a", node("a", 100, 0)],
      ["b", node("b", 0, 100)],
    ]);
    const line = new StripBuilder(1, 10);
    addConnection(line, { a: "a", b: "b" }, nodes);
    expect(line.build().positions).toHaveLength(8);
    const arc = new StripBuilder(1, 10);
    addConnection(
      arc,
      { a: "a", b: "b", arc: arcBetween({ x: 100, y: 0 }, { x: 0, y: 100 }, { x: 0, y: 0 }, 100) },
      nodes,
    );
    expect(arc.build().positions.length).toBeGreaterThan(8);
    const none = new StripBuilder(1, 10);
    addConnection(none, { a: "a", b: "gone" }, nodes);
    expect(none.empty).toBe(true);
  });
});
