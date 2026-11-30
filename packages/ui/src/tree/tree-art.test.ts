import { describe, expect, it } from "vitest";
import { GROUPS, sampleTree } from "./fixtures.test-util";
import { IDLE_ICON_TINT, artLook, artSizeOf, litNodes, type ArtSize } from "./tree-art";
import { buildTreeView } from "./tree-model";
import type { TreeNodeShape, TreeNodeView } from "./tree-model";

/** The size of a shape that must have art. */
function sized(shape: TreeNodeShape, ascendancyId?: string): ArtSize {
  const size = artSizeOf(view(shape, ascendancyId));
  if (size === undefined) throw new Error(`${shape} has no art size`);
  return size;
}

const view = (shape: TreeNodeShape, ascendancyId?: string): TreeNodeView => ({
  id: "Fixture/1",
  name: "Fixture node",
  kind: shape,
  shape,
  x: 0,
  y: 0,
  groupId: "g1",
  stats: [],
  classStartFor: [],
  ...(ascendancyId === undefined ? {} : { ascendancyId }),
});

describe("artSizeOf", () => {
  it("frames every node larger than its icon, from small passives to keystones", () => {
    const sizes = (["small", "attribute", "notable", "keystone"] as const).map((s) => sized(s));
    for (const size of sizes) expect(size.frame).toBeGreaterThan(size.icon);
    expect(sized("attribute")).toEqual(sized("small"));
    expect(sized("notable").icon).toBeGreaterThan(sized("small").icon);
    expect(sized("keystone").frame).toBeGreaterThan(sized("notable").frame);
  });

  it("gives ascendancy nodes their larger frames around the same icons", () => {
    const main = sized("notable");
    const ascendancy = sized("notable", "Fixture/Ascendancy");
    expect(ascendancy.icon).toBe(main.icon);
    expect(ascendancy.frame).toBeGreaterThan(main.frame);
  });

  it("shows only a frame on sockets and ascendancy starts, and no art on class starts", () => {
    expect(sized("jewelSocket").icon).toBe(0);
    expect(sized("ascendancyStart").icon).toBe(0);
    expect(artSizeOf(view("classStart"))).toBeUndefined();
    expect(artSizeOf(view("decoration"))).toBeUndefined();
  });
});

describe("litNodes and artLook", () => {
  const none = new Set<string>();
  const main = () => buildTreeView(sampleTree(), GROUPS, { include: (n) => !n.ascendancyId });

  it("lights allocated and new points, and dims the rest like Path of Building", () => {
    const lit = litNodes(main(), {
      allocated: new Set(["a"]),
      added: new Set(["b"]),
      refunded: new Set(["n"]),
    });
    expect([...lit].filter((id) => id !== "S").sort()).toEqual(["a", "b"]);
    expect(artLook(lit.has("a"))).toEqual({ tint: 0xffffff, frame: "allocated" });
    expect(artLook(lit.has("n"))).toEqual({ tint: IDLE_ICON_TINT, frame: "unallocated" });
  });

  it("lights the class start once a point next to it is taken, not before", () => {
    expect(litNodes(main(), { allocated: none, added: none, refunded: none }).has("S")).toBe(false);
    expect(
      litNodes(main(), { allocated: none, added: new Set(["a"]), refunded: none }).has("S"),
    ).toBe(true);
  });

  it("lights an ascendancy start that no build lists once its neighbour is allocated", () => {
    const inset = buildTreeView(sampleTree(), GROUPS, {
      include: (n) => n.ascendancyId === "Fake1",
    });
    expect(litNodes(inset, { allocated: new Set(["x2"]), added: none, refunded: none })).toEqual(
      new Set(["x1", "x2"]),
    );
  });
});
