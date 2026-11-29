import { z } from "zod";
import { GuideDraft, rubricChecks, type QualityRubric } from "@astrolabe/agents";
import { GateResult } from "@astrolabe/contracts/build";
import { runKey, type BenchmarkSuite } from "./suite.js";

/*
 * Metrics of one finished run of the app (projektplan: Gate-Bestehensquote, Vollständigkeit,
 * Laufzeit, Rücksprungrunden). Input is the run as the local server returns it
 * (GET /api/runs/:id). Nothing here is a game number: the metrics count gates, rubric checks,
 * returns and seconds. A run without a validation report is measured as such, never as passed.
 */

const StoredResult = z.object({
  type: z.string(),
  by: z.string(),
  value: z.unknown(),
  at: z.iso.datetime({ offset: true }),
});

/** The parts of a stored run the benchmark reads; other fields are ignored. */
export const RunExport = z.object({
  runId: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  phase: z.string().min(1),
  request: z.looseObject({
    dataReleaseId: z.string().min(1),
    mainSkillId: z.string().optional(),
    mode: z.object({ hardcore: z.boolean(), ssf: z.boolean() }),
    budget: z.object({ leveling: z.string(), endgame: z.string() }),
    preferences: z.looseObject({
      focus: z.string(),
      pace: z.string(),
      complexityTolerance: z.string(),
    }),
  }),
  results: z.record(z.string(), StoredResult),
  returns: z.record(z.string(), z.number().int().min(0)).default({}),
  taskCounter: z.number().int().min(0).optional(),
});
export type RunExport = z.infer<typeof RunExport>;

/** `S10.report` as the pipeline stores it: the gate results and the assembled draft. */
const Report = z.looseObject({
  passed: z.boolean(),
  gates: z.array(GateResult),
  draft: GuideDraft,
});

const Verdicts = z.looseObject({
  verdicts: z.array(z.looseObject({ id: z.string(), met: z.boolean() })),
});

const SkillChoice = z.looseObject({ mainSkillId: z.string() });

export interface GateMetric {
  readonly passed: boolean;
  readonly errors: number;
  readonly warnings: number;
}

export interface QualityMetric {
  /** Version of the rubric the share was measured with; shares of different versions do not compare. */
  readonly rubricVersion: string;
  /** Measured rules: places met and places checked. */
  readonly rulesMet: number;
  readonly rulesChecked: number;
  /** Judged questions of this rubric the run answered: met and answered. */
  readonly questionsMet: number;
  readonly questionsJudged: number;
  /** Met over checked of both together, 0 to 1; undefined when nothing was checked. */
  readonly share: number | undefined;
}

export interface RunMetrics {
  readonly runId: string;
  readonly createdAt: string;
  /** `<case>@<profile>` of the suite, or undefined for a run the suite does not list. */
  readonly key: string | undefined;
  readonly dataReleaseId: string;
  readonly phase: string;
  readonly mainSkillId: string | undefined;
  readonly classId: string | undefined;
  /** Whether the stored validation report passed; false without a report. */
  readonly passed: boolean;
  readonly reported: boolean;
  readonly gates: Readonly<Record<string, GateMetric>>;
  /** G1 findings `unknown_entity`: entities the release does not have, left in the guide. */
  readonly unknownEntities: number;
  readonly quality: QualityMetric | undefined;
  /** Stage returns of the run (sum over stages, as the engine counts them). */
  readonly returns: number;
  readonly tasks: number | undefined;
  readonly claudeAnswers: number;
  /** Seconds from creation to the last stored result. */
  readonly runtimeSeconds: number;
  /** Seconds per stage (S0 … S11): the time up to each result, given to the stage of that result. */
  readonly stageSeconds: Readonly<Record<string, number>>;
}

const stageOf = (key: string): string => key.split(".")[0] ?? key;
const seconds = (from: string, to: string): number =>
  Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);

function qualityOf(run: RunExport, draft: GuideDraft, rubric: QualityRubric): QualityMetric {
  const checks = rubricChecks(draft, rubric);
  const questionIds = new Set(rubric.questions.map((q) => q.id));
  const verdicts = Object.entries(run.results)
    .filter(([key]) => key.startsWith("S10.quality-"))
    .flatMap(([key, r]) => {
      const v = Verdicts.safeParse(r.value);
      if (!v.success)
        throw new Error(`run ${run.runId}: ${key} is not a quality verdict`, { cause: v.error });
      return v.data.verdicts.filter((x) => questionIds.has(x.id));
    });
  const met = checks.filter((c) => c.met).length + verdicts.filter((v) => v.met).length;
  const checked = checks.length + verdicts.length;
  return {
    rubricVersion: rubric.version,
    rulesMet: checks.filter((c) => c.met).length,
    rulesChecked: checks.length,
    questionsMet: verdicts.filter((v) => v.met).length,
    questionsJudged: verdicts.length,
    share: checked === 0 ? undefined : met / checked,
  };
}

