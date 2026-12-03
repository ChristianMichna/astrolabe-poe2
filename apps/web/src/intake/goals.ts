import {
  MAX_PLAYSTYLE_GOALS,
  type BuildRequest,
  type PlaystyleGoal,
  type PlaystyleGoalChoice,
  type Priorities,
  type PriorityConfig,
} from "@astrolabe/contracts/build";
import { PRIORITIES, defaultPriorities } from "./priorities";

type Focus = BuildRequest["preferences"]["focus"];
type Level = BuildRequest["preferences"]["complexityTolerance"];

/** Slider positions land on the form's slider step. */
const SLIDER_STEP = 5;
const LEVEL_ORDER: readonly Level[] = ["low", "medium", "high"];

/** What a set of picked goals sets in the form; the player can still fine-tune each field. */
export interface GoalSettings {
  readonly priorities: Priorities;
  readonly focus: Focus;
  readonly complexityTolerance: Level;
}

/** The configured goals (config/agents/priorities.json `goals`). */
export const GOALS: readonly PlaystyleGoal[] = PRIORITIES.goals;
export { MAX_PLAYSTYLE_GOALS };

/**
 * The form settings the picked goals stand for. Sliders: the average of the goals that set
 * sliders (a slider a goal leaves out counts as zero there), on the slider step; no such goal =
 * the configured defaults. Focus: the one focus the goals agree on, else all-round. Complexity:
 * the lowest a goal asks for, else medium.
 */
export function goalSettings(
  ids: readonly string[],
  config: PriorityConfig = PRIORITIES,
): GoalSettings {
  const goals = ids.map((id) => {
    const goal = config.goals.find((g) => g.id === id);
    if (goal === undefined) throw new Error(`Unknown playstyle goal ${id} (${config.version})`);
    return goal;
  });
  const weighing = goals.filter((g) => Object.keys(g.priorities).length > 0);
  const priorities =
    weighing.length === 0
      ? defaultPriorities(config)
      : Object.fromEntries(
          config.sliders.map((s) => {
            const mean =
              weighing.reduce((sum, g) => sum + (g.priorities[s.id] ?? 0), 0) / weighing.length;
            return [s.id, Math.round(mean / SLIDER_STEP) * SLIDER_STEP];
          }),
        );
  const focuses = [...new Set(goals.flatMap((g) => (g.focus === undefined ? [] : [g.focus])))];
  const levels = goals.flatMap((g) =>
    g.complexityTolerance === undefined ? [] : [g.complexityTolerance],
  );
  return {
    priorities,
    focus: focuses.length === 1 && focuses[0] !== undefined ? focuses[0] : "allround",
    complexityTolerance:
      levels.length === 0 ? "medium" : (LEVEL_ORDER.find((l) => levels.includes(l)) ?? "medium"),
  };
}

/** The picked goals as the request records them (id, label and brief as the player saw them). */
export function goalChoices(
  ids: readonly string[],
  config: PriorityConfig = PRIORITIES,
): PlaystyleGoalChoice[] {
  return ids.map((id) => {
    const goal = config.goals.find((g) => g.id === id);
    if (goal === undefined) throw new Error(`Unknown playstyle goal ${id} (${config.version})`);
    return { id: goal.id, label: goal.label, brief: goal.brief };
  });
}
