export { StageConfig } from "./config.js";
export { hostAllowed } from "./research-config.js";
export {
  isMinionSkill,
  minionMetricFloors,
  minionStatName,
  minionWeights,
  withMinionStats,
  type MinionStatsConfig,
} from "./minion-stats.js";
export {
  objectiveWithPriorities,
  priorityWeights,
  requestWeights,
  withPriorityWeights,
  type ObjectiveWeights,
} from "./priorities.js";
export { describeUnsupportedSources } from "./unsupported-sources.js";
export { gemLevelFits, highestUsableGemLevel, type AttributeTotals } from "./gem-levels.js";
export {
  defineTask,
  type AnyTaskSpec,
  type Pipeline,
  type PipelineContext,
  type PlanStep,
  type RunView,
  type TaskSpec,
} from "./pipeline.js";
export type {
  CalcEngineKind,
  CalcPort,
  CatalogEntry,
  CatalogPort,
  CatalogQuery,
  CraftSimPort,
  ItemPowerPort,
  ItemPowerRequest,
  ItemPowerScreen,
  ItemPowerScreenEntry,
  PricePort,
  SynergyPort,
  ProgressionPort,
  FinishableStage,
  ProgressionRequest,
  ProgressionStageTree,
  SkeletonPort,
  SkeletonRequest,
  TargetPort,
  TargetRequest,
  TargetTree,
} from "./ports.js";
export { evaluationsJob, failedCandidates, S3_KEY } from "./stages/s3-evaluate.js";
export { S4_KEY, selectionStep } from "./stages/s4-select.js";
export { createForgePipeline, FORGE_PIPELINE_ID } from "./pipeline-forge.js";
export {
  createRevisePipeline,
  REVISE_PIPELINE_ID,
  REVISE_ROUND_KEY,
  ReviseRound,
} from "./pipeline-revise.js";
export { revisableParts, revisablePart, type RevisablePart } from "./revise/parts.js";
export { skillTask, SkillChoice } from "./stages/s0-skill.js";
export { profileBase, profileTask, ProfileExtension } from "./stages/s1-profile.js";
export {
  candidateKey,
  candidatesOf,
  candidateTask,
  rejectedFindings,
  userEntities,
} from "./stages/s2-candidates.js";
export { requestContext, requestView } from "./stages/context.js";
export {
  GemSetupSubmission,
  gemLevelFindings,
  S5_GEMS_KEY,
  S5_STEER_KEY,
  S5_TARGET_KEY,
  S5_TREE_KEY,
  TreeSteer,
} from "./stages/s5-target.js";
export {
  ProgressionNotes,
  S6_NOTES_KEY,
  S6_PLAN_KEY,
  S6_STAGES_KEY,
} from "./stages/s6-progression.js";
export { GuideSpec, itemsFor, specRubricGaps, withGuideSpec } from "./guide-spec.js";
export {
  QualityRubric,
  RUBRIC_SECTIONS,
  rubricChecks,
  type RubricCheck,
  type RubricSection,
} from "./quality/rubric.js";
export { qualityKey, rubricFindings } from "./stages/s10-quality.js";
export { draftEntities, GuideDraft, runGates } from "./stages/s10-validate.js";
export { gearKey } from "./stages/s7-gear.js";
export { commentEffect, type CommentEffect } from "./section-dependents.js";
export {
  CUT_KEY_PREFIX,
  VOICE_KEY_PREFIX,
  cutKey,
  fingerprint,
  voiceKey,
  writtenResult,
  type ResultReader,
} from "./stages/s9-cut.js";
export { isGuideSectionKey } from "./stages/s9-guide.js";
export { craftDetailKey, slotDetailKey, stageDetailKey } from "./stages/s9-detail.js";
export { slotSlug } from "./stages/s8-craft.js";
export {
  DETAIL_KEYS,
  judgedSections,
  judgeQuestions,
  qualityContext,
  QualityVerdict,
  sectionView,
  verdictProblems,
} from "./stages/s10-quality.js";
export {
  CRITIC_ISSUE_KINDS,
  CRITIC_SECTIONS,
  criticContext,
  CriticVerdict,
  GuideDraft as GuideDraftSchema,
} from "./stages/s10-validate.js";
export { INDEPENDENT_REVIEW, S10_CRITIC, S10_QUALITY } from "./prompts.js";
export { measureRubric } from "./quality/rubric.js";
export { GuideStyle, plainText, styleFindings, withGuideStyle } from "./quality/style.js";
export {
  caseProblems,
  CriticAnswer,
  CriticEvalAnswers,
  CriticEvalCase,
  CriticEvalConfig,
  scoreCritic,
  type CriticEvalScore,
} from "./quality/critic-eval.js";
export {
  DiscoveryConfig,
  createMemberPlacer,
  discoverSynergies,
  verdictOf,
  type DiscoveryInput,
  type DiscoveryResult,
  type MemberPlacer,
  type Placed,
} from "./synergy-discovery.js";
export {
  MeasuredSynergy,
  S7_SYNERGY_KEY,
  SynergyScan,
  synergyContext,
  synergyJob,
  synergyStepOf,
} from "./stages/s7-synergy.js";
