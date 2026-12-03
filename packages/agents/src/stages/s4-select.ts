import type { ArchetypeCandidate, ArchetypeEvaluationFailure } from "@astrolabe/contracts/build";
import type { PlanStep } from "../pipeline.js";

export const S4_KEY = "S4.selection";

/**
 * S4: the player picks one candidate in the Astrolabe app (an intervention
 * `chooseVariant`). Until then the run waits; no candidate is chosen on the
 * player's behalf.
 */
export function selectionWait(
  candidates: readonly ArchetypeCandidate[],
  failed: readonly ArchetypeEvaluationFailure[] = [],
): PlanStep {
  const measured = candidates.length - failed.length;
  return {
    kind: "wait_user",
    reason: [
      {
        type: "text",
        text:
          failed.length === 0
            ? `The ${candidates.length} candidate builds are measured. The player now picks one of them in the Astrolabe app; do not choose for them. Call forge_next again.`
            : `${measured} of the ${candidates.length} candidate builds are measured; the engine could not measure ${failed.map((f) => f.candidateKey).join(", ")}, so the player cannot pick ${failed.length === 1 ? "it" : "them"}. The player now picks one of the measured builds in the Astrolabe app; do not choose for them. Call forge_next again.`,
      },
    ],
  };
}

/** Stores the pick so later stages stay on it even if another pick arrives afterwards. */
export function selectionStep(candidateKey: string): PlanStep {
  return {
    kind: "server",
    key: S4_KEY,
    type: "S4.select",
    run: async () => Promise.resolve({ candidateKey }),
  };
}
