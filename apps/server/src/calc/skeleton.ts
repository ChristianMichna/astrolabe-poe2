import {
  isMinionSkill,
  minionMetricFloors,
  minionStatName,
  minionWeights,
  objectiveWithPriorities,
  priorityWeights,
} from "@astrolabe/agents";
import type {
  MinionStatsConfig,
  ProgressionPort,
  ProgressionRequest,
  ProgressionStageTree,
  SkeletonPort,
  SkeletonRequest,
  TargetPort,
  TargetRequest,
  TargetTree,
} from "@astrolabe/agents";
import {
  optimizeProgression,
  optimizeTree,
  type RespecDecline,
  type RespecRule,
  TreeGraph,
  createPobTreeEvaluator,
  type CalcRequester as OptimizerPool,
  type OptimizerConfig,
  type PobTreeEvaluatorOptions,
  type TreeOptimizeResult,
} from "@astrolabe/optimizer";
import {
  ArchetypeEvaluation,
  BuildState,
  checkRespecDeclined,
  RespecDeclined,
  type BuildRequest,
  type CalcOutcome,
  type EquippedItem,
  type PriorityConfig,
} from "@astrolabe/contracts/build";
import type {
  Ascendancy,
  BaseItem,
  CharacterClass,
  PassiveNode,
} from "@astrolabe/contracts/catalog";
import type { AscendancyId, PassiveNodeId } from "@astrolabe/contracts/common";
import type { CalcProfileId } from "@astrolabe/contracts/common";
import type { CalcResult, ConfigOverrides } from "@astrolabe/contracts/calc";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { Logger } from "../logger.js";
import {
  countLowerableLevels,
  fitGemLevelsToAttributes,
  lowerGemsAskingFor,
  lowestGemLevels,
  scaleGemLevels,
} from "./gem-levels.js";
import type { PobCalc } from "./pob-calc.js";
import { skillGrantingNodes, withPathsFirst } from "./granted-skills.js";

/** An attribute of the release with PoB's output names for its total and its highest requirement. */
export interface AttributeStat {
  /** Attribute id of the release (`Requirements.attributes`). */
  id: string;
  have: string;
  need: string;
}

/** Settings of the skeleton build (config/agents/stages.json → s3, maxGemLevel, attributes). */
export interface SkeletonSettings {
  level: number;
  passivePoints: number;
  /** Ascendancy points of each skeleton; absent: the skeleton takes no ascendancy nodes. */
  ascendancyPoints?: number | undefined;
  /** Highest gem level (stages.json `maxGemLevel`); the catalog's requirements may allow less. */
  maxGemLevel: number;
  /** Attributes whose requirements the skeleton's gems must meet; empty: not checked. */
  attributes: readonly AttributeStat[];
  supportCount: number;
  calcProfiles: readonly CalcProfileId[];
  objective: { weights: Record<string, number>; floors: Record<string, number> };
  /** See `s3.placeholderWeapon` in config/agents/stages.json. */
  placeholderWeapon?: { slot: string; rarity: string } | undefined;
}

/** Settings of the progression (config/agents/stages.json → s6, without the stage table). */
export interface ProgressionSettings {
  calcProfiles: readonly CalcProfileId[];
  objective: {
    weights: Record<string, number>;
    floors: Record<string, number>;
    floorsFromMetrics?: Record<string, string>;
  };
  /** See `s6.respec` in config/agents/stages.json. */
  respec?: RespecRule;
}

/** Upper bound of ascendancy search rounds that ban nodes PoB does not calculate. */
const DEFAULT_UNSUPPORTED_ROUNDS = 4;

/** Settings of the endgame target tree (config/agents/stages.json → s5, without level and points). */
export interface TargetSettings {
  calcProfiles: readonly CalcProfileId[];
  objective: {
    weights: Record<string, number>;
    floors: Record<string, number>;
    floorsFromMetrics?: Record<string, string>;
  };
  /** See `s5.unsupportedMods` in config/agents/stages.json; `avoid` when absent. */
  unsupportedMods?: "avoid" | "accept";
  /** See `s5.unsupportedMaxRounds`; searches that may repeat after banning nodes. */
  unsupportedMaxRounds?: number;
  /**
   * See `s5.warmRefineRounds`: refine rounds of the searches that continue from an earlier tree
   * (the repeat rounds after banning nodes). Absent = the full `maxRefineRounds`.
   */
  warmRefineRounds?: number;
}

/** Formula id of `RespecDeclined.gain`: re-pick / nested - 1 on the rule's metric. */
export const RESPEC_GAIN_FORMULA = "respec.gain";
/** Version of that formula; raise it when the computation changes. */
export const RESPEC_GAIN_VERSION = "1";

export interface PobSkeletonOptions {
  pob: Pick<PobCalc, "withBuild">;
  /** The pool the optimizer measures with (same one PobCalc uses). */
  pool: OptimizerPool;
  /** Persisting calc port, so calc references of the evaluation stay valid. */
  calc: CalcPort;
  catalog: CatalogPort;
  optimizerConfig: OptimizerConfig;
  settings: SkeletonSettings;
  /** `minion` of config/agents/stages.json: minion builds measure their damage with PoB's minion stats. */
  minion?: MinionStatsConfig;
  /** Target build sliders (config/agents/priorities.json); a request's positions set the weights. */
  priorities?: PriorityConfig;
  /** Present when S5 is configured. */
  target?: TargetSettings;
  /** Present when S6 is configured. */
  progression?: ProgressionSettings;
  logger: Logger;
  /** Replaceable in tests. */
  optimize?: typeof optimizeTree;
  optimizeStages?: typeof optimizeProgression;
}

/**
 * S3 on Path of Building: main skill with the profile's first supports on the
 * candidate's class and ascendancy, then a short tree optimisation within
 * the configured point budget, then the full measurement per calc profile.
 * The skeleton wears at most a placeholder weapon (`s3.placeholderWeapon`); gear comes in later stages.
 */
export class PobSkeleton implements SkeletonPort, TargetPort, ProgressionPort {
  private readonly graphs = new Map<string, TreeGraph>();
  private readonly weapons = new Map<string, EquippedItem[]>();

  constructor(private readonly options: PobSkeletonOptions) {}

  /**
   * The objective of a build: the weights of the player's target build sliders (config/agents/
   * priorities.json) or else the configured ones; for a minion skill with the stats PoB measures
   * its damage with (`minion` in config/agents/stages.json).
   */
  private objectiveFor<
    T extends {
      weights: Record<string, number>;
      floors: Record<string, number>;
      floorsFromMetrics?: Record<string, string> | undefined;
    },
  >(configured: T, mainSkillId: string, request: Pick<BuildRequest, "preferences">): T {
    const { minion, catalog } = this.options;
    // The player's target build sliders replace the configured weights (floors stay).
    const objective = objectiveWithPriorities(
      configured,
      priorityWeights(this.options.priorities, request.preferences.priorities),
    );
    if (minion === undefined || !isMinionSkill(catalog, mainSkillId, minion)) return objective;
    return {
      ...objective,
      weights: minionWeights(minion, objective.weights),
      floors: minionWeights(minion, objective.floors),
      ...(objective.floorsFromMetrics === undefined
        ? {}
        : { floorsFromMetrics: minionMetricFloors(minion, objective.floorsFromMetrics) }),
    };
  }

  /** The respec rule of a build: for a minion skill its metric is the minion stat (see `objectiveFor`). */
  private respecFor<T extends { metric: string }>(rule: T, mainSkillId: string): T {
    const { minion, catalog } = this.options;
    if (minion === undefined || !isMinionSkill(catalog, mainSkillId, minion)) return rule;
    return { ...rule, metric: minionStatName(minion, rule.metric) };
  }

