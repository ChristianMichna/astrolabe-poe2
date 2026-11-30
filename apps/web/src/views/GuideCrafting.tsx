import type { CraftOnFail, CraftStep, CraftingPlan } from "@astrolabe/contracts/build";
import { craftTextSectionKey, type GuideView } from "@astrolabe/contracts/guide";
import { SectionComments } from "./SectionComments";
import { Panel, formatNumber, provenanceLabel } from "@astrolabe/ui";
import type { ValueState } from "@astrolabe/ui";
import type { Measured } from "@astrolabe/contracts/common";
import { measuredState } from "../guide/measured";
import { priceLabel, priceState } from "../guide/price";
import { RichTextView, nameOf } from "../guide/RichTextView";
import { EntityMention } from "../guide/EntityMention";
import { Fragment } from "react";
import { Bullets } from "./GuideText";

/*
 * The crafting plans of a guide as a flow: the base item, then every step with its goal, chance,
 * expected attempts and cost, and what happens when a step fails; above them the chance and the
 * expected attempts of the whole plan, which are what a player plans with. Chances, attempts and prices
 * keep their source; a value the engine does not have is shown as uncalibrated, never as 0.
 */

function failText(onFail: CraftOnFail, view: GuideView): React.ReactNode {
  switch (onFail.action) {
    case "repeat":
      return "On failure: repeat the step";
    case "restart":
      return "On failure: start again from the base item";
    case "accept":
      return "On failure: keep the item as it is";
    case "goto":
      return `On failure: go to step ${onFail.order + 1}`;
    case "abort":
      return (
        <>
          On failure: stop. <RichTextView text={onFail.reason} view={view} />
        </>
      );
  }
}

/*
 * A figure of a plan in one line of text: its label and the number. Where the number comes from
 * is in the tooltip, not on the page. A number the engine or the market does not have is left out
 * (the plan says once that some are missing); a failed one is shown as failed, never as 0.
 */
type FigureProps = { label: string; state: ValueState; unit?: string };

function Figure({ label, state, unit }: FigureProps) {
  if (state.status === "uncalibrated" || state.status === "loading") return null;
  if (state.status === "error") {
    return (
      <span className="figure figure--error">
        {label}: unavailable ({state.message})
      </span>
    );
  }
  return (
    <span className="figure" title={provenanceLabel(state.provenance)}>
      <span className="figure__label">{label}</span>{" "}
      <strong className="figure__value">{formatNumber(state.value, "decimal1")}</strong>
      {unit === undefined ? null : <span className="figure__unit">{unit}</span>}
    </span>
  );
}

function Figures({ children }: { children: React.ReactNode }) {
  return <p className="figures">{children}</p>;
}

const NO_PLAN_VALUE = "This guide was written before the chance of the whole plan was measured.";

/** The whole-plan value, or "not available" for an older guide; never the step chance. */
function planState(m: Measured<number> | undefined, scale = 1): ValueState {
  return m === undefined
    ? { status: "uncalibrated", reason: NO_PLAN_VALUE }
    : measuredState(m, scale);
}

/** A real chance below a tenth of a percent would show as 0.0; it is stated as a bound instead. */
function tinyChance(plan: CraftingPlan): boolean {
  const c = plan.successChance;
  return c !== undefined && c.status === "ok" && c.value > 0 && c.value * 100 < 0.1;
}

function missingReasons(plan: CraftingPlan): string[] {
  const states: ValueState[] = [
    planState(plan.successChance, 100),
    planState(plan.expectedAttempts),
    priceState(plan.start.cost),
    priceState(plan.expectedTotal),
    ...plan.steps.flatMap((s) => [
      measuredState(s.successChance, 100),
      measuredState(s.expectedAttempts),
      priceState(s.expectedCost),
    ]),
  ];
  return [...new Set(states.flatMap((st) => (st.status === "uncalibrated" ? [st.reason] : [])))];
}

function PlanFigures({ plan, view }: { plan: CraftingPlan; view: GuideView }) {
  return (
    <>
      <Figures>
        {tinyChance(plan) ? (
          <span className="figure">Chance: below 0.1% per attempt</span>
        ) : (
          <Figure label="Chance" unit="%" state={planState(plan.successChance, 100)} />
        )}
        <Figure label="Attempts" state={planState(plan.expectedAttempts)} />
        <Figure
          label={`Total · ${priceLabel(plan.expectedTotal, view)}`}
          state={priceState(plan.expectedTotal)}
        />
      </Figures>
      <MissingNote plan={plan} />
    </>
  );
}

/** One quiet line; the reasons are in its tooltip, not on the page. */
function MissingNote({ plan }: { plan: CraftingPlan }) {
  const missing = missingReasons(plan);
  if (missing.length === 0) return null;
  return (
    <p className="craft-missing" title={missing.join(" ")}>
      Some numbers are not available for this plan.
    </p>
  );
}

function StepNode({ step, view }: { step: CraftStep; view: GuideView }) {
  return (
    <li className="craft-step">
      <div className="craft-step__card">
        <p className="craft-step__order">Step {step.order + 1}</p>
        <h3>
          {step.actionIds.map((id, i) => (
            <Fragment key={`${i}-${id}`}>
              {i > 0 ? " + " : null}
              <EntityMention view={view} entity={{ kind: "craftingAction", id }} />
            </Fragment>
          ))}
        </h3>
        <p>
          <RichTextView text={step.goal} view={view} />
        </p>
        <Figures>
          <Figure label="Check" unit="%" state={measuredState(step.successChance, 100)} />
          <Figure label="Attempts" state={measuredState(step.expectedAttempts)} />
          <Figure
            label={priceLabel(step.expectedCost, view)}
            state={priceState(step.expectedCost)}
          />
        </Figures>
        <p className="craft-step__fail">{failText(step.onFail, view)}</p>
      </div>
    </li>
  );
}

