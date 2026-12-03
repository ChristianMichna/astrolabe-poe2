import { FORGE_PIPELINE_ID, S3_KEY, S4_KEY } from "@astrolabe/agents";
import {
  ArchetypeCandidate,
  type ArchetypeEvaluation,
  type ArchetypeEvaluationFailure,
  CandidateEvaluation,
  CandidateComparisonView,
  type CandidateUnresolved,
  unresolvedCalc,
  unresolvedRef,
  unresolvedSelection,
} from "@astrolabe/contracts/build";
import { CalcResult } from "@astrolabe/contracts/calc";
import { CalcId } from "@astrolabe/contracts/common";
import { collectCalcIds } from "@astrolabe/contracts/guide";
import { collectGuideRefs } from "@astrolabe/revalidate";
import { z } from "zod";
import { ForgeError } from "../engine/errors.js";
import type { RunRecord } from "../engine/run-record.js";
import { refName } from "../guides/guide-view.js";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";

/** Inverse of `candidateKey` from @astrolabe/agents (`S2.candidate-<n>`). */
const CANDIDATE_KEY = /^S2\.candidate-(\d+)$/;
/**
 * The forge pipeline stores one S3 result (`S3_KEY`); the PoC pipeline keys it by the measured
 * candidates (same form as in pipelines/poc-pipeline.ts).
 */
const pocS3Key = (candidateKeys: readonly string[]): string =>
  `S3.evaluate:${candidateKeys.join(",")}`;
const Selection = z.object({ candidateKey: z.string().min(1) });

function parseStored<T>(schema: z.ZodType<T>, value: unknown, key: string, what: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ForgeError("invalid_request", `Stored ${what} (${key}) of the run is not valid.`, {
    cause: parsed.error,
  });
}

/**
 * The candidates of a run with the names of what they refer to and the stored PoB results behind
 * the measured numbers. Works for the stored results of both pipelines. A name or result that is
 * not available stays absent and is listed in `unresolved`; a run of another data release gets no
 * names (an id can mean something else there). The pick is only reported when it names a
 * listed candidate; a stored S4 pick of another candidate is listed as `selection:<key>`.
 * A stored S2/S3/S4 result that is not valid, or results that do not fit together, fail the
 * whole view with `invalid_request` naming the result key; nothing is dropped.
 */
export async function buildCandidateView(
  run: RunRecord,
  catalog: CatalogPort,
  calc: CalcPort,
): Promise<CandidateComparisonView> {
  const candidates = Object.entries(run.results)
    .flatMap(([key, stored]) => {
      const index = CANDIDATE_KEY.exec(key)?.[1];
      return index === undefined ? [] : [{ index: Number(index), key, value: stored.value }];
    })
    .sort((a, b) => a.index - b.index)
    .map((c) => parseStored(ArchetypeCandidate, c.value, c.key, "candidate"));

  // Only the measurement of exactly these candidates counts; one of an earlier candidate set is
  // never shown as the current one.
  const evaluationKey = [S3_KEY, pocS3Key(candidates.map((c) => c.key))].find(
    (key) => run.results[key] !== undefined,
  );
  const stored =
    evaluationKey === undefined
      ? []
      : parseStored(
          z.array(CandidateEvaluation),
          run.results[evaluationKey]?.value,
          evaluationKey,
          "candidate measurements",
        );
  const evaluations = stored.filter((e): e is ArchetypeEvaluation => "skeleton" in e);
  const failures = stored.filter((e): e is ArchetypeEvaluationFailure => "failed" in e);

  const listed = new Set(candidates.map((c) => c.key));
  const selection = run.results[S4_KEY];
  // The forge pipeline reports a pick only once S4 stored it; the PoC pipeline has no S4 result
  // and takes the player's last choice.
  const forge = run.pipelineId === FORGE_PIPELINE_ID;
  const picked =
    selection === undefined
      ? forge
        ? undefined
        : run.interventions
            .map((i) => i.intervention)
            .filter((i) => i.kind === "chooseVariant")
            .map((i) => i.candidateKey)
            .at(-1)
      : parseStored(Selection, selection.value, S4_KEY, "selection").candidateKey;
  const chosenKey = picked !== undefined && listed.has(picked) ? picked : undefined;

  const current = run.request.dataReleaseId === catalog.dataReleaseId;
  const unresolved = new Set<CandidateUnresolved>();
  // A stored S4 pick of a candidate that is not listed is a data problem and shown as one; an
  // intervention of an earlier candidate set (after a rewind) is simply not the current pick.
  if (selection !== undefined && picked !== undefined && chosenKey === undefined) {
    unresolved.add(unresolvedSelection(picked));
  }
  const names: Record<string, string> = {};
  for (const ref of collectGuideRefs({ candidates, evaluations })) {
    const key = unresolvedRef(ref.kind, ref.id);
    if (key in names || unresolved.has(key)) continue;
    const name = current ? refName(catalog, ref.kind, ref.id) : undefined;
    if (name === undefined) unresolved.add(key);
    else names[key] = name;
  }

  const loaded = await Promise.all(
    collectCalcIds(evaluations).map(async (raw) => {
      const calcId = CalcId.safeParse(raw);
      if (!calcId.success) return { raw, result: undefined };
      try {
        return { raw, result: await calc.getResult(calcId.data) };
      } catch (error) {
        throw new ForgeError("calc_unavailable", `Could not read the stored result ${raw}.`, {
          cause: error,
        });
      }
    }),
  );
  const results: Record<string, CalcResult> = {};
  for (const { raw, result } of loaded) {
    const valid = CalcResult.safeParse(result);
    if (
      valid.success &&
      valid.data.calcId === raw &&
      valid.data.dataReleaseId === run.request.dataReleaseId
    )
      results[raw] = valid.data;
    else unresolved.add(unresolvedCalc(raw));
  }

  // The stored results can each be valid and still not fit together (e.g. a measurement of a
  // candidate that is no longer listed); that is shown as a damaged run, never trimmed.
  const view = CandidateComparisonView.safeParse({
    runId: run.runId,
    catalogReleaseId: catalog.dataReleaseId,
    current,
    candidates,
    evaluations,
    failures,
    ...(chosenKey === undefined ? {} : { chosenKey }),
    names,
    results,
    unresolved: [...unresolved],
  });
  if (view.success) return view.data;
  throw new ForgeError(
    "invalid_request",
    `Stored candidate results of run ${run.runId} do not fit together: ${view.error.issues
      .map((i) => `${i.path.join(".") || "view"}: ${i.message}`)
      .join("; ")}`,
    { cause: view.error },
  );
}