  /**
   * The weapon the skeleton wears so that attack skills deal damage: of every weapon class the
   * slot accepts, the base with the lowest requirement; the one PoB measures best for the main
   * skill wins, but only if it beats the build without a weapon (spells and minions need none).
   * A weapon whose attribute requirement the class does not meet (as PoB measures it on `base`,
   * whose gems are at their lowest level) is left out.
   */
  private async placeholderItems(
    base: BuildState,
    job: {
      request: SkeletonRequest["request"];
      profile: SkeletonRequest["profile"];
      calcProfile: CalcProfileId;
    },
  ): Promise<EquippedItem[]> {
    const wanted = this.options.settings.placeholderWeapon;
    if (wanted === undefined) return [];
    const key = `${wanted.slot}|${base.classId}|${job.profile.mainSkillId}`;
    const known = this.weapons.get(key);
    if (known !== undefined) return known;
    const { catalog, logger } = this.options;
    const slot = catalog.release?.itemSlots?.slots.find((s) => s.id === wanted.slot);
    if (slot === undefined) {
      throw new Error(`The release has no item slot ${wanted.slot} for the placeholder weapon`);
    }
    const rarities = catalog.release?.rarities?.rarities ?? [];
    if (!rarities.some((r) => r.id === wanted.rarity)) {
      throw new Error(`The release has no rarity ${wanted.rarity} for the placeholder weapon`);
    }
    // The weapon is a measurement aid so that attack skills deal damage, not a target build
    // choice: it is chosen with the configured objective, never the player's sliders (the cache
    // below is per class and skill, so a slider-dependent choice would depend on run order).
    const weights = this.objectiveFor(this.options.settings.objective, job.profile.mainSkillId, {
      preferences: { ...job.request.preferences, priorities: {} },
    }).weights;
    // PoB's requirement stat is the highest of all items and gems, so a weapon is left out only
    // when it raises an unmet requirement above what the build without a weapon already asks.
    let unarmedStats: Record<string, number> | undefined;
    const score = async (items: EquippedItem[]): Promise<number | undefined> => {
      const loaded = await this.measure(
        BuildState.parse({ ...base, items }),
        job,
        "the placeholder weapon",
      );
      if (items.length === 0) unarmedStats = loaded.stats;
      else if (
        this.unmetAttributes(loaded.stats).some(
          (a) => (loaded.stats[a.need] ?? 0) > (unarmedStats?.[a.need] ?? 0),
        )
      ) {
        return undefined;
      }
      return Object.entries(weights).reduce((sum, [stat, w]) => {
        const value = loaded.stats[stat];
        if (value === undefined) {
          throw new Error(`The engine reported no ${stat}, so no placeholder weapon can be chosen`);
        }
        return sum + w * value;
      }, 0);
    };
    const bases = catalog.list("baseItem").map((e) => e.entity as BaseItem);
    const unarmed = await score([]);
    if (unarmed === undefined) throw new Error("The skeleton without a weapon cannot be measured");
    let best: { score: number; items: EquippedItem[] } = { score: unarmed, items: [] };
    const unmet: string[] = [];
    for (const itemClass of slot.itemClasses) {
      const lowest = bases
        .filter((b) => b.itemClass === itemClass && !b.tags.includes("unique"))
        .sort(
          (a, b) =>
            (a.requirements.level ?? 0) - (b.requirements.level ?? 0) || a.id.localeCompare(b.id),
        )[0];
      if (lowest === undefined) continue;
      const items: EquippedItem[] = [
        {
          slot: wanted.slot,
          item: {
            kind: "crafted",
            baseItemId: lowest.id,
            rarity: wanted.rarity,
            mods: [],
            socketables: [],
          },
        },
      ];
      const value = await score(items);
      if (value === undefined) unmet.push(lowest.id);
      else if (value > best.score) best = { score: value, items };
    }
    if (unmet.length > 0) {
      // All left out: an attack skill measures without a weapon, which the log must say loudly.
      const log = best.items.length === 0 ? logger.warn.bind(logger) : logger.info.bind(logger);
      log("placeholder weapons left out: the class does not meet their requirement", {
        classId: base.classId,
        mainSkillId: job.profile.mainSkillId,
        bases: unmet,
      });
    }
    logger.info("placeholder weapon", {
      mainSkillId: job.profile.mainSkillId,
      chosen: best.items[0]?.item.kind === "crafted" ? best.items[0].item.baseItemId : null,
    });
    this.weapons.set(key, best.items);
    return best.items;
  }

  async evaluate(input: SkeletonRequest): Promise<ArchetypeEvaluation> {
    const { settings, catalog } = this.options;
    const { candidate, profile } = input;
    if (catalog.dataReleaseId !== input.request.dataReleaseId) {
      throw new Error(
        `Request targets ${input.request.dataReleaseId} but the loaded catalog is ${catalog.dataReleaseId}`,
      );
    }
    const calcProfile = settings.calcProfiles[0] as CalcProfileId;
    const gemAt = (gemId: string) => ({ gemId, level: settings.maxGemLevel });
    // Every gem at the highest level its catalog requirement allows at the skeleton's level.
    const empty = scaleGemLevels(
      BuildState.parse({
        classId: candidate.classId,
        ascendancyId: candidate.ascendancyId,
        level: settings.level,
        tree: { allocated: [] },
        skills: [
          {
            key: "main",
            role: "main",
            gem: gemAt(profile.mainSkillId),
            supports: profile.supportCandidates.slice(0, settings.supportCount).map(gemAt),
          },
        ],
        items: [],
        config: {},
      }),
      settings.level,
      catalog,
    );
    const job = { request: input.request, profile, calcProfile };
    // The weapon is chosen with the gems at their lowest level, so PoB's requirement is the weapon's.
    const items = await this.placeholderItems(lowestGemLevels(empty, catalog), job);
    const withWeapon = BuildState.parse({ ...empty, items });
    // The candidate's own passives (named by S2) are looked at first, so candidates differ.
    const candidateNodes = candidatePassives(candidate);
    const objective = this.objectiveFor(settings.objective, profile.mainSkillId, input.request);
    // The ascendancy comes first: candidates of one class share the start node, so the main tree
    // can only tell them apart when it is searched on top of each candidate's own ascendancy.
    const ascendancy =
      settings.ascendancyPoints === undefined || settings.ascendancyPoints === 0
        ? []
        : await this.optimizeAscendancy(
            withWeapon,
            candidate.ascendancyId,
            settings.ascendancyPoints,
            {
              ...job,
              objective,
              priority: candidateNodes,
              ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
            },
          );
    const withAscendancy = BuildState.parse({
      ...withWeapon,
      tree: { allocated: [], ascendancy },
    });
    const main = await this.optimizeMainTree(
      withAscendancy,
      {
        ...job,
        candidateKey: candidate.key,
        classId: candidate.classId,
        budget: settings.passivePoints,
        objective,
        priority: candidateNodes,
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
      },
      this.options.target ?? {},
    );
    const allocated = main.allocated.map((nodeId) => ({ nodeId }));
    const skeleton = await this.fitGemsToAttributes(
      BuildState.parse({ ...withAscendancy, tree: { allocated, ascendancy } }),
      { ...job, candidateKey: candidate.key },
    );
    const calcs = await this.options.calc.calculate({
      state: skeleton,
      profiles: settings.calcProfiles,
      overrides: input.request.calcOverrides,
    });
    return ArchetypeEvaluation.parse({ candidateKey: candidate.key, skeleton, calcs });
  }

  /** One PoB measurement of `state` with the job's first calc profile; a failure is an error. */
  private async measure(
    state: BuildState,
    job: { request: SkeletonRequest["request"]; calcProfile: CalcProfileId },
    what: string,
  ): Promise<CalcResult> {
    const outcomes = await this.options.calc.calculate({
      state,
      profiles: [job.calcProfile],
      overrides: job.request.calcOverrides,
    });
    const outcome = outcomes[job.calcProfile];
    if (outcome?.status !== "ok") {
      throw new Error(`The engine could not measure ${what} (profile ${job.calcProfile})`, {
        cause: outcome?.status === "failed" ? outcome.error : undefined,
      });
    }
    const loaded = await this.options.calc.getResult(outcome.calcId);
    if (loaded === undefined) throw new Error(`The result ${outcome.calcId} of ${what} is gone`);
    return loaded;
  }

