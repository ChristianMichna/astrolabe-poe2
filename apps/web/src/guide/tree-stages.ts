import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { PassiveNodeId } from "@astrolabe/contracts/common";
import type { TreeStageInput } from "@astrolabe/ui";

/**
 * The stages as the tree timeline plays them back. A stage's ascendancy nodes are not in its
 * `allocationOrder` or `respecs` (those list main tree points), so they are compared with the
 * stage before: nodes the stage adds are appended after its main tree points, nodes it no longer
 * carries are refunded with its respecs. The timeline then reports any inconsistency itself.
 */
export function treeStageInputs(stages: readonly ProgressionStage[]): TreeStageInput[] {
  let before = new Set<PassiveNodeId>();
  return stages.map((s) => {
    const now = new Set<PassiveNodeId>(s.state.tree.ascendancy);
    const added = s.state.tree.ascendancy.filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !now.has(id));
    before = now;
    return {
      key: s.key,
      label: s.label,
      levelRange: s.levelRange,
      respecs: removed.length === 0 ? s.respecs : [...s.respecs, ...removed],
      allocationOrder: added.length === 0 ? s.allocationOrder : [...s.allocationOrder, ...added],
    };
  });
}
