import type {
  ArchetypeCandidate,
  ArchetypeEvaluation,
  BuildRequest,
  SkillProfile,
  TargetBuild,
} from "@astrolabe/contracts/build";
import type { BaseItemId } from "@astrolabe/contracts/common";
import type {
  BuildState,
  CalcOutcome,
  ItemSpec,
  RespecDeclined,
  RespecSkipReason,
  SkillSetup,
} from "@astrolabe/contracts/build";
import type {
  CraftSimRequest,
  CraftSimResult,
  ItemPrice,
  PricedItemRef,
} from "@astrolabe/contracts";
import type { DataRelease } from "@astrolabe/contracts/catalog";
import type { CalcResult, ConfigOverrides } from "@astrolabe/contracts/calc";
import type { SynergyCandidate, SynergyMeasurement } from "@astrolabe/contracts/synergy";
import type { DiscoveryConfig } from "./synergy-discovery.js";
import type {
  CalcId,
  CalcProfileId,
  DataReleaseId,
  EntityKind,
  EntityRef,
} from "@astrolabe/contracts/common";

/**
 * Which engine answers: the PoB worker pool, calc-fake (fantasy values, tests and PoC only), or
 * none: catalog-only mode, where every calculation fails with an explanation (the data release has
 * no matching Path of Building yet).
 */
export type CalcEngineKind = "pob" | "fake" | "none";

/**
 * The pipeline's narrow view of the calc service. A failed calculation is a
 * `failed` outcome, never a zero or an empty result.
 */
export interface CalcPort {
  readonly engine: CalcEngineKind;
  calculate(input: {
    state: BuildState;
    profiles: readonly CalcProfileId[];
    /** The player's overrides of the calc profiles; they win over `state.config`. */
    overrides?: ConfigOverrides;
    /**
     * Key of the skill setup PoB measures as its main skill (`SkillSetup.key`, the socket group
     * label). Absent: the build's own main skill. Used to measure a secondary setup, e.g. the
     * damage of a boss skill, which the main skill's stats never show.
     */
    mainSkill?: string;
  }): Promise<Record<CalcProfileId, CalcOutcome>>;
  /** Result of an earlier calculation; undefined if the id is unknown. */
  getResult(calcId: CalcId): Promise<CalcResult | undefined>;
}

/** One catalog entry as the pipeline needs it: id, display name, full entity as data. */
export interface CatalogEntry {
  kind: EntityKind;
  id: string;
  name?: string;
  entity: unknown;
}

export interface CatalogQuery {
  kind?: EntityKind;
  /** Case-insensitive substring of name or id; empty matches everything. */
  text?: string;
  /** Entity must carry all of these tags (entities without tags never match). */
  tags?: readonly string[];
  limit: number;
}

/** Read access to the catalog of one data release (gate G1, catalog tools, deterministic steps). */
export interface CatalogPort {
  readonly dataReleaseId: DataReleaseId;
  /** The release record with its facts (max level, passive points); absent in fixtures without one. */
  readonly release?: DataRelease | undefined;
  get(ref: EntityRef): CatalogEntry | undefined;
  search(query: CatalogQuery): CatalogEntry[];
  /** All entries of a kind in catalog order. */
  list(kind: EntityKind): CatalogEntry[];
  /** Whether any mod, passive node or gem of the release uses this stat id. */
  hasStat(statId: string): boolean;
}

/** Input of one skeleton build (S3). */
export interface SkeletonRequest {
  request: BuildRequest;
  profile: SkillProfile;
  candidate: ArchetypeCandidate;
  /** Called while the search runs, so the run knows the job is alive (see `PipelineContext.progress`). */
  onProgress?: () => void;
}

/**
 * Builds and measures the skeleton build of one candidate: short tree
 * optimisation plus the main skill with supports, every number from PoB.
 * Only present when the real engine runs; calc-fake cannot provide it.
 */
export interface SkeletonPort {
  evaluate(input: SkeletonRequest): Promise<ArchetypeEvaluation>;
}

/** Input of the endgame target tree (S5): the chosen candidate with its final skill setup. */
export interface TargetRequest {
  request: BuildRequest;
  profile: SkillProfile;
  candidate: ArchetypeCandidate;
  /** The build to optimise: class, level and skills as chosen; tree empty. */
  state: BuildState;
  /** Points the main tree may use. */
  passivePoints: number;
  /** Points of the ascendancy; without them the target gets no ascendancy nodes. */
  ascendancyPoints?: number;
  /** The player's steering of the tree (a comment on it); the search keeps to it. */
  steer?: TreeSteerNodes;
  /** Called while the search runs, so the run knows the job is alive. */
  onProgress?: () => void;
}

/** Nodes the player's comment on the tree asks for, avoids or wants looked at first. */
export interface TreeSteerNodes {
  required: readonly string[];
  forbidden: readonly string[];
  priority: readonly string[];
}

/** Result of the target tree: the build with its tree and a measurement per calc profile. */
export interface TargetTree {
  state: BuildState;
  calcs: Record<CalcProfileId, CalcOutcome>;
}

/**
 * Optimises the endgame passive tree of the chosen build and measures it.
 * Present only with the real engine, like the skeleton port.
 */
export interface TargetPort {
  optimizeTree(input: TargetRequest): Promise<TargetTree>;
}

