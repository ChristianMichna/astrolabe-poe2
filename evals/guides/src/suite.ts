import { readFileSync } from "node:fs";
import { z } from "zod";
import type { CatalogPort } from "@astrolabe/agents";
import { BuildRequest, BudgetTierId } from "@astrolabe/contracts/build";
import { DataReleaseId } from "@astrolabe/contracts/common";

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const BenchmarkProfile = z.object({
  label: z.string().min(1),
  mode: BuildRequest.shape.mode,
  budget: z.object({ leveling: BudgetTierId, endgame: BudgetTierId }),
  preferences: BuildRequest.shape.preferences
    .pick({ focus: true, pace: true, complexityTolerance: true })
    .strict(),
});
export type BenchmarkProfile = z.infer<typeof BenchmarkProfile>;

export const BenchmarkCase = z.object({
  id: Id,
  mainSkillId: z.string().min(1),
  classId: z.string().min(1),
  profiles: z.array(Id).min(1),
});
export type BenchmarkCase = z.infer<typeof BenchmarkCase>;

export const Tolerances = z.object({
  /** Allowed drop of the share of runs that pass every gate (absolute). */
  gatePassRateDrop: z.number().min(0).max(1),
  /** Allowed drop of the mean quality share (absolute), compared per rubric version. */
  qualityShareDrop: z.number().min(0).max(1),
  /** Allowed factor on the median runtime. */
  runtimeFactor: z.number().min(1),
  /** Allowed rise of the mean number of stage returns per run. */
  returnsPerRunRise: z.number().min(0),
});
export type Tolerances = z.infer<typeof Tolerances>;

export const BenchmarkSuite = z.object({
  version: z.string().min(1),
  dataReleaseId: DataReleaseId,
  profiles: z.record(Id, BenchmarkProfile),
  coverage: z.object({
    everyClass: z.boolean(),
    families: z
      .array(
        z.object({
          id: Id,
          group: z.string().min(1),
          anyOfTags: z.array(z.string().min(1)).min(1),
        }),
      )
      .min(1),
    uncovered: z.array(z.object({ family: Id, reason: z.string().min(1) })),
  }),
  selection: z.record(z.string(), z.unknown()),
  tolerances: Tolerances,
  cases: z.array(BenchmarkCase).min(1),
});
export type BenchmarkSuite = z.infer<typeof BenchmarkSuite>;

export function loadSuite(path: string | URL): BenchmarkSuite {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`benchmark suite ${String(path)} cannot be read`, { cause: error });
  }
  const parsed = BenchmarkSuite.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`benchmark suite ${String(path)} does not match the format`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

/** Problems of a suite against its release and the configured budget tiers; empty when it is sound. */
export function suiteProblems(
  suite: BenchmarkSuite,
  catalog: CatalogPort,
  budgetTiers: readonly string[],
): string[] {
  const problems: string[] = [];
  if (catalog.dataReleaseId !== suite.dataReleaseId) {
    problems.push(`suite is for ${suite.dataReleaseId}, the catalog is ${catalog.dataReleaseId}`);
  }
  for (const [id, p] of Object.entries(suite.profiles)) {
    for (const tier of [p.budget.leveling, p.budget.endgame]) {
      if (!budgetTiers.includes(tier)) problems.push(`profile ${id}: unknown budget tier ${tier}`);
    }
  }
  const ids = new Set<string>();
  for (const c of suite.cases) {
    if (ids.has(c.id)) problems.push(`case ${c.id} is listed twice`);
    ids.add(c.id);
    const gem = catalog.get({ kind: "gem", id: c.mainSkillId });
    if (gem === undefined)
      problems.push(`case ${c.id}: gem ${c.mainSkillId} is not in the release`);
    if (catalog.get({ kind: "characterClass", id: c.classId }) === undefined) {
      problems.push(`case ${c.id}: class ${c.classId} is not in the release`);
    }
    for (const p of c.profiles) {
      if (suite.profiles[p] === undefined) problems.push(`case ${c.id}: unknown profile ${p}`);
    }
  }
  return problems;
}

export interface Coverage {
  /** Case ids per family id. */
  readonly families: Readonly<Record<string, readonly string[]>>;
  /** Case ids per class id of the release. */
  readonly classes: Readonly<Record<string, readonly string[]>>;
  /** Families without a case that are not declared uncovered, and classes without a case. */
  readonly gaps: readonly string[];
}

const tagsOf = (catalog: CatalogPort, gemId: string): readonly string[] => {
  const tags = (catalog.get({ kind: "gem", id: gemId })?.entity as { tags?: unknown } | undefined)
    ?.tags;
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
};

/** Which families and classes the cases cover, from the tags of their gems in the release. */
export function suiteCoverage(
  suite: BenchmarkSuite,
  catalog: CatalogPort,
  classIds: readonly string[],
): Coverage {
  const families = Object.fromEntries(
    suite.coverage.families.map((f) => [
      f.id,
      suite.cases
        .filter((c) => tagsOf(catalog, c.mainSkillId).some((t) => f.anyOfTags.includes(t)))
        .map((c) => c.id),
    ]),
  );
  const classes = Object.fromEntries(
    classIds.map((id) => [id, suite.cases.filter((c) => c.classId === id).map((c) => c.id)]),
  );
  const declared = new Set(suite.coverage.uncovered.map((u) => u.family));
  const gaps = [
    ...Object.entries(families)
      .filter(([id, cases]) => cases.length === 0 && !declared.has(id))
      .map(([id]) => `family ${id} has no case`),
    ...(suite.coverage.everyClass
      ? Object.entries(classes)
          .filter(([, cases]) => cases.length === 0)
          .map(([id]) => `class ${id} has no case`)
      : []),
  ];
  return { families, classes, gaps };
}

/** One run the suite asks for: a case under one profile, as the request the app is started with. */
export interface SuiteRun {
  readonly caseId: string;
  readonly profileId: string;
  /** Stable key of the run in reports: `<case>@<profile>`. */
  readonly key: string;
  readonly request: BuildRequest;
}

/**
 * The build requests of the suite. The skill idea is made of the catalog names of gem and class,
 * so the player's free text carries no words of ours; the main skill is set, S0 does not guess it.
 */
export function suiteRuns(suite: BenchmarkSuite, catalog: CatalogPort): SuiteRun[] {
  return suite.cases.flatMap((c) =>
    c.profiles.map((profileId) => {
      const profile = suite.profiles[profileId];
      const gem = catalog.get({ kind: "gem", id: c.mainSkillId });
      const cls = catalog.get({ kind: "characterClass", id: c.classId });
      if (profile === undefined || gem?.name === undefined || cls?.name === undefined) {
        throw new Error(`case ${c.id}@${profileId} does not resolve; run suiteProblems first`);
      }
      const request = BuildRequest.parse({
        dataReleaseId: suite.dataReleaseId,
        skillIdea: `${gem.name} ${cls.name}`,
        mainSkillId: c.mainSkillId,
        mode: profile.mode,
        budget: profile.budget,
        preferences: { ...profile.preferences, playstyleTags: [], defenceLayers: [] },
        calcOverrides: {},
        exclusions: [],
      });
      return { caseId: c.id, profileId, key: runKey(c.id, profileId), request };
    }),
  );
}

export const runKey = (caseId: string, profileId: string): string => `${caseId}@${profileId}`;

/** Every `<case>@<profile>` key the suite asks for, in suite order. */
export function suiteKeys(suite: BenchmarkSuite): string[] {
  return suite.cases.flatMap((c) => c.profiles.map((p) => runKey(c.id, p)));
}
