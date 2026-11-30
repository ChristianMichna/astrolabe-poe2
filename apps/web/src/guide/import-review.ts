import { z } from "zod";
import type { CalcResult } from "@astrolabe/contracts/calc";
import raw from "../../../../config/web/import-review.json";

/** The weakness checks of the import page (config/web/import-review.json), checked at start. */
const ImportReviewConfig = z.object({
  checks: z
    .array(
      z.object({
        id: z.string().min(1),
        when: z.enum(["above-zero", "below-zero"]),
        tone: z.enum(["info", "warning", "danger"]),
        title: z.string().min(1),
        text: z.string().min(1),
        stats: z.array(z.object({ stat: z.string().min(1), label: z.string().min(1) })).min(1),
      }),
    )
    .min(1),
});

export const IMPORT_REVIEW = ImportReviewConfig.parse(raw);

export type ReviewCheck = (typeof IMPORT_REVIEW)["checks"][number];

export interface ReviewFinding {
  readonly check: ReviewCheck;
  /** The stats that tripped the check; their numbers come from the result. */
  readonly stats: readonly { readonly stat: string; readonly label: string }[];
}

/**
 * What the numbers of a result say is weak. Only stats the engine reported can trip a check; a
 * missing stat is neither a finding nor 0 (`unreported` lists them so the page can say so).
 */
export function reviewResult(result: CalcResult): {
  readonly findings: readonly ReviewFinding[];
  /** Labels of the checked stats the result does not contain, so nobody reads silence as "fine". */
  readonly unreported: readonly string[];
} {
  const findings: ReviewFinding[] = [];
  const unreported = new Set<string>();
  for (const check of IMPORT_REVIEW.checks) {
    const hit = check.stats.filter(({ stat, label }) => {
      const value = result.stats[stat];
      if (value === undefined) {
        unreported.add(label);
        return false;
      }
      return check.when === "above-zero" ? value > 0 : value < 0;
    });
    if (hit.length > 0) findings.push({ check, stats: hit });
  }
  return { findings, unreported: [...unreported] };
}
