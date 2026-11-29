import {
  GUIDE_REMEASURE_SCHEMA_VERSION,
  GuideDocument,
  GuideRemeasure,
  samePobVersion,
  type RemeasureSettings,
  type StageRemeasure,
  type StatDrift,
} from "@astrolabe/contracts";
import type { CalcResult, StatMap } from "@astrolabe/contracts/calc";
import type { CalcId, CalcProfileId } from "@astrolabe/contracts/common";
import { ForgeError } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { CalcPort } from "../ports/calc.js";

/**
 * Re-measures the newest stored revision of a guide; throws a ForgeError with a
 * GuideRemeasureErrorCode when it cannot. `stopped` is asked between stages: when it says yes,
 * the measurement ends with a RemeasureStoppedError and nothing is to be stored.
 */
export type GuideRemeasurePort = (
  guideId: string,
  options?: { stopped?: () => boolean },
) => Promise<GuideRemeasure>;

/** The measurement was ended because the server shuts down; it has no result. */
export class RemeasureStoppedError extends Error {
  constructor(guideId: string) {
    super(`The re-measurement of guide ${guideId} was stopped.`);
    this.name = "RemeasureStoppedError";
  }
}

export interface GuideRemeasureDeps {
  /** Newest stored guide with this id (see `RunStore.findGuide`), unvalidated. */
  findGuide: (guideId: string) => unknown;
  /**
   * The engine the app measures with (the stored-results wrapper, so new results stay
   * referenceable), or why there is none (catalog-only mode).
   */
  engine: { calc: CalcPort } | { unavailable: string };
  /** The Path of Building version of `engine`; every new result must name it. */
  pobVersion: string;
  /** config/calc/remeasure.json */
  settings: RemeasureSettings;
  now: () => Date;
  logger: Logger;
}

/** What a comparison of two results found. */
export type StatComparison =
  | { kind: "compared"; compared: number; drifts: StatDrift[] }
  /** A compared stat is NaN or infinite in one of the results: no comparison is possible. */
  | { kind: "nonFinite"; stat: string };

/**
 * The compared stats that differ between two results: `moved` beyond
 * `max(absolute, relative * |before|)`, or reported by only one of them. A stat neither
 * result reports is skipped (e.g. minion damage of a build without minions) and does not count
 * as compared; the caller treats zero compared stats as a failure, not as "unchanged".
 */
export function compareStats(
  before: StatMap,
  after: StatMap,
  settings: RemeasureSettings,
): StatComparison {
  const { relative, absolute } = settings.tolerance;
  const drifts: StatDrift[] = [];
  let compared = 0;
  for (const stat of settings.compareStats) {
    const b = before[stat];
    const a = after[stat];
    if (b === undefined && a === undefined) continue;
    if ((b !== undefined && !Number.isFinite(b)) || (a !== undefined && !Number.isFinite(a))) {
      return { kind: "nonFinite", stat };
    }
    compared += 1;
    if (a === undefined) drifts.push({ stat, kind: "onlyBefore" });
    else if (b === undefined) drifts.push({ stat, kind: "onlyAfter" });
    else if (Math.abs(a - b) > Math.max(absolute, relative * Math.abs(b)))
      drifts.push({ stat, kind: "moved" });
  }
  return { kind: "compared", compared, drifts };
}

/**
 * F-19 after a Path of Building update: every stored stage measurement of a guide is calculated
 * again with the current engine (same build state, profile and player overrides) and compared
 * with the stored result. A stage whose numbers cannot be compared is `failed`, never
 * `unchanged`. The guide itself is not changed; the new results are stored by the engine.
 */
export function createGuideRemeasure(deps: GuideRemeasureDeps): GuideRemeasurePort {
  return async (guideId, options = {}) => {
    const stored = deps.findGuide(guideId);
    if (stored === undefined) {
      throw new ForgeError("guide_not_found", `No stored guide with id ${guideId}.`);
    }
    const parsed = GuideDocument.safeParse(stored);
    if (!parsed.success) {
      throw new ForgeError(
        "guide_invalid",
        `The stored guide ${guideId} does not match the contract.`,
        { cause: parsed.error },
      );
    }
    if ("unavailable" in deps.engine) {
      throw new ForgeError("calc_unavailable", deps.engine.unavailable);
    }
    const { calc } = deps.engine;
    const guide = parsed.data;
    const stages: StageRemeasure[] = [];
    for (const stage of guide.progression.stages) {
      for (const [calcProfile, outcome] of Object.entries(stage.calcs)) {
        if (options.stopped?.() === true) throw new RemeasureStoppedError(guideId);
        stages.push(
          await measureStage(deps, calc, {
            guideId,
            fromPobVersion: guide.metadata.pobVersion,
            stageKey: stage.key,
            calcProfile,
            state: stage.state,
            outcome,
          }),
        );
      }
    }
    if (stages.length === 0) {
      throw new ForgeError("no_measurements", "No stage of the guide has a stored measurement.");
    }
    const verdict = stages.some((s) => s.status === "failed")
      ? "failed"
      : stages.some((s) => s.status === "moved")
        ? "outdated"
        : "current";
    return GuideRemeasure.parse({
      schemaVersion: GUIDE_REMEASURE_SCHEMA_VERSION,
      guideId,
      guideRevision: guide.metadata.revision,
      fromPobVersion: guide.metadata.pobVersion,
      toPobVersion: deps.pobVersion,
      checkedAt: deps.now().toISOString(),
      settings: deps.settings,
      verdict,
      stages,
    });
  };
}

