import type { BuildState } from "@astrolabe/contracts/build";
import type { PassiveNode } from "@astrolabe/contracts/catalog";
import type { PassiveNodeId } from "@astrolabe/contracts/common";
import type { TreeGraph } from "@astrolabe/optimizer";

/**
 * The catalog's line format for a granted skill, "Grants Skill: [Level <n> ]<name>" (the same text
 * the data pipeline resolves on unique lines, `uniqueLines.grantsPattern`). Passive node lines carry
 * no resolved gem id yet, so the name is matched here; a name several gems share is never guessed.
 */
const GRANTS_SKILL = /^Grants Skill:\s*(?:Level\s+\S+\s+)?(.+?)\s*$/i;

/** A node that grants a skill of the build, or one whose granted name is not unique. */
export interface GrantingNodes {
  nodes: PassiveNodeId[];
  /** Nodes whose granted skill name several catalog gems share: not required, the caller warns. */
  ambiguous: { nodeId: PassiveNodeId; name: string }[];
}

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
  gemsNamed: (name: string) => number,
): GrantingNodes {
  const used = new Set<string>();
  for (const skill of state.skills) {
    const name = gemName(skill.gem.gemId);
    if (name !== undefined) used.add(name.toLowerCase());
  }
  const out: GrantingNodes = { nodes: [], ambiguous: [] };
  if (used.size === 0) return out;
  for (const node of nodes) {
    for (const line of node.stats) {
      const name = GRANTS_SKILL.exec(line.text)?.[1];
      if (name === undefined || !used.has(name.toLowerCase())) continue;
      if (gemsNamed(name) > 1) {
        out.ambiguous.push({ nodeId: node.id as PassiveNodeId, name });
      } else {
        out.nodes.push(node.id as PassiveNodeId);
      }
      break;
    }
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