  /** The configured attributes whose requirement PoB reports above the total. */
  private unmetAttributes(stats: Record<string, number>): AttributeStat[] {
    return this.options.settings.attributes.filter((a) => {
      const have = stats[a.have];
      if (have === undefined) throw new Error(`The engine reported no ${a.have}`);
      // PoB sets the requirement stat only when something asks for the attribute.
      const need = stats[a.need];
      return need !== undefined && need > have;
    });
  }

  /**
   * Names what asks for the attributes in `unmet` although no gem level can lower it: the support
   * gems whose removal lowers PoB's requirement, else the equipped items (the placeholder weapon).
   */
  private async requirementCauses(
    state: BuildState,
    job: { request: SkeletonRequest["request"]; calcProfile: CalcProfileId },
    unmet: readonly AttributeStat[],
    stats: Record<string, number>,
  ): Promise<string[]> {
    const { catalog } = this.options;
    const nameOf = (gemId: string): string => {
      const entity = catalog.get({ kind: "gem", id: gemId })?.entity as
        { name?: string } | undefined;
      return entity?.name ?? gemId;
    };
    const causes: string[] = [];
    for (const [skillIndex, skill] of state.skills.entries()) {
      for (const [supportIndex, support] of skill.supports.entries()) {
        const without = BuildState.parse({
          ...state,
          skills: state.skills.map((s, i) =>
            i === skillIndex
              ? { ...s, supports: s.supports.filter((_, j) => j !== supportIndex) }
              : s,
          ),
        });
        const { stats: lowered } = await this.measure(
          without,
          job,
          "the skeleton without a support",
        );
        if (unmet.some((a) => (lowered[a.need] ?? 0) < (stats[a.need] ?? 0))) {
          causes.push(`support gem ${nameOf(support.gemId)}`);
        }
      }
    }
    if (causes.length === 0) {
      for (const { item } of state.items) {
        causes.push(item.kind === "crafted" ? `item ${item.baseItemId}` : "an equipped item");
      }
    }
    return causes;
  }

  /**
   * Lowers the skeleton's gem levels until PoB measures every attribute requirement as met: first to
   * the highest catalog level that fits the measured totals, then, while PoB still reports a gap,
   * one level at a time for the gems that ask for the missing attribute. A gap that remains with every
   * gem at its lowest level is logged with its causes and kept (see below), never hidden.
   */
  private async fitGemsToAttributes(
    state: BuildState,
    job: {
      request: SkeletonRequest["request"];
      calcProfile: CalcProfileId;
      candidateKey: string;
    },
  ): Promise<BuildState> {
    const { attributes } = this.options.settings;
    if (attributes.length === 0) return state;
    // Each round lowers at least one gem by a catalog level, so the levels above the lowest bound it.
    const maxRounds = countLowerableLevels(state, this.options.catalog) + 1;
    let current = state;
    for (let round = 0; round < maxRounds; round += 1) {
      const { stats } = await this.measure(current, job, "the skeleton's attributes");
      const unmet = this.unmetAttributes(stats);
      if (unmet.length === 0) {
        if (current !== state) {
          this.options.logger.info("skeleton gems lowered to meet attribute requirements", {
            candidate: job.candidateKey,
            gems: gemLevels(current),
          });
        }
        return current;
      }
      const totals = Object.fromEntries(attributes.map((a) => [a.id, stats[a.have] as number]));
      let next = fitGemLevelsToAttributes(current, totals, this.options.catalog);
      if (sameGemLevels(next, current)) {
        next = lowerGemsAskingFor(
          current,
          unmet.map((a) => a.id),
          this.options.catalog,
        );
      }
      if (sameGemLevels(next, current)) {
        // A gap no gem level causes: PoB also asks a flat amount per support gem of an attribute
        // (CalcSetup "Support Gems"), whatever the level, which the catalog does not list. The
        // skeleton is a measurement aid whose attributes come from tree and gear in later stages
        // (gate G3 checks every stage), and PoB's damage does not depend on the requirement, so
        // the measurement stays valid: it is kept and the gap is named, never hidden.
        this.options.logger.warn(
          "skeleton keeps an attribute requirement that no gem level can lower",
          {
            candidate: job.candidateKey,
            attributes: Object.fromEntries(
              unmet.flatMap((a) => [
                [a.have, stats[a.have]],
                [a.need, stats[a.need]],
              ]),
            ),
            causes: await this.requirementCauses(current, job, unmet, stats),
          },
        );
        return current;
      }
      current = next;
    }
    throw new Error(
      `The skeleton of ${job.candidateKey} still misses attribute requirements after ${String(maxRounds)} rounds of lowering gem levels`,
    );
  }

  /** S5: optimises the endgame tree of the chosen build and measures it with every target profile. */
  async optimizeTree(input: TargetRequest): Promise<TargetTree> {
    const settings = this.options.target;
    if (settings === undefined)
      throw new Error("The target tree settings (stages.json s5) are not configured");
    if (this.options.catalog.dataReleaseId !== input.request.dataReleaseId) {
      throw new Error(
        `Request targets ${input.request.dataReleaseId} but the loaded catalog is ${this.options.catalog.dataReleaseId}`,
      );
    }
    const start = BuildState.parse({ ...input.state, tree: { allocated: [], ascendancy: [] } });
    const job = {
      request: input.request,
      profile: input.profile,
      candidateKey: input.candidate.key,
      classId: input.candidate.classId,
      budget: input.passivePoints,
      objective: this.objectiveFor(settings.objective, input.profile.mainSkillId, input.request),
      calcProfile: settings.calcProfiles[0] as CalcProfileId,
      ...(input.steer === undefined ? {} : { steer: input.steer }),
      priority: candidatePassives(input.candidate),
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
    };
    const result = await this.optimizeMainTree(start, job, settings);
    // Checked before the ascendancy search, which would spend a whole search on a failed target.
    if (!result.feasible) {
      throw new Error(
        `The tree optimisation could not meet the objective floors: ${JSON.stringify(result.violations)}`,
      );
    }
    const allocated = result.allocated.map((nodeId) => ({ nodeId }));
    const ascendancy =
      input.ascendancyPoints === undefined || input.candidate.ascendancyId === undefined
        ? []
        : await this.optimizeAscendancy(
            BuildState.parse({ ...start, tree: { allocated, ascendancy: [] } }),
            input.candidate.ascendancyId,
            input.ascendancyPoints,
            {
              request: input.request,
              profile: input.profile,
              objective: this.objectiveFor(
                settings.objective,
                input.profile.mainSkillId,
                input.request,
              ),
              calcProfile: settings.calcProfiles[0] as CalcProfileId,
              priority: candidatePassives(input.candidate),
              ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
            },
          );
    const state = BuildState.parse({ ...start, tree: { allocated, ascendancy } });
    const calcs = await this.options.calc.calculate({
      state,
      profiles: settings.calcProfiles,
      overrides: input.request.calcOverrides,
    });
    // The target is the validated endgame build: an incomplete tree or a failed measurement must
    // show up as a failed job, never as a target with missing numbers.
    for (const [profileId, outcome] of Object.entries(calcs)) {
      if (outcome.status === "failed") {
        throw new Error(
          `The engine could not measure the target tree (profile ${profileId}): ${outcome.error.message}`,
        );
      }
    }
    return { state, calcs };
  }