/**
 * The suite key of a run: same main skill and class as a case, same mode, budget and preferences
 * as one of its profiles. A run that stopped before its report has no class yet; it still gets
 * its key when skill and profile name exactly one case, so a failed run is counted, not dropped.
 */
export function keyOf(
  suite: BenchmarkSuite,
  run: RunExport,
  mainSkillId: string | undefined,
  classId: string | undefined,
): string | undefined {
  const r = run.request;
  const keys: string[] = [];
  for (const c of suite.cases) {
    if (c.mainSkillId !== mainSkillId) continue;
    if (classId !== undefined && c.classId !== classId) continue;
    for (const profileId of c.profiles) {
      const p = suite.profiles[profileId];
      if (
        p !== undefined &&
        p.mode.hardcore === r.mode.hardcore &&
        p.mode.ssf === r.mode.ssf &&
        p.budget.leveling === r.budget.leveling &&
        p.budget.endgame === r.budget.endgame &&
        p.preferences.focus === r.preferences.focus &&
        p.preferences.pace === r.preferences.pace &&
        p.preferences.complexityTolerance === r.preferences.complexityTolerance
      ) {
        keys.push(runKey(c.id, profileId));
      }
    }
  }
  return keys.length === 1 ? keys[0] : undefined;
}

/** Metrics of one stored run; a report that does not match the contract is an error, not a pass. */
export function measureRun(
  input: unknown,
  suite: BenchmarkSuite,
  rubric: QualityRubric,
): RunMetrics {
  const parsedRun = RunExport.safeParse(input);
  if (!parsedRun.success) {
    throw new Error("not a stored run (GET /api/runs/:id)", { cause: parsedRun.error });
  }
  const run = parsedRun.data;
  const ordered = Object.entries(run.results).sort(
    ([, a], [, b]) => Date.parse(a.at) - Date.parse(b.at),
  );
  const stageSeconds: Record<string, number> = {};
  let before = run.createdAt;
  for (const [key, r] of ordered) {
    const stage = stageOf(key);
    stageSeconds[stage] = (stageSeconds[stage] ?? 0) + seconds(before, r.at);
    if (Date.parse(r.at) > Date.parse(before)) before = r.at;
  }
  const reportRaw = run.results["S10.report"]?.value;
  const report = reportRaw === undefined ? undefined : Report.safeParse(reportRaw);
  if (report !== undefined && !report.success) {
    throw new Error(`run ${run.runId}: S10.report is not a validation report`, {
      cause: report.error,
    });
  }
  const gates = Object.fromEntries(
    (report?.data.gates ?? []).map((g) => [
      g.gate,
      {
        passed: g.passed,
        errors: g.findings.filter((f) => f.severity === "error").length,
        warnings: g.findings.filter((f) => f.severity !== "error").length,
      },
    ]),
  );
  const skill = SkillChoice.safeParse(run.results["S0.skill"]?.value);
  const mainSkillId =
    run.request.mainSkillId ?? (skill.success ? skill.data.mainSkillId : undefined);
  const classId = report?.data.draft.summary.classId;
  const g1 = report?.data.gates.find((g) => g.gate === "G1");
  return {
    runId: run.runId,
    createdAt: run.createdAt,
    key: keyOf(suite, run, mainSkillId, classId),
    dataReleaseId: run.request.dataReleaseId,
    phase: run.phase,
    mainSkillId,
    classId,
    passed: report?.data.passed ?? false,
    reported: report !== undefined,
    gates,
    unknownEntities: g1?.findings.filter((f) => f.code === "unknown_entity").length ?? 0,
    quality: report === undefined ? undefined : qualityOf(run, report.data.draft, rubric),
    returns: Object.values(run.returns).reduce((a, b) => a + b, 0),
    tasks: run.taskCounter,
    claudeAnswers: ordered.filter(([, r]) => r.by === "claude").length,
    runtimeSeconds: seconds(run.createdAt, before),
    stageSeconds,
  };
}

const GateMetricSchema = z.object({
  passed: z.boolean(),
  errors: z.number().int().min(0),
  warnings: z.number().int().min(0),
});

/** A measured run as a stored report holds it; `compare` reads reports back through this (other fields are dropped). */
export const StoredRunMetrics = z.object({
  runId: z.string().min(1),
  createdAt: z.string().min(1),
  key: z.string().optional(),
  passed: z.boolean(),
  reported: z.boolean(),
  gates: z.record(z.string(), GateMetricSchema),
  unknownEntities: z.number().int().min(0),
  quality: z
    .object({
      rubricVersion: z.string().min(1),
      share: z.number().min(0).max(1).optional(),
    })
    .optional(),
  returns: z.number().int().min(0),
  runtimeSeconds: z.number().min(0),
});
