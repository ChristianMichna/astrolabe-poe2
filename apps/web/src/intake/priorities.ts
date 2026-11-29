import { PriorityConfig, type Priorities } from "@astrolabe/contracts/build";
import raw from "../../../../config/agents/priorities.json";

/**
 * The target build sliders (config/agents/priorities.json, the same file the planner turns into
 * objective weights). Checked when the app starts: a broken config fails loudly here.
 */
export const PRIORITIES: PriorityConfig = PriorityConfig.parse(raw);

/** The sliders at their configured start positions. */
export function defaultPriorities(config: PriorityConfig = PRIORITIES): Priorities {
  return Object.fromEntries(config.sliders.map((s) => [s.id, s.default]));
}

/**
 * Each slider's part of all positions, in percent (rounded), so the player sees the balance they
 * set. Undefined when every slider is at zero.
 */
export function prioritySharesPercent(
  priorities: Priorities,
): Record<string, number> | undefined {
  const total = Object.values(priorities).reduce((sum, v) => sum + v, 0);
  if (total <= 0) return undefined;
  return Object.fromEntries(
    Object.entries(priorities).map(([id, v]) => [id, Math.round((v / total) * 100)]),
  );
}