  /** S6: orders the target tree into nested stages and measures each stage. */
  async optimizeProgression(input: ProgressionRequest): Promise<ProgressionStageTree[]> {
    const settings = this.options.progression;
    if (settings === undefined) {
      throw new Error("The progression settings (stages.json s6) are not configured");
    }
    if (this.options.catalog.dataReleaseId !== input.request.dataReleaseId) {
      throw new Error(
        `Request targets ${input.request.dataReleaseId} but the loaded catalog is ${this.options.catalog.dataReleaseId}`,
      );
    }
    const base = BuildState.parse({
      ...input.target.state,
      tree: { allocated: [], ascendancy: [] },
    });
    const graph = this.graphFor(input.candidate.classId);
    const targetNodes = input.target.state.tree.allocated.map((n) => n.nodeId as PassiveNodeId);
    const result = await this.options.pob.withBuild(base, (handle) =>
      (this.options.optimizeStages ?? optimizeProgression)({
        graph,
        target: targetNodes,
        stages: input.stages.map((s) => ({
          key: s.key,
          budget: s.budget,
          ...(s.respecMinGainRatio === undefined
            ? {}
            : { respecMinGainRatio: s.respecMinGainRatio }),
        })),
        ...(settings.respec === undefined
          ? {}
          : { respec: this.respecFor(settings.respec, input.profile.mainSkillId) }),
        objective: this.objectiveFor(settings.objective, input.profile.mainSkillId, input.request),
        evaluator: createPobTreeEvaluator({
          pool: this.options.pool,
          handle,
          profile: settings.calcProfiles[0] as CalcProfileId,
          baseAllocated: [],
          overrides: input.request.calcOverrides,
          ...this.rebaseOptions({ search: "progression", candidate: input.candidate.key }),
        }),
        config: this.options.optimizerConfig,
        priorityNodeIds: input.profile.relevantNodes.filter((id) => graph.has(id)),
        ...(input.onProgress === undefined ? {} : { onProgress: () => input.onProgress?.() }),
      }),
    );
    if (result.failedEvaluationCount > 0) {
      this.options.logger.info("progression had failed evaluations", {
        candidate: input.candidate.key,
        failedEvaluations: result.failedEvaluationCount,
        firstFailures: result.failedEvaluations.slice(0, 3),
      });
    }
    if (result.respecSkipped.length > 0) {
      this.options.logger.warn("progression skipped respec checks it could not calculate", {
        candidate: input.candidate.key,
        respecSkipped: result.respecSkipped,
      });
    }
    // The skipped checks are stored with their stage, so plan and guide show them, not only the log.
    const skippedByStage = new Map(result.respecSkipped.map((s) => [s.stageKey, s.reason]));
    for (const key of skippedByStage.keys()) {
      if (!result.stages.some((s) => s.key === key)) {
        throw new Error(`The optimiser skipped the respec check of unknown stage ${key}`);
      }
    }
    // A declined respec is stored with its stage; its re-pick is measured in the stage's state.
    const declinedByStage = new Map<string, RespecDecline>();
    for (const decline of result.respecDeclined) {
      if (!result.stages.some((s) => s.key === decline.stageKey)) {
        throw new Error(`The optimiser declined the respec of unknown stage ${decline.stageKey}`);
      }
      if (declinedByStage.has(decline.stageKey)) {
        throw new Error(
          `The optimiser declined the respec of stage ${decline.stageKey} more than once`,
        );
      }
      declinedByStage.set(decline.stageKey, decline);
    }
    const last = result.stages.at(-1);
    if (last === undefined || last.allocated.length < targetNodes.length) {
      throw new Error(
        `The last stage ends with ${last?.allocated.length ?? 0} of ${targetNodes.length} target nodes; raise its passive points`,
      );
    }
    const targetLevel = input.target.state.level;
    if (
      input.target.state.tree.ascendancy.length > 0 &&
      !input.stages.some((s) => s.level >= targetLevel)
    ) {
      throw new Error(
        `No progression stage reaches the target level ${String(targetLevel)}, so the target's ascendancy nodes would be missing from every stage; extend the last stage`,
      );
    }
    // With a trial schedule the stages carry prefixes of one allocation order; without it the
    // target's own list (the search's order) goes to the stages at the target level as before.
    const scheduled = input.stages.some((s) => (s.ascendancyPoints ?? 0) > 0);
    const orderedAscendancy = scheduled
      ? this.orderedAscendancy(
          input.candidate.ascendancyId,
          input.target.state.tree.ascendancy,
          input.target.state,
        )
      : input.target.state.tree.ascendancy;
    const out: ProgressionStageTree[] = [];
    let declinedMeasurements = 0;
    for (const stage of result.stages) {
      const stageInput = input.stages.find((s) => s.key === stage.key);
      const level = stageInput?.level;
      if (level === undefined) throw new Error(`Stage ${stage.key} has no level`);
      const respecSkipped = skippedByStage.get(stage.key);
      if (!stage.feasible) {
        throw new Error(
          `Stage ${stage.key} could not meet the objective floors: ${JSON.stringify(stage.violations)}`,
        );
      }
      // The gems of a stage are at the level its character level allows, not at the target's.
      // The release only knows the ascendancy points in total, not when they are granted: the
      // stage's `ascendancyPoints` (the product owner's trial schedule, s6.ascendancyUnlocks) say
      // how many of the target's ascendancy nodes it carries, the first ones of an order PoB can
      // allocate one by one, so every stage extends the one before. Without them the nodes belong
      // to the stages at the target level and to no earlier one. The target level takes them all.
      const ascendancy =
        level >= input.target.state.level
          ? [...orderedAscendancy]
          : orderedAscendancy.slice(0, Math.max(0, stageInput?.ascendancyPoints ?? 0));
      // A campaign stage plays its own gems (S6.gems) when the request has them; their levels
      // are caps like the target's.
      const state = scaleGemLevels(
        BuildState.parse({
          ...base,
          level,
          tree: { allocated: stage.allocated.map((nodeId) => ({ nodeId })), ascendancy },
          ...(stageInput?.skills === undefined ? {} : { skills: stageInput.skills }),
        }),
        level,
        this.options.catalog,
      );
      const measured = {
        state,
        calcs: await this.options.calc.calculate({
          state,
          profiles: settings.calcProfiles,
          overrides: input.request.calcOverrides,
        }),
      };
      // The caller finishes the stage (attribute choice) before the re-pick is measured from it,
      // so the declined respec's gain is derived from the calculation the stage keeps.
      const finished =
        input.finishStage === undefined ? measured : await input.finishStage(measured);
      for (const [profileId, outcome] of Object.entries(finished.calcs)) {
        if (outcome.status === "failed") {
          throw new Error(
            `The engine could not measure stage ${stage.key} (profile ${profileId}): ${outcome.error.message}`,
          );
        }
      }
      const decline = declinedByStage.get(stage.key);
      const respecDeclined =
        decline === undefined
          ? undefined
          : await this.measureDeclinedRespec(decline, finished.state, finished.calcs, {
              profiles: settings.calcProfiles,
              gainProfile: settings.calcProfiles[0] as CalcProfileId,
              overrides: input.request.calcOverrides,
            });
      const tree: ProgressionStageTree = {
        key: stage.key,
        state: finished.state,
        allocationOrder: stage.allocationOrder,
        respecs: stage.respecs,
        unspent: stage.unspent,
        ...(respecSkipped === undefined ? {} : { respecSkipped }),
        ...(respecDeclined === undefined ? {} : { respecDeclined }),
        calcs: finished.calcs,
      };
      if (respecDeclined !== undefined) {
        checkDeclinedRespec(tree);
        declinedMeasurements += Object.keys(respecDeclined.alternative.calcs).length;
        this.warnOnGainMismatch(stage.key, respecDeclined, stageInput?.respecMinGainRatio);
      }
      out.push(tree);
    }
    if (declinedByStage.size > 0) {
      // These calculations run one stage after another once the search is done; they count against
      // no budget (not the optimiser's maxEvaluations, not maxRespecs), so the log says how many ran.
      this.options.logger.info("progression measured the re-picks the rule declined", {
        candidate: input.candidate.key,
        stages: [...declinedByStage.keys()],
        measurements: declinedMeasurements,
      });
    }
    return out;
  }

