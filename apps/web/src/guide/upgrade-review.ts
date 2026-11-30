import type {
  PobUpgradeJob,
  PobUpgradeView,
  ReviewPathStep,
  ReviewUpgrade,
} from "@astrolabe/contracts/calc";
import { GUIDE_STATS } from "./guide-stats";
import { IMPORT_REVIEW } from "./import-review";

/*
 * Wording of the build review's upgrade paths (F-18). Nothing here makes a number: the page
 * shows PoB's measurements and market prices as the server sent them; this only says which way
 * they went and names the stats.
 */

/** The label of a PoB output: the guide's stat list, then the review checks, then its PoB name. */
export function statLabel(stat: string): string {
  return (
    GUIDE_STATS.stats.find((s) => s.stat === stat)?.label ??
    IMPORT_REVIEW.checks.flatMap((c) => c.stats).find((s) => s.stat === stat)?.label ??
    stat
  );
}

/** What a running review is doing, as one line. */
export function progressText(job: Extract<PobUpgradeJob, { status: "running" }>): string {
  const of = job.total > 0 ? `: ${String(job.done)} of ${String(job.total)}` : "";
  switch (job.phase) {
    case "prices":
      return "Looking up market prices …";
    case "screen":
      return `Trying items in your gear slots${of}`;
    case "measure":
      return `Calculating the best items in full${of}`;
    case "path":
      return `Measuring the upgrade path step by step${of}`;
  }
}

/** One measured item, told apart by slot, unique and variant (variants are measured apart). */
export function upgradeKey(u: {
  readonly slot: string;
  readonly uniqueId: string;
  readonly variant?: string | undefined;
}): string {
  return `${u.slot}\n${u.uniqueId}\n${u.variant ?? ""}`;
}

/**
 * A change smaller than this share of the value before is noise of the calculation, not an
 * effect the sentence names.
 */
const NEGLIGIBLE_SHARE = 1e-6;

export interface StepEffect {
  /**
   * What got better with this step, as phrases ("raises X", or "lowers X" for an output the
   * weights want small), and labels of the weighted outputs that got worse.
   */
  readonly improved: readonly string[];
  readonly worsened: readonly string[];
  /** Labels of guard stats that were a weakness before this step and are none after it. */
  readonly fixed: readonly string[];
}

function weak(when: "above-zero" | "below-zero", value: number | undefined): boolean {
  if (value === undefined) return false;
  return when === "above-zero" ? value > 0 : value < 0;
}

/**
 * Which way one step moved the build, from PoB's measurement before and after it (the previous
 * step, or the build itself). A failed step moved nothing that is known.
 */
export function stepEffect(view: PobUpgradeView, index: number): StepEffect | undefined {
  if (view.path.status !== "ok") return undefined;
  const step = view.path.steps[index];
  if (step?.after.status !== "ok") return undefined;
  const before = index === 0 ? view.base.stats : previousStats(view.path.steps, index);
  if (before === undefined) return undefined;
  const after = step.after.measurement.stats;
  const improved: string[] = [];
  const worsened: string[] = [];
  for (const [stat, weight] of Object.entries(view.weights)) {
    const a = after[stat];
    const b = before[stat];
    if (a === undefined || b === undefined || weight === 0) continue;
    if (Math.abs(a - b) <= Math.abs(b) * NEGLIGIBLE_SHARE) continue;
    const label = statLabel(stat);
    if (Math.sign(weight) * (a - b) > 0) improved.push(`${a > b ? "raises" : "lowers"} ${label}`);
    else worsened.push(label);
  }
  const fixed = view.guards
    .filter((g) => weak(g.when, before[g.stat]) && !weak(g.when, after[g.stat]))
    .map((g) => statLabel(g.stat));
  return { improved, worsened, fixed };
}

function previousStats(
  steps: readonly ReviewPathStep[],
  index: number,
): Readonly<Record<string, number>> | undefined {
  const previous = steps[index - 1];
  return previous?.after.status === "ok" ? previous.after.measurement.stats : undefined;
}

/** One sentence for a step: what it improves, fixes and costs. */
export function effectText(effect: StepEffect): string {
  const parts = [
    effect.improved.join(" and "),
    effect.fixed.length > 0 ? `fixes ${effect.fixed.join(", ")}` : "",
    effect.worsened.length > 0 ? `costs some ${effect.worsened.join(" and ")}` : "",
  ].filter((p) => p !== "");
  if (parts.length === 0) return "";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The measured items that are not steps of the path, in the server's order. */
export function otherUpgrades(view: PobUpgradeView): ReviewUpgrade[] {
  const onPath = new Set(view.path.status === "ok" ? view.path.steps.map(upgradeKey) : []);
  return view.upgrades.filter((u) => !onPath.has(upgradeKey(u)));
}

/** How many candidates were not checked, over all reasons. */
export function notCheckedCount(view: PobUpgradeView): number {
  return view.notChecked.reduce((sum, n) => sum + n.count, 0);
}