/**
 * The plan of one item for the detail card of its gear slot: the numbers of the whole plan, then
 * the steps in one line each (action, goal, its own numbers). The full flow with tips and
 * pitfalls stays in the crafting section below.
 */
export function CraftingPlanMini({ plan, view }: { plan: CraftingPlan; view: GuideView }) {
  const base = nameOf(view, { kind: "baseItem", id: plan.start.baseItemId });
  return (
    <div className="craft-mini">
      <p className="craft-mini__start">
        <strong>Base: </strong>
        {base ?? plan.start.baseItemId}, item level {plan.start.itemLevel}
      </p>
      <PlanFigures plan={plan} view={view} />
      <ol className="craft-mini__steps">
        {[...plan.steps]
          .sort((a, b) => a.order - b.order)
          .map((step) => (
            <li key={`${step.order}-${step.actionIds.join("+")}`}>
              <div className="craft-mini__head">
                <strong>
                  {step.actionIds.map((id, i) => (
                    <Fragment key={`${i}-${id}`}>
                      {i > 0 ? " + " : null}
                      <EntityMention view={view} entity={{ kind: "craftingAction", id }} />
                    </Fragment>
                  ))}
                </strong>
                <span className="craft-mini__fail">{failText(step.onFail, view)}</span>
              </div>
              <p>
                <RichTextView text={step.goal} view={view} />
              </p>
              <Figures>
                <Figure label="Check" unit="%" state={measuredState(step.successChance, 100)} />
                <Figure label="Attempts" state={measuredState(step.expectedAttempts)} />
                <Figure
                  label={priceLabel(step.expectedCost, view)}
                  state={priceState(step.expectedCost)}
                />
              </Figures>
            </li>
          ))}
      </ol>
      {plan.guide === undefined ? null : (
        <>
          <p>
            <RichTextView text={plan.guide.overview} view={view} />
          </p>
          <Bullets title="Tips" items={plan.guide.tips} view={view} />
          <Bullets title="Pitfalls" items={plan.guide.pitfalls} view={view} />
        </>
      )}
      {plan.fallback === undefined ? null : (
        <p className="guide-next">
          <strong>If it does not work out: </strong>
          <RichTextView text={plan.fallback} view={view} />
        </p>
      )}
    </div>
  );
}

function Plan({ plan, view }: { plan: CraftingPlan; view: GuideView }) {
  const base = nameOf(view, { kind: "baseItem", id: plan.start.baseItemId });
  return (
    <Panel
      title={plan.slot}
      kicker={plan.tier === undefined ? "Crafting plan" : `Crafting plan · ${plan.tier}`}
    >
      {/* Wide windows: the explanation beside the flow of steps it explains. */}
      <div className="craft-plan">
        <div className="craft-plan__text guide-prose">
          {plan.guide === undefined ? null : (
            <>
              <p>
                <RichTextView text={plan.guide.overview} view={view} />
              </p>
              <Bullets title="Tips" items={plan.guide.tips} view={view} />
              <Bullets title="Pitfalls" items={plan.guide.pitfalls} view={view} />
            </>
          )}
        </div>
        <div className="craft-plan__flow">
          <PlanFigures plan={plan} view={view} />
          <ol className="craft-flow">
            <li className="craft-step craft-step--start">
              <div className="craft-step__card">
                <p className="craft-step__order">Start</p>
                <h3>{base ?? plan.start.baseItemId}</h3>
                <p>Item level {plan.start.itemLevel}</p>
                <Figures>
                  <Figure
                    label={priceLabel(plan.start.cost, view)}
                    state={priceState(plan.start.cost)}
                  />
                </Figures>
              </div>
            </li>
            {[...plan.steps]
              .sort((a, b) => a.order - b.order)
              .map((step) => (
                <StepNode
                  key={`${step.order}-${step.actionIds.join("+")}`}
                  step={step}
                  view={view}
                />
              ))}
          </ol>
          {plan.fallback === undefined ? null : (
            <p className="guide-next">
              <strong>If it does not work out: </strong>
              <RichTextView text={plan.fallback} view={view} />
            </p>
          )}
        </div>
      </div>
      <SectionComments sectionKey={craftTextSectionKey(plan.key)} label={`${plan.slot} text`} />
      <SectionComments sectionKey={plan.key} label={`${plan.slot} strategy`} />
    </Panel>
  );
}

/**
 * `tier`: the budget of the picked stage. Its plans are shown open; plans of other budgets are
 * folded, so the page does not show a plan the reader cannot use yet as if it were the current one.
 */
export function CraftingSection({ view, tier }: { view: GuideView; tier?: string | undefined }) {
  if (view.guide.crafting.length === 0) return null;
  const current = view.guide.crafting.filter(
    (p) => tier === undefined || p.tier === undefined || p.tier === tier,
  );
  const others = view.guide.crafting.filter((p) => !current.includes(p));
  return (
    <>
      {current.map((plan) => (
        <Plan key={plan.key} plan={plan} view={view} />
      ))}
      {others.length === 0 ? null : (
        <Panel title="Crafting" kicker="Other budgets" variant="recessed">
          <details className="craft-other">
            <summary>
              {others.length === 1 ? "1 crafting plan" : `${others.length} crafting plans`} for
              another budget ({[...new Set(others.map((p) => p.tier))].join(", ")})
            </summary>
            {others.map((plan) => (
              <Plan key={plan.key} plan={plan} view={view} />
            ))}
          </details>
        </Panel>
      )}
    </>
  );
}
