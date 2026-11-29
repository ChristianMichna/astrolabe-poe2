import type { UnsupportedMod, UnsupportedModSource } from "@astrolabe/contracts/calc";
import type { CatalogPort } from "../ports/catalog.js";

/** One line the engine does not calculate, with its sources as one readable phrase for Claude. */
export interface UnsupportedModFrom {
  line: string;
  from: string;
}

/**
 * PoB names the slot of a jewel in the passive tree "Jewel <node id>" (apps/calc README); the
 * catalog id of a passive node is that PoB node id. A slot of this form names its socket only when
 * the catalog has the node.
 */
const TREE_JEWEL_SLOT = /^Jewel (\S+)$/;

function describeSource(catalog: CatalogPort, src: UnsupportedModSource): string {
  if (src.kind === "item") {
    const socketId = TREE_JEWEL_SLOT.exec(src.slot)?.[1];
    const socket =
      socketId === undefined ? undefined : catalog.get({ kind: "passiveNode", id: socketId });
    return socket === undefined ? `the item in ${src.slot}` : `the jewel in socket ${socket.name}`;
  }
  const name = catalog.get({ kind: "passiveNode", id: src.nodeId })?.name;
  // A node id the catalog does not know is said as such, never replaced by a guessed name.
  return name === undefined
    ? `the passive ${src.nodeId} (not in the catalog)`
    : `the passive ${name}`;
}

/**
 * The sources of each line in the wording of the G2 finding ("the item in X, the passive Y and
 * the jewel in socket Z"), names from the catalog. Same order as the engine's list.
 */
export function unsupportedModsFrom(
  catalog: CatalogPort,
  mods: readonly UnsupportedMod[],
): UnsupportedModFrom[] {
  return mods.map(({ line, sources }) => {
    const named = sources.map((src) => describeSource(catalog, src));
    const last = named.pop() ?? "";
    return { line, from: named.length === 0 ? last : `${named.join(", ")} and ${last}` };
  });
}
