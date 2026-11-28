import { z } from "zod";
import { StoredRunMetrics, type RunMetrics } from "./metrics.js";
import { suiteKeys, type BenchmarkSuite, type Tolerances } from "./suite.js";

export const REPORT_FORMAT = "astrolabe-bench-report";

const GATES = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"] as const;

export interface Summary {
  readonly runs: number;
  /** Runs whose report passed every gate, over all runs (a run without a report counts as failed). */
  readonly gatePassRate: number | undefined;
  /** Pass rate per gate over the runs with a report. */
  readonly perGate: Readonly<Record<string, number>>;
  /** Runs where G1 found an entity the release does not have (hallucination left in the guide). */
  readonly unknownEntityRuns: number;
  readonly rubricVersion: string | undefined;
  readonly meanQualityShare: number | undefined;
  readonly medianRuntimeSeconds: number | undefined;
  readonly meanReturns: number | undefined;
}

const mean = (xs: readonly number[]): number | undefined =>
  xs.length === 0 ? undefined : xs.reduce((a, b) => a + b, 0) / xs.length;

function median(xs: readonly number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** What summary and comparison read of a measured run (also from a stored report). */
export type ComparableRun = z.infer<typeof StoredRunMetrics>;

/** Summary over runs; quality is averaged only when every run was measured with the same rubric. */
export function summarize(runs: readonly ComparableRun[]): Summary {
  const reported = runs.filter((r) => r.reported);
  const versions = new Set(
    runs.flatMap((r) => (r.quality === undefined ? [] : [r.quality.rubricVersion])),
  );
  const shares = runs.flatMap((r) => (r.quality?.share === undefined ? [] : [r.quality.share]));
  return {
    runs: runs.length,
    gatePassRate: runs.length === 0 ? undefined : runs.filter((r) => r.passed).length / runs.length,
    perGate: Object.fromEntries(
      GATES.flatMap((g) => {
        const had = reported.filter((r) => r.gates[g] !== undefined);
        return had.length === 0
          ? []
          : [[g, had.filter((r) => r.gates[g]?.passed === true).length / had.length]];
      }),
    ),
    unknownEntityRuns: reported.filter((r) => r.unknownEntities > 0).length,
    rubricVersion: versions.size === 1 ? [...versions][0] : undefined,
    meanQualityShare: versions.size === 1 ? mean(shares) : undefined,
    medianRuntimeSeconds: median(runs.map((r) => r.runtimeSeconds)),
    meanReturns: mean(runs.map((r) => r.returns)),
  };
}

export interface BenchReport {
  readonly format: typeof REPORT_FORMAT;
  readonly version: 1;
  readonly suiteVersion: string;
  readonly measuredAt: string;
  /** Runs of the suite, keyed by `<case>@<profile>`; the run created last per key counts. */
  readonly runs: Readonly<Record<string, RunMetrics>>;
  /** Runs the suite does not list (other skills or profiles), measured but not summarised. */
  readonly unlisted: readonly RunMetrics[];
  /** Keys of the suite without a run. */
  readonly missing: readonly string[];
  readonly summary: Summary;
}

/** The report of measured runs against the suite. Several runs of one key: the one created last counts. */
export function buildReport(
  suite: BenchmarkSuite,
  measured: readonly RunMetrics[],
  measuredAt: string,
): BenchReport {
  const runs: Record<string, RunMetrics> = {};
  const unlisted: RunMetrics[] = [];
  for (const m of measured) {
    if (m.key === undefined) unlisted.push(m);
    else if (runs[m.key] === undefined || (runs[m.key]?.createdAt ?? "") < m.createdAt)
      runs[m.key] = m;
  }
  return {
    format: REPORT_FORMAT,
    version: 1,
    suiteVersion: suite.version,
    measuredAt,
    runs,
    unlisted,
    missing: suiteKeys(suite).filter((k) => runs[k] === undefined),
    summary: summarize(Object.values(runs)),
  };
}

/** A stored report, read back for `compare` (only what the comparison needs is checked). */
export const StoredReport = z.looseObject({
  format: z.literal(REPORT_FORMAT),
  version: z.literal(1),
  suiteVersion: z.string(),
  runs: z.record(z.string(), StoredRunMetrics),
});

export interface Comparison {
  /** Keys measured in both reports; the comparison only looks at these. */
  readonly common: readonly string[];
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
  /**
   * What could not be compared, printed with the result: only the quality share across rubric
   * versions. Missing runs and reports without common runs are regressions.
   */
  readonly notComparable: readonly string[];
}

const pct = (x: number): string => `${(x * 100).toFixed(1)} %`;

/** Current against baseline on the runs both have; worse beyond the suite's tolerances is a regression. */
export function compareReports(
  baseline: { readonly runs: Readonly<Record<string, ComparableRun>> },
  current: { readonly runs: Readonly<Record<string, ComparableRun>> },
  tolerances: Tolerances,
): Comparison {
  const common = Object.keys(current.runs)
    .filter((k) => baseline.runs[k] !== undefined)
    .sort();
  const regressions: string[] = [];
  const improvements: string[] = [];
  const notComparable: string[] = [];
  // A run the baseline has and the report lacks was not measured: never a silent pass.
  for (const k of Object.keys(baseline.runs).sort()) {
    if (current.runs[k] === undefined) regressions.push(`${k}: in the baseline, not measured now`);
  }
  if (common.length === 0) {
    regressions.push("no run key is in both reports");
    return { common, regressions, improvements, notComparable };
  }
  const pick = (r: { readonly runs: Readonly<Record<string, ComparableRun>> }): ComparableRun[] =>
    common.map((k) => r.runs[k]).filter((m): m is ComparableRun => m !== undefined);
  const before = summarize(pick(baseline));
  const after = summarize(pick(current));

  for (const k of common) {
    if (baseline.runs[k]?.passed === true && current.runs[k]?.passed !== true) {
      regressions.push(`${k}: passed every gate before, fails now`);
    }
    if (baseline.runs[k]?.passed !== true && current.runs[k]?.passed === true) {
      improvements.push(`${k}: passes every gate now`);
    }
  }
  if (before.gatePassRate !== undefined && after.gatePassRate !== undefined) {
    if (after.gatePassRate < before.gatePassRate - tolerances.gatePassRateDrop) {
      regressions.push(`gate pass rate ${pct(before.gatePassRate)} → ${pct(after.gatePassRate)}`);
    }
  }
  if (after.unknownEntityRuns > before.unknownEntityRuns) {
    regressions.push(
      `runs with entities unknown to the release (G1): ${String(before.unknownEntityRuns)} → ${String(after.unknownEntityRuns)}`,
    );
  }
  if (before.rubricVersion === undefined || before.rubricVersion !== after.rubricVersion) {
    notComparable.push(
      `quality share: rubric ${before.rubricVersion ?? "mixed or none"} before, ${after.rubricVersion ?? "mixed or none"} now`,
    );
  } else if (before.meanQualityShare !== undefined && after.meanQualityShare !== undefined) {
    if (after.meanQualityShare < before.meanQualityShare - tolerances.qualityShareDrop) {
      regressions.push(
        `quality share (${before.rubricVersion}) ${pct(before.meanQualityShare)} → ${pct(after.meanQualityShare)}`,
      );
    } else if (after.meanQualityShare > before.meanQualityShare) {
      improvements.push(
        `quality share (${before.rubricVersion}) ${pct(before.meanQualityShare)} → ${pct(after.meanQualityShare)}`,
      );
    }
  }
  if (before.medianRuntimeSeconds !== undefined && after.medianRuntimeSeconds !== undefined) {
    if (after.medianRuntimeSeconds > before.medianRuntimeSeconds * tolerances.runtimeFactor) {
      regressions.push(
        `median runtime ${before.medianRuntimeSeconds.toFixed(0)} s → ${after.medianRuntimeSeconds.toFixed(0)} s`,
      );
    } else if (after.medianRuntimeSeconds < before.medianRuntimeSeconds) {
      improvements.push(
        `median runtime ${before.medianRuntimeSeconds.toFixed(0)} s → ${after.medianRuntimeSeconds.toFixed(0)} s`,
      );
    }
  }
  if (before.meanReturns !== undefined && after.meanReturns !== undefined) {
    if (after.meanReturns > before.meanReturns + tolerances.returnsPerRunRise) {
      regressions.push(
        `stage returns per run ${before.meanReturns.toFixed(2)} → ${after.meanReturns.toFixed(2)}`,
      );
    }
  }
  return { common, regressions, improvements, notComparable };
}