  /**
   * The server measures the gain in the stage's state, the rule decided on the evaluator's base
   * (target level, target gem levels, no ascendancy). Both use the same profile, but the numbers
   * can differ; a gain on the other side of the stage's threshold is logged, the reasons stay the
   * optimiser's.
   */
  private warnOnGainMismatch(
    stageKey: string,
    declined: RespecDeclined,
    threshold: number | undefined,
  ): void {
    if (declined.gain.status !== "ok" || threshold === undefined) return;
    const belowReported = declined.reasons.includes("gain_below_threshold");
    const below = declined.gain.value < threshold;
    if (belowReported !== below) {
      this.options.logger.warn(
        "the measured gain of a declined re-pick disagrees with the rule's threshold decision",
        {
          stage: stageKey,
          gain: declined.gain.value,
          threshold,
          reasons: declined.reasons,
        },
      );
    }
  }

  /**
   * Measures the re-pick the respec rule declined the way the stage is measured (the stage's state
   * with only the tree replaced, every S6 profile, the persisting calc port) and derives the gain on
   * the rule's metric in `gainProfile`. That is the profile of the optimiser's evaluator, but the
   * evaluator measures on its own base (the target's level and gem levels, no ascendancy), not in
   * the stage's state, so this gain can differ from the number the rule decided on.
   * A failed measurement stays a failed outcome and a failed gain; a missing value is uncalibrated.
   */
  private async measureDeclinedRespec(
    decline: RespecDecline,
    stageState: BuildState,
    stageCalcs: Record<CalcProfileId, CalcOutcome>,
    job: {
      profiles: readonly CalcProfileId[];
      gainProfile: CalcProfileId;
      overrides: ConfigOverrides;
    },
  ): Promise<RespecDeclined> {
    // A node the stage keeps keeps the attribute the stage chose for it; the re-pick's own
    // attribute nodes stay without a choice, as the rule measured them.
    const chosen = new Map(
      stageState.tree.allocated.flatMap((n) =>
        n.attribute === undefined ? [] : [[n.nodeId, n.attribute] as const],
      ),
    );
    const state = BuildState.parse({
      ...stageState,
      tree: {
        ...stageState.tree,
        allocated: decline.allocated.map((nodeId) => {
          const attribute = chosen.get(nodeId);
          return attribute === undefined ? { nodeId } : { nodeId, attribute };
        }),
      },
    });
    const calcs = await this.options.calc.calculate({
      state,
      profiles: job.profiles,
      overrides: job.overrides,
    });
    for (const [profileId, outcome] of Object.entries(calcs)) {
      if (outcome.status === "failed") {
        this.options.logger.warn("the engine could not measure a declined re-pick", {
          stage: decline.stageKey,
          profile: profileId,
          error: outcome.error,
        });
      }
    }
    const gain = await this.respecGain(
      decline.metric,
      stageCalcs[job.gainProfile],
      calcs[job.gainProfile],
      job.gainProfile,
    );
    if (gain.status === "uncalibrated") {
      this.options.logger.warn("the gain of a declined re-pick is uncalibrated", {
        stage: decline.stageKey,
        reason: gain.reason,
      });
    } else if (gain.status === "failed") {
      this.options.logger.warn("the gain of a declined re-pick could not be derived", {
        stage: decline.stageKey,
        error: gain.error,
      });
    }
    return {
      reasons: decline.reasons,
      metric: decline.metric,
      refunds: decline.refunds,
      alternative: { calcs },
      gain,
    };
  }

  /** `RespecDeclined.gain` from one PoB result of the stage and one of the re-pick. */
  private async respecGain(
    metric: string,
    nested: CalcOutcome | undefined,
    alternative: CalcOutcome | undefined,
    profile: CalcProfileId,
  ): Promise<RespecDeclined["gain"]> {
    // Both were asked for this profile: a missing one is the calc port's fault, not missing data.
    if (nested === undefined || alternative === undefined) {
      return {
        status: "failed",
        error: {
          code: "calc_profile_missing",
          message: `The engine returned no calculation of the ${nested === undefined ? "stage" : "re-pick"} in profile ${profile}`,
        },
      };
    }
    if (nested.status === "failed") return { status: "failed", error: nested.error };
    if (alternative.status === "failed") return { status: "failed", error: alternative.error };
    const [before, after] = await Promise.all([
      this.options.calc.getResult(nested.calcId),
      this.options.calc.getResult(alternative.calcId),
    ]);
    if (before === undefined || after === undefined) {
      const missing = [
        ...(before === undefined ? [nested.calcId] : []),
        ...(after === undefined ? [alternative.calcId] : []),
      ];
      return {
        status: "failed",
        error: {
          code: "calc_result_missing",
          message: `The result${missing.length > 1 ? "s" : ""} ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not stored`,
        },
      };
    }
    const nestedValue = before.stats[metric];
    const alternativeValue = after.stats[metric];
    if (nestedValue === undefined || alternativeValue === undefined) {
      return {
        status: "uncalibrated",
        reason: `Path of Building reported no ${metric} for the ${nestedValue === undefined ? "stage" : "re-pick"}.`,
      };
    }
    // Like the rule, a relative gain needs a positive value of the stage.
    if (nestedValue <= 0) {
      return {
        status: "uncalibrated",
        reason: `The stage measures no positive ${metric}, so there is no relative gain.`,
      };
    }
    if (before.calcId === after.calcId) {
      return {
        status: "uncalibrated",
        reason: "The stage and its re-pick share one calculation, so there is no gain to compare.",
      };
    }
    const pob = (r: CalcResult) => ({
      kind: "pob" as const,
      pobVersion: r.pobVersion,
      dataReleaseId: r.dataReleaseId,
      calcProfile: r.calcProfile,
      calcId: r.calcId,
    });
    return {
      status: "ok",
      value: alternativeValue / nestedValue - 1,
      source: {
        kind: "derived",
        formula: RESPEC_GAIN_FORMULA,
        formulaVersion: RESPEC_GAIN_VERSION,
        inputs: [pob(before), pob(after)],
      },
    };
  }