type Stage = GuideDocument["progression"]["stages"][number];

async function measureStage(
  deps: GuideRemeasureDeps,
  calc: CalcPort,
  input: {
    guideId: string;
    fromPobVersion: string;
    stageKey: string;
    calcProfile: CalcProfileId;
    state: Stage["state"];
    outcome: Stage["calcs"][string];
  },
): Promise<StageRemeasure> {
  const { guideId, stageKey, calcProfile } = input;
  const context = { guideId, stageKey, calcProfile, pobVersion: deps.pobVersion };
  const failure = (code: string, message: string, beforeCalcId?: CalcId): StageRemeasure => ({
    status: "failed",
    stageKey,
    calcProfile,
    ...(beforeCalcId === undefined ? {} : { beforeCalcId }),
    error: { code, message },
  });
  const failed = (code: string, message: string, beforeCalcId?: CalcId): StageRemeasure => {
    deps.logger.warn("a guide stage could not be re-measured", { ...context, code, message });
    return failure(code, message, beforeCalcId);
  };
  /** A thrown error of the engine: a ForgeError keeps its code, anything else is calc_failed. */
  const thrown = (error: unknown, what: string, beforeCalcId?: CalcId): StageRemeasure => {
    if (error instanceof ForgeError) {
      deps.logger.warn(`${what} failed`, { ...context, code: error.code, error });
      return failure(error.code, error.message, beforeCalcId);
    }
    deps.logger.error(`${what} failed`, { ...context, error });
    return failure("calc_failed", `${what} failed. The app log has details.`, beforeCalcId);
  };
  if (input.outcome.status !== "ok") {
    return failed("no_stored_result", "The stage has no stored measurement to compare with.");
  }
  const beforeCalcId = input.outcome.calcId;
  let before: CalcResult | undefined;
  try {
    before = await calc.getResult(beforeCalcId);
  } catch (error) {
    return thrown(error, "Reading the stored result", beforeCalcId);
  }
  if (before === undefined) {
    return failed(
      "stored_result_missing",
      `The stored result ${beforeCalcId} is missing.`,
      beforeCalcId,
    );
  }
  if (!samePobVersion(before.pobVersion, input.fromPobVersion)) {
    return failed(
      "stored_version_mismatch",
      `The stored result was measured with Path of Building ${before.pobVersion}, the guide names ${input.fromPobVersion}.`,
      beforeCalcId,
    );
  }
  let outcome;
  try {
    const outcomes = await calc.calculate({
      state: input.state,
      profiles: [calcProfile],
      ...(before.overrides === undefined ? {} : { overrides: before.overrides }),
    });
    outcome = outcomes[calcProfile];
  } catch (error) {
    return thrown(error, "The calculation", beforeCalcId);
  }
  if (outcome === undefined) {
    return failed("calc_failed", "The engine returned no result for this profile.", beforeCalcId);
  }
  if (outcome.status !== "ok") {
    return failed(outcome.error.code, outcome.error.message, beforeCalcId);
  }
  let after: CalcResult | undefined;
  try {
    after = await calc.getResult(outcome.calcId);
  } catch (error) {
    return thrown(error, "Reading the new result", beforeCalcId);
  }
  if (after === undefined) {
    return failed(
      "calc_failed",
      `The engine reported ${outcome.calcId} but has no result for it.`,
      beforeCalcId,
    );
  }
  if (!samePobVersion(after.pobVersion, deps.pobVersion)) {
    return failed(
      "engine_version_mismatch",
      `The engine measured with Path of Building ${after.pobVersion}, not ${deps.pobVersion}.`,
      beforeCalcId,
    );
  }
  const comparison = compareStats(before.stats, after.stats, deps.settings);
  if (comparison.kind === "nonFinite") {
    return failed(
      "non_finite_stat",
      `${comparison.stat} is not a finite number in one of the results.`,
      beforeCalcId,
    );
  }
  if (comparison.compared === 0) {
    return failed(
      "no_comparable_stats",
      "Neither result reports any of the compared stats (config/calc/remeasure.json).",
      beforeCalcId,
    );
  }
  const ids = { stageKey, calcProfile, beforeCalcId, afterCalcId: outcome.calcId };
  return comparison.drifts.length === 0
    ? { status: "unchanged", ...ids }
    : { status: "moved", ...ids, drifts: comparison.drifts };
}
