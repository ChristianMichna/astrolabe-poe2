import type { PassiveTreeView, TreeNodeView } from "./tree-model";
import { implicitStarts, type EdgeHighlight } from "./tree-edges";

/**
 * Half extents in tree units of a node's icon and frame, as Path of Building draws them
 * (PassiveTree.lua, GetNodeTargetSize, v0.23.1; its DrawAsset doubles the size). Sockets and
 * ascendancy starts show their frame only. Class starts are not listed: Path of Building draws
 * class art there, Astrolabe its own rosette with the class icon.
 */
export interface ArtSize {
  readonly icon: number;
  readonly frame: number;
}
export function artSizeOf(n: TreeNodeView): ArtSize | undefined {
  const ascendancy = n.ascendancyId !== undefined;
  switch (n.shape) {
    case "small":
    case "attribute":
      return ascendancy ? { icon: 37, frame: 80 } : { icon: 37, frame: 54 };
    case "notable":
      return ascendancy ? { icon: 54, frame: 100 } : { icon: 54, frame: 80 };
    case "keystone":
      return { icon: 82, frame: 120 };
    case "jewelSocket":
      return { icon: 0, frame: 76 };
    case "ascendancyStart":
      return { icon: 0, frame: 24 };
    default:
      return undefined;
  }
}

/**
 * Brightness of an icon that is not allocated: Path of Building draws it at half brightness
 * (PassiveTreeView.lua, LessLuminance, v0.23.1); frames show their own unallocated art.
 */
export const IDLE_ICON_TINT = 0x808080;
const LIT_ICON_TINT = 0xffffff;

/**
 * Nodes whose art shows as allocated: allocated and new points, ascendancy starts next to an
 * allocation (see `implicitStarts`) and a class start once a point next to it is allocated.
 */
export function litNodes(view: PassiveTreeView, h: EdgeHighlight): ReadonlySet<string> {
  const lit = new Set<string>([...h.allocated, ...h.added, ...implicitStarts(view, h)]);
  for (const n of view.nodes.values()) {
    if (n.shape !== "classStart") continue;
    const neighbours = view.neighbours.get(n.id) ?? [];
    if (neighbours.some((id) => h.allocated.has(id) || h.added.has(id))) lit.add(n.id);
  }
  return lit;
}

/** Icon tint and frame state of a node's art. */
export function artLook(lit: boolean): { tint: number; frame: "allocated" | "unallocated" } {
  return lit
    ? { tint: LIT_ICON_TINT, frame: "allocated" }
    : { tint: IDLE_ICON_TINT, frame: "unallocated" };
}