  /**
   * The main tree of the target. With `unsupportedMods: avoid` each round measures the result and
   * bans the nodes PoB names as the source of lines it does not calculate, then searches again (PoB
   * names the source only for a built tree).
   */
  private async optimizeMainTree(
    start: BuildState,
    job: Parameters<PobSkeleton["optimizeFrom"]>[1],
    settings: Pick<TargetSettings, "unsupportedMods" | "unsupportedMaxRounds" | "warmRefineRounds">,
  ): Promise<TreeOptimizeResult> {
    const avoid = (settings.unsupportedMods ?? "avoid") === "avoid";
    const maxRounds = settings.unsupportedMaxRounds ?? DEFAULT_UNSUPPORTED_ROUNDS;
    const nodes = new Map<PassiveNodeId, PassiveNode>(
      this.options.catalog.list("passiveNode").map((e) => {
        const node = e.entity as PassiveNode;
        return [node.id, node];
      }),
    );
    const banned = new Set<PassiveNodeId>();
    let previous: readonly PassiveNodeId[] = [];
    for (let round = 0; ; round += 1) {
      // Later rounds continue from the previous tree minus the banned nodes (and what hung on them).
      const result = await this.optimizeFrom(
        start,
        job,
        [...banned],
        previous,
        settings.warmRefineRounds,
      );
      if (!avoid) return result;
      if (!result.feasible) {
        if (banned.size === 0) return result;
        throw new Error(
          `The tree search found no feasible tree after banning the nodes ${JSON.stringify([...banned])} (their mods are not calculated by Path of Building)`,
        );
      }
      // The start's ascendancy nodes stay (S3 searches the main tree on top of them).
      const state = BuildState.parse({
        ...start,
        tree: { allocated: result.allocated.map((nodeId) => ({ nodeId })), ascendancy: [] },
      });
      const unsupported = await this.unsupportedPassives(state, start.tree.ascendancy, job);
      const chosen = new Set<PassiveNodeId>(result.allocated);
      // S3 searches on top of the candidate's ascendancy, whose nodes are checked by its own search.
      for (const id of start.tree.ascendancy) unsupported.delete(id as PassiveNodeId);
      const triggers = new Map<PassiveNodeId, string[]>();
      const unattributed: string[] = [];
      for (const [id, lines] of unsupported) {
        if (chosen.has(id)) triggers.set(id, lines);
        else unattributed.push(...lines);
      }
      for (const id of result.allocated) {
        if (!nodes.has(id)) {
          throw new Error(`The tree search allocated the node ${id}, which is not in the catalog`);
        }
      }
      if (unattributed.length > 0) {
        this.options.logger.warn(
          "PoB does not calculate mod lines of passives the search did not choose",
          {
            candidate: job.candidateKey,
            lines: unattributed,
          },
        );
      }
      if (triggers.size === 0) return result;
      if (round + 1 >= maxRounds) {
        throw new Error(
          `The tree search still picks nodes whose mods Path of Building does not calculate after ${String(maxRounds)} rounds: ${JSON.stringify(Object.fromEntries(triggers))}`,
        );
      }
      // A node the player asked for is never banned: say so instead of failing in the next round.
      const asked = (job.steer?.required ?? []).filter((id) => triggers.has(id as PassiveNodeId));
      if (asked.length > 0) {
        throw new Error(
          `The comment asks for nodes whose mods Path of Building does not calculate: ${JSON.stringify(Object.fromEntries(asked.map((id) => [id, triggers.get(id as PassiveNodeId)])))}. Comment on the tree again without them.`,
        );
      }
      this.options.logger.info("tree search avoids nodes PoB does not calculate", {
        candidate: job.candidateKey,
        nodes: [...triggers.keys()],
        lines: Object.fromEntries(triggers),
      });
      for (const id of triggers.keys()) banned.add(id);
      previous = result.allocated;
    }
  }

  /** Tree optimisation within a budget (from an empty tree, or from `warmStart`); logs when it ends incomplete. */
  private async optimizeFrom(
    start: BuildState,
    job: {
      request: SkeletonRequest["request"];
      profile: SkeletonRequest["profile"];
      candidateKey: string;
      classId: string;
      budget: number;
      objective: {
        weights: Record<string, number>;
        floors: Record<string, number>;
        floorsFromMetrics?: Record<string, string>;
      };
      calcProfile: CalcProfileId;
      /** The player's comment on the tree, as node constraints. */
      steer?: TargetRequest["steer"];
      /** Nodes to look at first after the steered ones, e.g. the candidate's own passives. */
      priority?: readonly PassiveNodeId[];
      /** Reports that the search is alive after every batch of calculations. */
      onProgress?: () => void;
    },
    /** Nodes the search must not take besides the player's exclusions. */
    avoided: readonly PassiveNodeId[] = [],
    /**
     * Nodes to start from (the previous result without the avoided ones) instead of an empty tree.
     * The optimizer measures this tree as its base, so score scales come from it in later rounds.
     */
    warmStart: readonly PassiveNodeId[] = [],
    /** Refine rounds when `warmStart` is not empty; the configured maximum applies without it. */
    warmRefineRounds?: number,
  ): Promise<TreeOptimizeResult> {
    const graph = this.graphFor(job.classId);
    const excluded = [
      ...job.request.exclusions
        .filter((e) => e.kind === "passiveNode")
        .map((e) => e.id as PassiveNodeId),
      ...avoided,
      ...(job.steer?.forbidden ?? []).map((id) => id as PassiveNodeId),
    ];
    const required = (job.steer?.required ?? []).map((id) => id as PassiveNodeId);
    const outside = required.filter((id) => !graph.has(id));
    if (outside.length > 0) {
      throw new Error(
        `The comment asks for nodes outside the main tree of this class: ${JSON.stringify(outside)}`,
      );
    }
    const forbiddenRequired = required.filter((id) => excluded.includes(id));
    if (forbiddenRequired.length > 0) {
      throw new Error(
        `The comment asks for nodes that are excluded or forbidden: ${JSON.stringify(forbiddenRequired)}`,
      );
    }
    const steered = (job.steer?.priority ?? []).map((id) => id as PassiveNodeId);
    const optimize = this.options.optimize ?? optimizeTree;
    const startedAt = Date.now();
    // What is left of the earlier tree once banned nodes (and what hung on them) are gone.
    const startNodes = connectedPart(graph, warmStart, new Set(excluded));
    const result: TreeOptimizeResult = await this.options.pob.withBuild(start, (handle) =>
      optimize({
        graph,
        allocated: startNodes,
        budget: job.budget,
        objective: job.objective,
        evaluator: createPobTreeEvaluator({
          pool: this.options.pool,
          handle,
          profile: job.calcProfile,
          baseAllocated: [],
          overrides: job.request.calcOverrides,
          ...this.rebaseOptions({ search: "main tree", candidate: job.candidateKey }),
        }),
        config:
          startNodes.length > 0 && warmRefineRounds !== undefined
            ? {
                ...this.options.optimizerConfig,
                maxRefineRounds: Math.min(
                  this.options.optimizerConfig.maxRefineRounds,
                  warmRefineRounds,
                ),
              }
            : this.options.optimizerConfig,
        priorityNodeIds: [
          ...new Set([...steered, ...(job.priority ?? []), ...job.profile.relevantNodes]),
        ].filter((id) => graph.has(id)),
        ...(required.length === 0 ? {} : { requiredNodeIds: required }),
        forbiddenNodeIds: excluded.filter((id) => graph.has(id)),
        ...(job.onProgress === undefined ? {} : { onProgress: () => job.onProgress?.() }),
      }),
    );
    this.logSearch("main tree", job.candidateKey, result, startedAt, avoided.length);
    if (!result.feasible || result.failedEvaluationCount > 0) {
      this.options.logger.info("tree optimisation is incomplete", {
        candidate: job.candidateKey,
        feasible: result.feasible,
        violations: result.violations,
        failedEvaluations: result.failedEvaluationCount,
        firstFailures: result.failedEvaluations.slice(0, 3),
        stoppedBy: result.stoppedBy,
      });
    }
    return result;
  }

  /**
   * The target's ascendancy nodes in an order PoB can allocate one by one (each next to the start
   * or to an earlier one), keeping the search's own order where it already works. A prefix of it
   * is a valid allocation, which the stages' nesting relies on. The start node is no point and is
   * left out where the target lists it.
   */
  private orderedAscendancy(
    ascendancyId: string,
    nodeIds: readonly PassiveNodeId[],
    state: BuildState,
  ): readonly PassiveNodeId[] {
    if (nodeIds.length === 0) return nodeIds;
    const entry = this.options.catalog.get({ kind: "ascendancy", id: ascendancyId });
    if (entry === undefined) throw new Error(`Ascendancy ${ascendancyId} is not in the catalog`);
    const startNodeId = (entry.entity as Ascendancy).startNodeId;
    if (startNodeId === undefined) {
      throw new Error(`Ascendancy ${ascendancyId} has no start node in the catalog`);
    }
    const nodes = this.options.catalog.list("passiveNode").map((e) => e.entity as PassiveNode);
    const graph = TreeGraph.buildAscendancy(nodes, ascendancyId as AscendancyId, startNodeId);
    // A node that grants a skill of the build (the minion of an ascendancy notable) comes with the
    // first trial points: without it the stage would play a skill it does not have.
    const granting = this.grantingNodes(nodes, graph, state, ascendancyId);
    const missing = granting.filter((id) => !nodeIds.includes(id));
    if (missing.length > 0) {
      this.options.logger.warn(
        "the target's ascendancy lacks nodes that grant skills of its setups; the stages play those skills without them",
        { ascendancy: ascendancyId, nodes: missing },
      );
    }
    const ordered = graph.allocationOrder(
      withPathsFirst(
        graph,
        nodeIds.filter((id) => id !== startNodeId),
        granting,
      ),
    ) as PassiveNodeId[];
    if (!graph.isConnected(new Set(ordered))) {
      throw new Error(
        `The target's ascendancy nodes of ${ascendancyId} are not connected to the ascendancy start`,
      );
    }
    return ordered;
  }

