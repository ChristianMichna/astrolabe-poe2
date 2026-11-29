import type { BuildRequest, Priorities, PriorityConfig } from "@astrolabe/contracts/build";
import type { StageConfig } from "./config.js";

/** Objective weights by PoB output name. */
export type ObjectiveWeights = Record<string, number>;

/**
 * The objective weights the player's slider positions stand for: per slider, position times the
 * slider's metric weights, summed and divided by the highest position (only the ratios count, so
 * all sliders at one position weigh them equally). A slider the request leaves out is at zero, so
 * a slider added to the config later does not change stored runs. Undefined = no positions, the
 * configured objectives apply. A position for a slider the config does not know is an error.
 */
export function priorityWeights(
  config: PriorityConfig | undefined,
  priorities: Priorities,
): ObjectiveWeights | undefined {
  const entries = Object.entries(priorities);
  if (entries.length === 0) return undefined;
  if (config === undefined) {
    throw new Error(
      "The request sets target build priorities, but the server has no priority sliders (config/agents/priorities.json, stages.json prioritiesFile)",
    );
  }
  const unknown = entries.filter(([id]) => !config.sliders.some((s) => s.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `The request sets priorities the config does not know: ${unknown.map(([id]) => id).join(", ")} (config ${config.version})`,
    );
  }
  const highest = Math.max(...entries.map(([, v]) => v));
  if (!(highest > 0)) throw new Error("The request sets every priority to zero");
  const weights: ObjectiveWeights = {};
  for (const slider of config.sliders) {
    const position = priorities[slider.id] ?? 0;
    if (position === 0) continue;
    for (const [metric, weight] of Object.entries(slider.metrics)) {
      weights[metric] = (weights[metric] ?? 0) + (position / highest) * weight;
    }
  }
  return weights;
}

/** The weights of a run's request, or undefined when it sets no priorities. */
export function requestWeights(
  config: Pick<StageConfig, "priorities">,
  request: Pick<BuildRequest, "preferences">,
): ObjectiveWeights | undefined {
  // Partial requests (tests, very old runs) may lack the field; that is "no positions".
  return priorityWeights(config.priorities, request.preferences?.priorities ?? {});
}

/** An objective with the request's weights in place of the configured ones (floors stay). */
export function objectiveWithPriorities<T extends { weights: Readonly<Record<string, number>> }>(
  objective: T,
  weights: ObjectiveWeights | undefined,
): T {
  return weights === undefined ? objective : { ...objective, weights: { ...weights } };
}

/**
 * The stage settings with the player's weights in every objective: S3, S5 and S6 tree search,
 * the S7 gear objective and every tier's upgrade list. Floors, calc profiles and gates stay as
 * configured. Applied before the minion stat names (`withMinionStats`), which then map them.
 */
export function withPriorityWeights(
  config: StageConfig,
  weights: ObjectiveWeights | undefined,
): StageConfig {
  if (weights === undefined) return config;
  const { s5, s6, s7 } = config;
  return {
    ...config,
    s3: { ...config.s3, objective: objectiveWithPriorities(config.s3.objective, weights) },
    ...(s5 === undefined
      ? {}
      : { s5: { ...s5, objective: objectiveWithPriorities(s5.objective, weights) } }),
    ...(s6 === undefined
      ? {}
      : { s6: { ...s6, objective: objectiveWithPriorities(s6.objective, weights) } }),
    ...(s7 === undefined
      ? {}
      : {
          s7: {
            ...s7,
            objective: objectiveWithPriorities(s7.objective, weights),
            ...(s7.nextUpgrades === undefined
              ? {}
              : {
                  nextUpgrades: {
                    ...s7.nextUpgrades,
                    tiers: Object.fromEntries(
                      Object.entries(s7.nextUpgrades.tiers).map(([tier, t]) => [
                        tier,
                        objectiveWithPriorities(t, weights),
                      ]),
                    ),
                  },
                }),
          },
        }),
  };
}
