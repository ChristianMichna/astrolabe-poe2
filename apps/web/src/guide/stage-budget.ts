import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";

/*
 * Which gear budget tier belongs to a progression stage, so one stage picker drives the stage
 * text, the passive tree and the gear together. The stage's own `budgetTier` wins; without it the
 * player's request decides (campaign stages use the leveling budget, endgame stages the endgame
 * budget). A tier the gear plan does not contain is no answer: the gear then keeps its own choice.
 */
export function budgetTierOf(
  stage: Pick<ProgressionStage, "kind" | "budgetTier"> | undefined,
  view: GuideView,
): string | undefined {
  if (stage === undefined) return undefined;
  const { budget } = view.guide.request;
  const wanted = stage.budgetTier ?? (stage.kind === "endgame" ? budget.endgame : budget.leveling);
  return view.guide.gear.tiers.some((t) => t.budgetTier === wanted) ? wanted : undefined;
}

/** The stages that use a budget tier, in guide order ("Act 1 – Act 5"); empty when none does. */
export function stagesOfTier(
  tier: string,
  stages: readonly ProgressionStage[],
  view: GuideView,
): ProgressionStage[] {
  return stages.filter((s) => budgetTierOf(s, view) === tier);
}

/** A short span of stage labels: "Act 1", "Act 1 – Act 5". */
export function stageSpan(stages: readonly ProgressionStage[]): string | undefined {
  const first = stages[0];
  const last = stages[stages.length - 1];
  if (first === undefined || last === undefined) return undefined;
  return first === last ? first.label : `${first.label} – ${last.label}`;
}
