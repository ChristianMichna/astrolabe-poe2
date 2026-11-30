import { describe, expect, it } from "vitest";
import { artSizeOf, type ArtSize } from "./tree-art";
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