/** Input of the progression (S6): the validated target and the stages' point budgets. */
export interface ProgressionRequest {
  request: BuildRequest;
  profile: SkillProfile;
  candidate: ArchetypeCandidate;
  target: TargetBuild;
  /**
   * `level` is the stage's character level; each stage is measured at it. `ascendancyPoints` is
   * how many of the target's ascendancy nodes the character has by the end of the stage (the
   * stage's trial is done); absent: the stage carries the whole target ascendancy only at the
   * target level, none before.
   */
  stages: readonly {
    key: string;
    budget: number;
    level: number;
    respecMinGainRatio?: number;
    ascendancyPoints?: number;
    /**
     * The stage's own skill setups (S6.gems): a campaign stage plays other gems and fewer supports
     * than the target. Their levels are caps; the stage scales them to what its character level
     * allows. Absent: the target's setups.
     */
    skills?: readonly SkillSetup[];
  }[];
  /** Called while the search runs, so the run knows the job is alive. */
  onProgress?: () => void;
  /**
   * Finishes a measured stage before anything builds on it, e.g. the attribute choice (F-08).
   * When set, every implementation must call it once per stage, in stage order, and keep the
   * returned state and calcs. A declined re-pick is measured from the returned state (nodes it
   * shares with the stage keep their attribute choice), so the gain is derived from the
   * calculation the stage stores.
   */
  finishStage?: (measured: FinishableStage) => Promise<FinishableStage>;
}

/** A stage's state with its measurement per profile, as `finishStage` gets and returns it. */
export interface FinishableStage {
  state: BuildState;
  calcs: Record<CalcProfileId, CalcOutcome>;
}

/** One stage of the progression: nested tree, allocation order and a measurement per profile. */
export interface ProgressionStageTree {
  key: string;
  state: BuildState;
  allocationOrder: string[];
  respecs: string[];
  /** Points the stage could not spend because the target tree ran out. */
  unspent: number;
  /** Set when the stage may respec but its respec check could not be calculated. */
  respecSkipped?: RespecSkipReason;
  /** Set when the stage measured a respec and the rule turned it down (contracts 0.40.0). */
  respecDeclined?: RespecDeclined;
  calcs: Record<CalcProfileId, CalcOutcome>;
}

/**
 * Orders the target tree into nested stages and measures each one.
 * Present only with the real engine, like the skeleton port.
 */
export interface ProgressionPort {
  optimizeProgression(input: ProgressionRequest): Promise<ProgressionStageTree[]>;
}

/** Market prices for S7: a thin view of `economy.price`; absent without an economy service. */
export interface PricePort {
  price(input: { league?: string; items: PricedItemRef[] }): Promise<{
    league: string;
    /** Currency item the prices are given in. */
    inCurrencyItemId: BaseItemId;
    /** "stale": the refresh failed and an older price book was used. */
    freshness: "fresh" | "stale";
    prices: ItemPrice[];
  }>;
}

/** Input of an item-power screen: whole items for one slot of one build. */
export interface ItemPowerRequest {
  state: BuildState;
  profile: CalcProfileId;
  /** The player's overrides of the calc profile; they win over `state.config`. */
  overrides?: ConfigOverrides;
  /** PoB output names the deltas are measured for. */
  metrics: readonly string[];
  /** PoB slot name. */
  slot: string;
  /** Items to put into the slot one by one; keys are unique. */
  candidates: readonly { key: string; item: ItemSpec }[];
}

/** One candidate's screen: deltas against the build, or why PoB could not value it. */
export type ItemPowerScreenEntry =
  | { key: string; ok: true; deltas: Record<string, number>; unsupportedLines: readonly string[] }
  | { key: string; ok: false; error: { kind: string; detail?: string } };

export interface ItemPowerScreen {
  /** PoB outputs of the build itself (the deltas are measured against it). */
  baseStats: Record<string, number>;
  /** One entry per candidate, in request order. */
  entries: readonly ItemPowerScreenEntry[];
}

/**
 * `calc.itemPower` for S7 (F-04): what a whole item is worth in one slot, one cheap batch per slot.
 * It only screens: its candidate calcIds have no stored result, so a number that reaches the
 * guide comes from a full calculation (`CalcPort.calculate`). Present with PoB and calc-fake.
 */
export interface ItemPowerPort {
  screen(input: ItemPowerRequest): Promise<ItemPowerScreen>;
}

/** Crafting simulation for S8; absent without a loaded catalog with crafting rules. */
export interface CraftSimPort {
  simulate(request: CraftSimRequest): Promise<CraftSimResult>;
}

/**
 * The synergy library of the loaded release (ADR-0008, F-26) as S7 uses it: candidates for the
 * run's build and where the measurements of a run are kept. Absent without a candidate source.
 */
export interface SynergyPort {
  /** Discovery thresholds and the path of their file, named in every verdict (`decidedBy`). */
  readonly discovery: { config: DiscoveryConfig; configPath: string };
  /**
   * Candidates for the build that PoB calculates at least partly, best first; `unavailable` with
   * the reason when the library cannot give any (no usable mechanics index).
   */
  candidates(
    build: BuildState,
  ): Promise<
    | { status: "ok"; candidates: readonly SynergyCandidate[] }
    | { status: "unavailable"; reason: string }
  >;
  /**
   * Replaces every stored measurement of the run with these (a redone S7 measures anew). After a
   * redo of an earlier stage the old measurements stay until S7 scans the new build.
   */
  record(runId: string, measurements: readonly SynergyMeasurement[]): Promise<void>;
}
