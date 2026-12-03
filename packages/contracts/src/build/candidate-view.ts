import { z } from "zod";
import { CalcResult } from "../calc/result.js";
import { EntityKind } from "../common/ids.js";
import { DataReleaseId } from "../common/version.js";
import { ArchetypeCandidate, ArchetypeEvaluation, ArchetypeEvaluationFailure } from "./stages.js";

/**
 * One entry of `CandidateComparisonView.unresolved` (since 0.32.0 typed by its prefix):
 * - `<kind>:<id>` – a catalog reference (`kind` is an `EntityKind`) without a display name,
 * - `calc:<calcId>` – a calculation result that is not stored (or not of the run's release),
 * - `selection:<candidateKey>` – the stored S4 pick names a candidate that is not listed; the
 *   pick is then not reported as `chosenKey`.
 */
export const CandidateUnresolved = z.union([
  z.templateLiteral([EntityKind, ":", z.string().min(1)]),
  z.templateLiteral(["calc:", z.string().min(1)]),
  z.templateLiteral(["selection:", z.string().min(1)]),
]);
export type CandidateUnresolved = z.infer<typeof CandidateUnresolved>;

/** What a `CandidateUnresolved` entry stands for. */
export type CandidateUnresolvedEntry =
  | { kind: "ref"; entityKind: EntityKind; id: string }
  | { kind: "calc"; calcId: string }
  | { kind: "selection"; candidateKey: string };

export const unresolvedRef = (kind: EntityKind, id: string): CandidateUnresolved => `${kind}:${id}`;
export const unresolvedCalc = (calcId: string): CandidateUnresolved => `calc:${calcId}`;
export const unresolvedSelection = (candidateKey: string): CandidateUnresolved =>
  `selection:${candidateKey}`;

/** Splits a valid `CandidateUnresolved` entry at its first `:` into what it stands for. */
export function parseCandidateUnresolved(entry: CandidateUnresolved): CandidateUnresolvedEntry {
  const at = entry.indexOf(":");
  const prefix = entry.slice(0, at);
  const rest = entry.slice(at + 1);
  if (prefix === "calc") return { kind: "calc", calcId: rest };
  if (prefix === "selection") return { kind: "selection", candidateKey: rest };
  return { kind: "ref", entityKind: EntityKind.parse(prefix), id: rest };
}

/**
 * The candidates of a run with everything the app window needs to compare them (server:
 * GET /api/runs/:runId/candidates): the S2 ideas, the S3 measurements of their skeleton builds,
 * the display names of the entities they refer to and the stored PoB results behind the numbers.
 * Nothing here is made up: a name or result the server does not have stays absent and is listed
 * in `unresolved`.
 */
export const CandidateComparisonView = z
  .object({
    runId: z.string().min(1),
    /** The data release the server (and so the catalog behind `names`) runs with. */
    catalogReleaseId: DataReleaseId,
    /**
     * Whether the run was made with `catalogReleaseId`. When it was not, the server resolves no
     * names (they would come from the wrong catalog) and lists every reference in `unresolved`;
     * stored results carry their own release and stay.
     */
    current: z.boolean(),
    /** The S2 candidates written so far, in order. */
    candidates: z.array(ArchetypeCandidate),
    /** The S3 measurements, one per candidate; empty until S3 is done. */
    evaluations: z.array(ArchetypeEvaluation),
    /**
     * Candidates S3 could not measure (since 0.56.0), each with the engine's message. They have no
     * entry in `evaluations`, and the player cannot pick them.
     */
    failures: z.array(ArchetypeEvaluationFailure).default([]),
    /** The candidate the player picked (S4), once the pick is stored. */
    chosenKey: z.string().min(1).optional(),
    /** Display names by `<kind>:<id>` of the entity. */
    names: z.record(z.string().min(1), z.string().min(1)),
    /** Stored calculation results by calc id, for the numbers of the evaluations and the texts. */
    results: z.record(z.string().min(1), CalcResult),
    /**
     * What the server could not resolve, each entry once (see `CandidateUnresolved`): catalog
     * references (`<kind>:<id>`), calc ids (`calc:<id>`) and a stored S4 pick of a candidate that
     * is not listed (`selection:<candidateKey>`, at most one, never together with `chosenKey`).
     */
    unresolved: z.array(CandidateUnresolved),
  })
  .superRefine((v, ctx) => {
    const keys = new Set(v.candidates.map((c) => c.key));
    if (keys.size !== v.candidates.length) {
      ctx.addIssue({
        code: "custom",
        path: ["candidates"],
        message: "candidate keys must be unique",
      });
    }
    const seen = new Set<string>();
    v.evaluations.forEach((e, i) => {
      if (!keys.has(e.candidateKey) || seen.has(e.candidateKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["evaluations", i, "candidateKey"],
          message: "each evaluation must belong to one listed candidate, once",
        });
      }
      seen.add(e.candidateKey);
    });
    v.failures.forEach((f, i) => {
      if (!keys.has(f.candidateKey) || seen.has(f.candidateKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["failures", i, "candidateKey"],
          message: "each failure must belong to one listed candidate, once, without an evaluation",
        });
      }
      seen.add(f.candidateKey);
    });
    if (v.chosenKey !== undefined && v.failures.some((f) => f.candidateKey === v.chosenKey)) {
      ctx.addIssue({
        code: "custom",
        path: ["chosenKey"],
        message: "chosenKey is a candidate that could not be measured",
      });
    }
    if (v.chosenKey !== undefined && !keys.has(v.chosenKey)) {
      ctx.addIssue({
        code: "custom",
        path: ["chosenKey"],
        message: "chosenKey is not a listed candidate",
      });
    }
    for (const [id, r] of Object.entries(v.results)) {
      if (r.calcId !== id) {
        ctx.addIssue({
          code: "custom",
          path: ["results", id],
          message: "result key must equal its calcId",
        });
      }
    }
    const unresolved = new Set<string>(v.unresolved);
    if (unresolved.size !== v.unresolved.length) {
      ctx.addIssue({
        code: "custom",
        path: ["unresolved"],
        message: "unresolved entries must be unique",
      });
    }
    const selections = v.unresolved.flatMap((u, i) => {
      const entry = parseCandidateUnresolved(u);
      return entry.kind === "selection" ? [{ i, key: entry.candidateKey }] : [];
    });
    for (const { i, key } of selections) {
      if (keys.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["unresolved", i],
          message: "a pick of a listed candidate is not unresolved",
        });
      }
    }
    if (selections.length > 1 || (selections.length > 0 && v.chosenKey !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["unresolved"],
        message: "at most one unresolved selection, and only without chosenKey",
      });
    }
    v.evaluations.forEach((e, i) => {
      for (const [profile, o] of Object.entries(e.calcs)) {
        if (
          o.status === "ok" &&
          v.results[o.calcId] === undefined &&
          !unresolved.has(`calc:${o.calcId}`)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["evaluations", i, "calcs", profile],
            message: `result ${o.calcId} is neither stored nor listed as unresolved`,
          });
        }
      }
    });
  });
export type CandidateComparisonView = z.infer<typeof CandidateComparisonView>;