  /**
   * The ascendancy nodes to take on top of the finished main tree: a search in the ascendancy's
   * own graph with the release's point limit. The loaded build already has the main tree, so the
   * evaluator tracks the ascendancy nodes alone (its base is empty in that sense).
   */
  private async optimizeAscendancy(
    withMainTree: BuildState,
    ascendancyId: string,
    points: number,
    job: {
      request: SkeletonRequest["request"];
      profile: SkeletonRequest["profile"];
      objective: {
        weights: Record<string, number>;
        floors: Record<string, number>;
        floorsFromMetrics?: Record<string, string>;
      };
      calcProfile: CalcProfileId;
      /** Nodes to look at first besides the profile's, e.g. the candidate's own passives. */
      priority?: readonly PassiveNodeId[];
      /** Reports that the search is alive after every batch of calculations. */
      onProgress?: () => void;
    },
  ): Promise<PassiveNodeId[]> {
    const entry = this.options.catalog.get({ kind: "ascendancy", id: ascendancyId });
    if (entry === undefined) throw new Error(`Ascendancy ${ascendancyId} is not in the catalog`);
    const startNodeId = (entry.entity as Ascendancy).startNodeId;
    if (startNodeId === undefined) {
      throw new Error(`Ascendancy ${ascendancyId} has no start node in the catalog`);
    }
    const nodes = this.options.catalog.list("passiveNode").map((e) => e.entity as PassiveNode);
    const graph = TreeGraph.buildAscendancy(nodes, ascendancyId as AscendancyId, startNodeId);
    const excluded = job.request.exclusions
      .filter((e) => e.kind === "passiveNode")
      .map((e) => e.id as PassiveNodeId);
    const optimize = this.options.optimize ?? optimizeTree;
    const avoid = (this.options.target?.unsupportedMods ?? "avoid") === "avoid";
    const banned = new Set<PassiveNodeId>(excluded);
    // The search measures the main skill only, so a node that grants another skill of the build
    // (an ascendancy minion) would never be taken; it is required unless the player excluded it.
    const granting = this.grantingNodes(nodes, graph, withMainTree, ascendancyId);
    const required = granting.filter((id) => !banned.has(id));
    const excludedGranting = granting.filter((id) => banned.has(id));
    if (excludedGranting.length > 0) {
      this.options.logger.warn(
        "the player excluded ascendancy nodes that grant skills of the setups; the build keeps those skills without them",
        { ascendancy: ascendancyId, nodes: excludedGranting },
      );
    }
    if (required.length > 0) {
      this.options.logger.info("ascendancy search requires nodes that grant skills of the build", {
        ascendancy: ascendancyId,
        nodes: required,
      });
    }
    const maxRounds = this.options.target?.unsupportedMaxRounds ?? DEFAULT_UNSUPPORTED_ROUNDS;
    if (!avoid) {
      this.options.logger.info("ascendancy search accepts mods PoB does not calculate", {
        ascendancy: ascendancyId,
      });
    }
    // Each round searches without the nodes banned so far; a node is banned when PoB names it as the
    // source of a line it does not calculate. The rounds end when the result has none (or at the cap).
    for (let round = 0; ; round += 1) {
      const startedAt = Date.now();
      const result: TreeOptimizeResult = await this.options.pob.withBuild(withMainTree, (handle) =>
        optimize({
          graph,
          allocated: [],
          budget: points,
          objective: job.objective,
          evaluator: createPobTreeEvaluator({
            pool: this.options.pool,
            handle,
            profile: job.calcProfile,
            baseAllocated: [],
            overrides: job.request.calcOverrides,
            ...this.rebaseOptions({ search: "ascendancy", candidate: ascendancyId }),
          }),
          config: this.options.optimizerConfig,
          priorityNodeIds: [
            ...new Set([...(job.priority ?? []), ...job.profile.relevantNodes]),
          ].filter((id) => graph.has(id)),
          ...(required.length === 0 ? {} : { requiredNodeIds: required }),
          forbiddenNodeIds: [...banned].filter((id) => graph.has(id) && !required.includes(id)),
          ...(job.onProgress === undefined ? {} : { onProgress: () => job.onProgress?.() }),
        }),
      );
      this.logSearch("ascendancy", ascendancyId, result, startedAt, round);
      this.checkAscendancyResult(result, ascendancyId);
      if (!avoid) return result.allocated;
      const unsupported = await this.unsupportedPassives(withMainTree, result.allocated, job);
      // Only the ascendancy nodes of this search are banned; lines the main tree carries are named
      // by their own passives and are no reason to ban an ascendancy node.
      const chosen = new Set<PassiveNodeId>(result.allocated);
      const triggers = new Map<PassiveNodeId, string[]>();
      for (const id of result.allocated) {
        if (!nodes.some((n) => n.id === id)) {
          throw new Error(`Ascendancy node ${id} is not in the catalog`);
        }
      }
      const mainTree = new Set<string>(withMainTree.tree.allocated.map((n) => n.nodeId));
      const unattributed: string[] = [];
      for (const [id, lines] of unsupported) {
        if (chosen.has(id)) triggers.set(id, lines);
        else if (!mainTree.has(id)) unattributed.push(...lines);
      }
      if (unattributed.length > 0) {
        this.options.logger.info(
          "PoB does not calculate lines of passives outside this ascendancy search",
          {
            ascendancy: ascendancyId,
            lines: unattributed,
          },
        );
      }
      // A required node stays even when PoB names it: the skill it grants is the reason it is there.
      const bad = [...triggers.keys()].filter((id) => !required.includes(id));
      if (bad.length === 0) return result.allocated;
      if (round + 1 >= maxRounds) {
        throw new Error(
          `The ascendancy search still picks nodes whose mods Path of Building does not calculate after ${String(maxRounds)} rounds`,
        );
      }
      this.options.logger.info("ascendancy search avoids nodes PoB does not calculate", {
        ascendancy: ascendancyId,
        nodes: bad,
        lines: Object.fromEntries(triggers),
      });
      for (const id of bad) banned.add(id);
    }
  }

  /**
   * The ascendancy nodes (start excluded) that grant a skill of the state's setups. A granted name
   * several catalog gems share is not guessed: the node is left out and the log says so.
   */
  private grantingNodes(
    nodes: readonly PassiveNode[],
    graph: TreeGraph,
    state: BuildState,
    ascendancyId: string,
  ): PassiveNodeId[] {
    const { catalog, logger } = this.options;
    const found = skillGrantingNodes(
      nodes.filter((n) => graph.has(n.id) && n.id !== graph.start),
      state,
      (gemId) => catalog.get({ kind: "gem", id: gemId })?.name,
      (name) => this.gemNameCount(name),
    );
    if (found.ambiguous.length > 0) {
      logger.warn(
        "ascendancy nodes grant a skill whose name several gems share; they are not required",
        { ascendancy: ascendancyId, nodes: found.ambiguous },
      );
    }
    return found.nodes;
  }

  private gemNameCounts: Map<string, number> | undefined;

