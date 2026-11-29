/**
 * Kinds of critic issues: a contradiction inside the draft, a claim about an entity its catalog
 * entry does not support, a quantity stated in words without a calculation behind it, advice that
 * would fit any build, steps that cannot be followed in their order, and advice that does not fit
 * the player's mode or budget.
 */
export const CRITIC_ISSUE_KINDS = [
  "contradiction",
  "catalog-mismatch",
  "unbacked-quantity",
  "generic",
  "order",
  "mode-or-budget",
] as const;
export type CriticIssueKind = (typeof CRITIC_ISSUE_KINDS)[number];
