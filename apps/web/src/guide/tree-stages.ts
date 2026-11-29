import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { TreeStageInput } from "@astrolabe/ui";

/**
 * The stages as the tree timeline plays them back. A stage's ascendancy nodes are not in its
 * `allocationOrder` (that lists main tree points), so the nodes a stage adds to the ascendancy are
 * appended after its main tree points; nodes of an earlier stage are not allocated twice.
 */
export function treeStageInputs(stages: readonly ProgressionStage[]): TreeStageInput[] {
  const seen = new Set<string>();
  return stages.map((s) => {
    const fresh = s.state.tree.ascendancy.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    return {
      key: s.key,
      label: s.label,
      levelRange: s.levelRange,
      respecs: s.respecs,
      allocationOrder: fresh.length === 0 ? s.allocationOrder : [...s.allocationOrder, ...fresh],
    };
  });
}