  /** How many catalog gems carry this name (case ignored). */
  private gemNameCount(name: string): number {
    if (this.gemNameCounts === undefined) {
      const counts = new Map<string, number>();
      for (const entry of this.options.catalog.list("gem")) {
        if (entry.name === undefined) continue;
        const key = entry.name.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      this.gemNameCounts = counts;
    }
    return this.gemNameCounts.get(name.toLowerCase()) ?? 0;
  }

  /** One line per search: how many engine evaluations it took, why it stopped and how long it ran. */
  private logSearch(
    search: "main tree" | "ascendancy",
    key: string,
    result: TreeOptimizeResult,
    startedAt: number,
    /** Ascendancy: the ban round; main tree: how many nodes were banned before this search. */
    roundOrBanned?: number,
  ): void {
    this.options.logger.info("tree search finished", {
      search,
      key,
      ...(roundOrBanned === undefined
        ? {}
        : { [search === "main tree" ? "bannedNodes" : "round"]: roundOrBanned }),
      evaluations: result.evaluations,
      stoppedBy: result.stoppedBy,
      refineStoppedBy: result.refineStoppedBy,
      truncated: result.truncated,
      failedEvaluations: result.failedEvaluationCount,
      durationMs: Date.now() - startedAt,
    });
  }

  private checkAscendancyResult(result: TreeOptimizeResult, ascendancyId: string): void {
    if (!result.feasible) {
      throw new Error(
        `The ascendancy search could not meet the objective floors: ${JSON.stringify(result.violations)}`,
      );
    }
    if (result.failedEvaluationCount > 0) {
      // A search whose evaluations failed can end empty, which would look like "no ascendancy".
      if (result.allocated.length === 0) {
        throw new Error(
          `The engine could not evaluate any ascendancy node (first failures: ${JSON.stringify(result.failedEvaluations.slice(0, 3))})`,
        );
      }
      this.options.logger.warn("ascendancy search had failed evaluations", {
        ascendancy: ascendancyId,
        failedEvaluations: result.failedEvaluationCount,
        firstFailures: result.failedEvaluations.slice(0, 3),
      });
    }
  }

  /**
   * The passives (by id) whose lines PoB does not calculate in this state, each with its lines, from
   * the sources PoB names for them. A result with such lines but no sources fails: matching by
   * the line's text would ban a passive for a line another item or passive carries.
   */
  private async unsupportedPassives(
    withMainTree: BuildState,
    ascendancy: readonly PassiveNodeId[],
    job: { request: SkeletonRequest["request"]; calcProfile: CalcProfileId },
  ): Promise<Map<PassiveNodeId, string[]>> {
    const state = BuildState.parse({
      ...withMainTree,
      tree: { ...withMainTree.tree, ascendancy: [...ascendancy] },
    });
    const outcomes = await this.options.calc.calculate({
      state,
      profiles: [job.calcProfile],
      overrides: job.request.calcOverrides,
    });
    const outcome = outcomes[job.calcProfile];
    if (outcome?.status !== "ok") {
      throw new Error(
        `The engine could not measure the ascendancy nodes (profile ${job.calcProfile})`,
      );
    }
    const loaded = await this.options.calc.getResult(outcome.calcId);
    if (loaded === undefined) {
      throw new Error(`The result ${outcome.calcId} of the ascendancy measurement is gone`);
    }
    if (loaded.unsupportedMods.length > 0 && loaded.unsupportedModSources === undefined) {
      throw new Error(
        `The engine reports mods it does not calculate but not where they come from (result ${outcome.calcId})`,
      );
    }
    const byPassive = new Map<PassiveNodeId, string[]>();
    for (const mod of loaded.unsupportedModSources ?? []) {
      for (const source of mod.sources) {
        if (source.kind !== "passive") continue;
        const known = byPassive.get(source.nodeId) ?? [];
        if (!known.includes(mod.line)) known.push(mod.line);
        byPassive.set(source.nodeId, known);
      }
    }
    return byPassive;
  }

  /** How the tree searches' evaluators patch their states (config/optimizer/tree.json). */
  private rebaseOptions(context: {
    search: "main tree" | "ascendancy" | "progression";
    candidate: string;
  }): Pick<PobTreeEvaluatorOptions, "rebaseMinNodes" | "onRebaseFailed"> {
    const min = this.options.optimizerConfig.rebaseMinNodes;
    return {
      ...(min === undefined ? {} : { rebaseMinNodes: min }),
      onRebaseFailed: (error) => {
        // The request failed, so PoB built nothing: slower from here on, same numbers (a tree PoB
        // builds differently fails the search instead).
        this.options.logger.warn("tree search patches every state from the loaded build", {
          ...context,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    };
  }

  private graphFor(classId: string): TreeGraph {
    const cached = this.graphs.get(classId);
    if (cached !== undefined) return cached;
    const entry = this.options.catalog.get({ kind: "characterClass", id: classId });
    if (entry === undefined) throw new Error(`Class ${classId} is not in the catalog`);
    const nodes = this.options.catalog.list("passiveNode").map((e) => e.entity as PassiveNode);
    const graph = TreeGraph.build(nodes, (entry.entity as CharacterClass).startNodeId);
    this.graphs.set(classId, graph);
    return graph;
  }
}

/**
 * The part of `nodes` that still hangs on the class start without the `blocked` nodes, so a search
 * can continue from a tree whose nodes were banned (nodes cut off from the start are dropped).
 */
export function connectedPart(
  graph: TreeGraph,
  nodes: readonly PassiveNodeId[],
  blocked: ReadonlySet<string>,
): PassiveNodeId[] {
  const wanted = new Set<string>(nodes.map(String));
  const seen = new Set<string>([graph.start]);
  const order: PassiveNodeId[] = [];
  const queue = [graph.start];
  for (let i = 0; i < queue.length; i += 1) {
    for (const to of graph.neighbors(queue[i] as string)) {
      if (wanted.has(to) && !blocked.has(to) && !seen.has(to)) {
        seen.add(to);
        queue.push(to);
        order.push(to as PassiveNodeId);
      }
    }
  }
  // Breadth-first from the start, so every node comes after a node it hangs on.
  return order;
}

/** The passive nodes the S2 candidate names as its key entities (main tree or ascendancy). */
function candidatePassives(candidate: SkeletonRequest["candidate"]): PassiveNodeId[] {
  return candidate.keyEntities
    .filter((e) => e.kind === "passiveNode")
    .map((e) => e.id as PassiveNodeId);
}

/** Gem id to level for every gem of the state (for logs). */
function gemLevels(state: BuildState): Record<string, number> {
  return Object.fromEntries(
    state.skills.flatMap((s) => [s.gem, ...s.supports].map((g) => [g.gemId, g.level])),
  );
}

function sameGemLevels(a: BuildState, b: BuildState): boolean {
  const flat = (state: BuildState) =>
    state.skills.flatMap((s) => [s.gem, ...s.supports].map((g) => g.level));
  return JSON.stringify(flat(a)) === JSON.stringify(flat(b));
}

/**
 * Checks a stage with a declined respec against the contract's rules (`RespecDeclined` itself and
 * `checkRespecDeclined`: profiles, gain inputs, refunds, exclusions), so a contradiction fails this
 * job instead of the later plan step.
 */
function checkDeclinedRespec(tree: ProgressionStageTree): void {
  if (tree.respecDeclined === undefined) return;
  const parsed = RespecDeclined.safeParse(tree.respecDeclined);
  if (!parsed.success) {
    throw new Error(
      `The declined respec of stage ${tree.key} does not satisfy the contract: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }
  const issues = checkRespecDeclined(parsed.data, {
    calcs: tree.calcs,
    allocated: tree.state.tree.allocated.map((n) => n.nodeId),
    respecSkipped: tree.respecSkipped,
    respecs: tree.respecs,
  });
  if (issues.length > 0) {
    const detail = issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(
      `The declined respec of stage ${tree.key} does not satisfy the contract: ${detail}`,
      { cause: issues },
    );
  }
}
