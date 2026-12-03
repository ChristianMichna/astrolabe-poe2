import type { PlaystyleGoal } from "@astrolabe/contracts/build";
import { GOALS, MAX_PLAYSTYLE_GOALS } from "./goals";

/**
 * The playstyle goals of the guide configurator as toggles: one click sets sliders, focus and
 * complexity, and the goal's brief goes with the request to the planning tasks. At most
 * `MAX_PLAYSTYLE_GOALS` at once; picking more is blocked, not silently dropped.
 */
export function GoalPicker({
  value,
  onChange,
  goals = GOALS,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
  goals?: readonly PlaystyleGoal[];
}) {
  const full = value.length >= MAX_PLAYSTYLE_GOALS;
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);

  return (
    <fieldset className="goals">
      <legend className="goals__title">Playstyle</legend>
      <p className="goals__hint">
        Pick up to {MAX_PLAYSTYLE_GOALS} goals. They set the priorities below and tell Claude what
        to weigh, down to the stat priorities of each gear slot.
      </p>
      <div className="goals__list">
        {goals.map((g) => {
          const on = value.includes(g.id);
          return (
            <button
              key={g.id}
              type="button"
              className={`goal${on ? " goal--on" : ""}`}
              aria-pressed={on}
              disabled={!on && full}
              onClick={() => toggle(g.id)}
            >
              <span className="goal__label">{g.label}</span>
              <span className="goal__desc">{g.description}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
