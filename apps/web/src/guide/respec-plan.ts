import type { RespecPlanJob, RespecPlanView } from "@astrolabe/contracts/calc";

/*
 * Wording of the respec plan page. Nothing is calculated here: the gain of a step and every stat
 * come from the server's plan (Path of Building's calculations).
 */

type Running = Extract<RespecPlanJob, { status: "running" }>;

/** What the plan is doing now, for the progress line. */
export function respecProgressText(job: Running): string {
  switch (job.phase) {
    case "load":
      return "Path of Building is loading the two builds …";
    case "plan":
      return `Path of Building has measured ${String(job.done)} possible steps …`;
    case "measure":
      return `Path of Building is calculating the steps (${String(job.done)} of ${String(job.total)}) …`;
  }
}

/** A share of the pasted build as the page shows it: "+4.2 %", "−1.0 %"; never "0.0 %" for a real change. */
export function gainText(gain: number): string {
  const percent = gain * 100;
  if (Math.abs(percent) < 0.05) return percent < 0 ? "less than −0.1 %" : "less than +0.1 %";
  return `${percent > 0 ? "+" : "−"}${Math.abs(percent).toFixed(1)} %`;
}

/** Points the whole plan refunds and spends, from its steps. */
export function pointsOf(view: Pick<RespecPlanView, "steps">): { refunded: number; spent: number } {
  let refunded = 0;
  let spent = 0;
  for (const step of view.steps) {
    refunded += step.remove.length;
    spent += step.add.length;
  }
  return { refunded, spent };
}

/** The plain sentence about a step: what is given up and taken. */
export function stepTitle(remove: number, add: number): string {
  const part = (n: number, verb: string) =>
    `${verb} ${String(n)} ${n === 1 ? "passive" : "passives"}`;
  if (remove > 0 && add > 0) return `${part(remove, "Give up")}, take ${String(add)}`;
  return remove > 0 ? part(remove, "Give up") : part(add, "Take");
}
