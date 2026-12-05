import type { GuideEdit, GuideEditMeasure } from "@astrolabe/contracts/guide";
import { GUIDE_STATS } from "./guide-stats";

/* What the hand-edit panel shows about a change (F-17); the numbers are PoB's, only chosen here. */

/** The same place in the guide: a new pick there replaces the older one. */
export function samePlace(a: GuideEdit, b: GuideEdit): boolean {
  if (a.kind === "gem" && b.kind === "gem") {
    return (
      a.stageKey === b.stageKey && a.skillKey === b.skillKey && a.supportIndex === b.supportIndex
    );
  }
  if (a.kind === "item" && b.kind === "item")
    return a.budgetTier === b.budgetTier && a.slot === b.slot;
  return false;
}

/** A pick for a place replaces the pick that was there. */
export function withEdit(edits: readonly GuideEdit[], next: GuideEdit): GuideEdit[] {
  return [...edits.filter((e) => !samePlace(e, next)), next];
}

export interface MeasuredRow {
  readonly label: string;
  readonly before: number | undefined;
  readonly after: number;
}

/** The configured stats that changed, in config order, and how many other outputs changed. */
export function changedRows(measure: GuideEditMeasure): { rows: MeasuredRow[]; others: number } {
  const rows = GUIDE_STATS.stats.flatMap((s) => {
    const after = measure.after[s.stat];
    if (after === undefined) return [];
    return [{ label: s.label, before: measure.before?.[s.stat], after }];
  });
  const shown = new Set<string>(GUIDE_STATS.stats.map((s) => s.stat));
  const others = Object.keys(measure.after).filter((k) => !shown.has(k)).length;
  return { rows, others };
}
