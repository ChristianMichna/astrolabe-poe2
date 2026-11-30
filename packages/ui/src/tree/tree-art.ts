import type { TreeNodeView } from "./tree-model";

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
