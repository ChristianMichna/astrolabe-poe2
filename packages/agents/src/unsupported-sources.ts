import type { UnsupportedModSource } from "@astrolabe/contracts/calc";
import type { CatalogPort } from "./ports.js";

/**
 * PoB names the slot of a jewel in the passive tree "Jewel <node id>" (apps/calc README); the
 * catalog id of a passive node is that PoB node id. A slot of this form names its socket only when
 * the catalog has the node with a name.
 */
const TREE_JEWEL_SLOT = /^Jewel (\S+)$/;

function describeSource(catalog: CatalogPort, src: UnsupportedModSource): string {
  if (src.kind === "item") {
    const socketId = TREE_JEWEL_SLOT.exec(src.slot)?.[1];
    const socket =
      socketId === undefined ? undefined : catalog.get({ kind: "passiveNode", id: socketId })?.name;
    return socket === undefined ? `the item in ${src.slot}` : `the jewel in socket ${socket}`;
  }
  const node = catalog.get({ kind: "passiveNode", id: src.nodeId });
  // A node the catalog lacks or does not name is said as such, never replaced by a guessed name.
  if (node === undefined) return `the passive ${src.nodeId} (not in the catalog)`;
  return node.name === undefined
    ? `the passive ${src.nodeId} (no catalog name)`
    : `the passive ${node.name}`;
}

/**
 * The sources of one line PoB does not calculate as one phrase ("the item in X, the passive Y and
 * the jewel in socket Z"), names from the catalog, in the engine's order; "" without sources.
 * Shared wording of the G2 finding and of what calc_evaluate tells Claude.
 */
export function describeUnsupportedSources(
  catalog: CatalogPort,
  sources: readonly UnsupportedModSource[],
): string {
  const named = sources.map((src) => describeSource(catalog, src));
  const last = named.pop() ?? "";
  return named.length === 0 ? last : `${named.join(", ")} and ${last}`;
}
