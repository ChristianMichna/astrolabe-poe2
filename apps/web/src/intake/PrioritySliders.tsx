import { useId } from "react";
import type { Priorities, PriorityConfig } from "@astrolabe/contracts/build";
import { PRIORITY_MAX, PRIORITY_MIN } from "@astrolabe/contracts/build";
import { Button, Callout } from "@astrolabe/ui";
import { PRIORITIES, defaultPriorities, prioritySharesPercent } from "./priorities";

/** Slider step: fine enough to tune, coarse enough to land on round positions. */
const STEP = 5;

/**
 * The target build priorities of the intake form: one engraved scale per slider of
 * config/agents/priorities.json. The positions become the weights of the tree search and the gear
 * stage; they are no game numbers, so the form shows them as positions and shares only.
 */
export function PrioritySliders({
  value,
  onChange,
  config = PRIORITIES,
}: {
  value: Priorities;
  onChange: (next: Priorities) => void;
  config?: PriorityConfig;
}) {
  const baseId = useId();
  const shares = prioritySharesPercent(value);
  const set = (id: string, position: number) => onChange({ ...value, [id]: position });

  return (
    <fieldset className="priorities">
      <legend className="priorities__title">Target build priorities</legend>
      <p className="priorities__hint">
        Each slider weighs a number Path of Building measures. The passive tree search and the gear
        stage raise what you weigh most; only the balance between the sliders counts.
      </p>
      <div className="priorities__balance" role="img" aria-label={balanceLabel(config, shares)}>
        {config.sliders.map((s, i) => {
          const position = value[s.id] ?? 0;
          return position > 0 ? (
            <span
              key={s.id}
              className={`priorities__segment priorities__segment--${i % 4}`}
              style={{ flexGrow: position }}
            >
              {s.label} · {shares?.[s.id] ?? 0}%
            </span>
          ) : null;
        })}
      </div>
      <div className="priorities__list">
        {config.sliders.map((s) => {
          const id = `${baseId}-${s.id}`;
          const position = value[s.id] ?? 0;
          const fill = ((position - PRIORITY_MIN) / (PRIORITY_MAX - PRIORITY_MIN)) * 100;
          return (
            <div key={s.id} className="priority">
              <label className="priority__label" htmlFor={id}>
                {s.label}
              </label>
              <input
                id={id}
                className="priority__range"
                type="range"
                min={PRIORITY_MIN}
                max={PRIORITY_MAX}
                step={STEP}
                value={position}
                aria-describedby={`${id}-desc`}
                aria-valuetext={`${position} of ${PRIORITY_MAX}`}
                style={{ "--priority-fill": `${fill}%` } as React.CSSProperties}
                onChange={(e) => set(s.id, Number(e.target.value))}
              />
              <output className="priority__value" htmlFor={id}>
                {position}
              </output>
              <p id={`${id}-desc`} className="priority__desc">
                {s.description}
              </p>
            </div>
          );
        })}
      </div>
      {shares === undefined ? (
        <Callout tone="warning" title="Nothing is weighted">
          Raise at least one slider: a search that weighs nothing cannot choose a tree or gear.
        </Callout>
      ) : null}
      <div>
        <Button type="button" variant="ghost" onClick={() => onChange(defaultPriorities(config))}>
          Reset to defaults
        </Button>
      </div>
    </fieldset>
  );
}

/** The balance bar as text for screen readers: each weighted slider with its share. */
function balanceLabel(config: PriorityConfig, shares: Record<string, number> | undefined): string {
  if (shares === undefined) return "Nothing is weighted";
  const parts = config.sliders
    .filter((s) => (shares[s.id] ?? 0) > 0)
    .map((s) => `${s.label} ${shares[s.id] ?? 0}%`);
  return `Balance of the weight: ${parts.join(", ")}`;
}
