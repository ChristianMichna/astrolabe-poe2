import type { BuildState } from "@astrolabe/contracts/build";
import type { PassiveNode } from "@astrolabe/contracts/catalog";
import type { PassiveNodeId } from "@astrolabe/contracts/common";
import type { TreeGraph } from "@astrolabe/optimizer";

/** "Grants Skill: <name>" or "Grants Skill: Level <n> <name>" on a passive node. */
const GRANTS_SKILL = /^Grants Skill:\s*(?:Level\s+\S+\s+)?(.+?)\s*$/i;

/**
 * Passive nodes that grant a skill the build uses: a node whose line "Grants Skill: <name>" names
 * a skill gem of the state's setups. The tree searches measure the main skill only, so such a node
 * (an ascendancy notable that grants a minion, for instance) never wins on its own measured gain;
 * without it the setup's skill would not exist in game although PoB still calculates the gem.
 */
export function skillGrantingNodes(
  nodes: readonly PassiveNode[],
  state: BuildState,
  gemName: (gemId: string) => string | undefined,
): PassiveNodeId[] {
  const used = new Set<string>();
  for (const skill of state.skills) {
    const name = gemName(skill.gem.gemId);
    if (name !== undefined) used.add(name.toLowerCase());
  }
  if (used.size === 0) return [];
  const out: PassiveNodeId[] = [];
  for (const node of nodes) {
    const grants = node.stats.some((line) => {
      const match = GRANTS_SKILL.exec(line.text);
      return match?.[1] !== undefined && used.has(match[1].toLowerCase());
    });
    if (grants) out.push(node.id as PassiveNodeId);
  }
  return out;
}

/**
 * `nodeIds` with the paths to the `first` nodes in front: every node on the path from the start to
 * a first node (through `nodeIds` only) comes before the others, so a stage with few points takes
 * the granting node before anything else. Nodes the path cannot reach keep their place.
 */
export function withPathsFirst(
  graph: TreeGraph,
  nodeIds: readonly string[],
  first: readonly string[],
): string[] {
  const inSet = new Set(nodeIds);
  const targets = first.filter((id) => inSet.has(id));
  if (targets.length === 0) return [...nodeIds];
  const blocked = new Set<string>();
  for (const id of graph.ids()) if (!inSet.has(id)) blocked.add(id);
  const reached = graph.search(new Set([graph.start]), blocked, graph.size);
  const front: string[] = [];
  for (const id of targets) {
    if (!reached.has(id)) continue;
    for (const step of graph.pathTo(id, reached)) if (!front.includes(step)) front.push(step);
  }
  return [...front, ...nodeIds.filter((id) => !front.includes(id))];
}
