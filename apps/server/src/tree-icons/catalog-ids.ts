import { Ascendancy, PassiveNode } from "@astrolabe/contracts/catalog";
import type { TreeBackdrop, TreeIconAtlas } from "@astrolabe/contracts/guide";
import type { PobIconIndex } from "./atlas.js";
import type { BuiltBackdrop } from "./backdrop.js";
import type { CatalogPort } from "../ports/catalog.js";

/**
 * The atlas is built from Path of Building's tree data, which names nodes by their PoB id. The
 * window and the contract name them by catalog id; this re-keys the index through `pobNodeId`.
 * A catalog node without a PoB id, or whose PoB node has no picture, is listed in `missing`;
 * its frame (if PoB draws one) is kept by the same PoB id.
 */
export function withCatalogIds(index: PobIconIndex, catalog: CatalogPort): TreeIconAtlas {
  const icons: Record<string, number> = {};
  const frames: Record<string, number> = {};
  const missing: TreeIconAtlas["missing"] = [];
  for (const entry of catalog.list("passiveNode")) {
    const node = PassiveNode.safeParse(entry.entity);
    if (!node.success) continue; // already listed in `skipped` of GET /api/tree
    const pobId = node.data.pobNodeId === undefined ? undefined : String(node.data.pobNodeId);
    const cell = pobId === undefined ? undefined : index.icons[pobId];
    if (cell === undefined) missing.push(node.data.id);
    else icons[node.data.id] = cell;
    const frame = pobId === undefined ? undefined : index.frames[pobId];
    if (frame !== undefined) frames[node.data.id] = frame;
  }
  const { cell, columns, width, height, frameSets } = index;
  return { cell, columns, width, height, icons, missing, frameSets, frames };
}

/**
 * PoB's ascendancy name per catalog ascendancy id: through a node of the ascendancy (the start
 * node first) whose PoB node names it. An ascendancy no PoB node names is absent; nothing is
 * matched by display name.
 */
export function pobAscendancyNames(
  built: Pick<BuiltBackdrop, "ascendancyOfNode">,
  catalog: CatalogPort,
): Map<string, string> {
  const pobIdOf = new Map<string, string>();
  for (const entry of catalog.list("passiveNode")) {
    const node = PassiveNode.safeParse(entry.entity);
    if (node.success && node.data.pobNodeId !== undefined) {
      pobIdOf.set(node.data.id, String(node.data.pobNodeId));
    }
  }
  const names = new Map<string, string>();
  for (const entry of catalog.list("ascendancy")) {
    const ascendancy = Ascendancy.safeParse(entry.entity);
    if (!ascendancy.success) continue;
    const nodeIds = [
      ...(ascendancy.data.startNodeId === undefined ? [] : [ascendancy.data.startNodeId]),
      ...ascendancy.data.nodeIds,
    ];
    for (const id of nodeIds) {
      const pobId = pobIdOf.get(id);
      const name = pobId === undefined ? undefined : built.ascendancyOfNode[pobId];
      if (name !== undefined) {
        names.set(ascendancy.data.id, name);
        break;
      }
    }
  }
  return names;
}

/** Entries of PoB's backdrop index that no catalog entity matched (they are not drawn). */
export interface UnmatchedBackdrop {
  /** PoB node ids with an effect picture or a look of their own. */
  readonly nodes: readonly string[];
  /** PoB ascendancy names with a portrait place. */
  readonly ascendancies: readonly string[];
}

/**
 * Re-keys the backdrop index from PoB's node ids and ascendancy names to catalog ids: node effects
 * and node looks through `pobNodeId`, ascendancies as `pobAscendancyNames` matches them. What no
 * catalog entity matches is returned as `unmatched`, so the caller can report it.
 */
export function withCatalogBackdrop(
  built: BuiltBackdrop,
  catalog: CatalogPort,
): { backdrop: TreeBackdrop; unmatched: UnmatchedBackdrop } {
  const { index } = built;
  const nodeEffects: Record<string, number> = {};
  const nodeConnectors: Record<string, string> = {};
  const matchedNodes = new Set<string>();
  for (const entry of catalog.list("passiveNode")) {
    const node = PassiveNode.safeParse(entry.entity);
    if (!node.success || node.data.pobNodeId === undefined) continue;
    const pobId = String(node.data.pobNodeId);
    const effect = Object.hasOwn(index.nodeEffects, pobId) ? index.nodeEffects[pobId] : undefined;
    if (effect !== undefined) nodeEffects[node.data.id] = effect;
    const look = Object.hasOwn(index.nodeConnectors, pobId)
      ? index.nodeConnectors[pobId]
      : undefined;
    if (look !== undefined) nodeConnectors[node.data.id] = look;
    if (effect !== undefined || look !== undefined) matchedNodes.add(pobId);
  }
  const ascendancies: Record<string, { x: number; y: number; size: number }> = {};
  const matchedAscendancies = new Set<string>();
  for (const [id, name] of pobAscendancyNames(built, catalog)) {
    const place = Object.hasOwn(index.ascendancies, name) ? index.ascendancies[name] : undefined;
    if (place === undefined) continue;
    ascendancies[id] = place;
    matchedAscendancies.add(name);
  }
  const nodes = [
    ...new Set([...Object.keys(index.nodeEffects), ...Object.keys(index.nodeConnectors)]),
  ].filter((id) => !matchedNodes.has(id));
  return {
    backdrop: { ...index, nodeEffects, nodeConnectors, ascendancies },
    unmatched: {
      nodes,
      ascendancies: Object.keys(index.ascendancies).filter((n) => !matchedAscendancies.has(n)),
    },
  };
}
