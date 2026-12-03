import type { SkillProfile } from "@astrolabe/contracts/build";
import {
  ArchetypeEvaluation,
  ArchetypeEvaluationFailure,
  type ArchetypeCandidate,
  type CandidateEvaluation,
} from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { PipelineContext, PlanStep } from "../pipeline.js";

export const S3_KEY = "S3.evaluations";

/**
 * S3: skeleton build and PoB measurement per candidate, one background job
 * (a tree optimisation takes minutes). Candidates run one after another so
 * the PoB pool is not flooded. A candidate the engine cannot measure is stored with its message
 * (`ArchetypeEvaluationFailure`), never with made-up numbers, and the run goes on with the others;
 * only when no candidate can be measured does the stage fail.
 */
export function evaluationsJob(
  ctx: PipelineContext,
  profile: SkillProfile,
  candidates: readonly ArchetypeCandidate[],
): PlanStep {
  const skeleton = ctx.skeleton;
  if (skeleton === undefined) {
    return {
      kind: "blocked",
      error: {
        code: "skeleton_unavailable",
        message:
          "S3 measures skeleton builds with Path of Building. This server runs without the PoB calculation service (calc-fake), so the candidates cannot be evaluated.",
      },
    };
  }
  return {
    kind: "job",
    key: S3_KEY,
    type: "S3.evaluate",
    label: `measuring ${candidates.length} candidate builds with Path of Building`,
    run: async (runCtx) => {
      const evaluations: CandidateEvaluation[] = [];
      for (const candidate of candidates) {
        try {
          evaluations.push(
            ArchetypeEvaluation.parse(
              await skeleton.evaluate({
                request: runCtx.run.request,
                profile,
                candidate,
                ...(runCtx.progress === undefined ? {} : { onProgress: () => runCtx.progress?.() }),
              }),
            ),
          );
        } catch (error) {
          evaluations.push({
            candidateKey: candidate.key,
            failed: { message: describeFailure(error) },
          });
        }
      }
      const failures = failedCandidates(evaluations);
      if (failures.length === evaluations.length) {
        throw new Error(
          `None of the ${String(evaluations.length)} candidate builds could be measured: ${failures
            .map((f) => `${f.candidateKey}: ${f.failed.message}`)
            .join(" | ")}`,
        );
      }
      return JSON.parse(JSON.stringify(evaluations)) as JsonValue;
    },
  };
}

/** The error and its causes in one line, so the player sees what the engine said. */
function describeFailure(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error, depth = 0; e !== undefined && depth < 5; depth += 1) {
    parts.push(e instanceof Error ? e.message : String(e));
    e = e instanceof Error ? e.cause : undefined;
  }
  return parts.join(": ").slice(0, 2000) || "The candidate could not be measured";
}

/** The candidates of a stored S3 result that have no measurement; unreadable entries are skipped. */
export function failedCandidates(
  stored: JsonValue | readonly unknown[] | undefined,
): ArchetypeEvaluationFailure[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown) => {
    const parsed = ArchetypeEvaluationFailure.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}
