import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { QualityRubric } from "@astrolabe/agents";
import { loadEvalCatalog } from "../src/catalog.js";
import { measureRun } from "../src/metrics.js";
import { buildReport, compareReports, StoredReport, summarize } from "../src/report.js";
import { loadSuite, suiteCoverage, suiteKeys, suiteProblems, suiteRuns } from "../src/suite.js";

const suite = loadSuite(new URL("../suite.json", import.meta.url));
const { catalog } = loadEvalCatalog(new URL("../fixtures/catalog.json", import.meta.url));
const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
// The fixtures are the example guides shipped before rubric 6, so they are measured with the rules
// that bind shipped guides; rules marked `appliesToShipped: false` are for guides written from now on.
const fullRubric = QualityRubric.parse(readJson("../../../config/agents/guide-rubric.json"));
const rubric: QualityRubric = {
  ...fullRubric,
  rules: fullRubric.rules.filter((r) => r.appliesToShipped !== false),
};
const budgetTiers = (
  readJson("../../../config/agents/stages.json") as { s7: { tiers: { id: string }[] } }
).s7.tiers.map((t) => t.id);
const reference = (name: string): unknown =>
  (readJson(`../../reference-builds/${name}.view.json`) as { guide: unknown }).guide;
// The first, thin Skeletal Storm guide, kept as the low end of the quality share after the
// reference build was replaced by the detailed guide.
const thinReference = (): unknown =>
  (readJson("../fixtures/thin-guide.view.json") as { guide: unknown }).guide;

describe("benchmark suite", () => {
  it("names only ids of its release, known profiles and configured budget tiers", () => {
    expect(suiteProblems(suite, catalog, budgetTiers)).toEqual([]);
  });

  it("covers every class and every family, or says why a family has no case", () => {
    const classIds = catalog.list("characterClass").map((c) => c.id);
    expect(classIds.length).toBeGreaterThan(0);
    const coverage = suiteCoverage(suite, catalog, classIds);
    expect(coverage.gaps).toEqual([]);
  });

  it("asks for each case under each of its profiles, with the main skill set", () => {
    const runs = suiteRuns(suite, catalog);
    expect(runs.map((r) => r.key)).toEqual(suiteKeys(suite));
    expect(new Set(runs.map((r) => r.key)).size).toBe(runs.length);
    for (const run of runs) {
      expect(run.request.dataReleaseId).toBe(suite.dataReleaseId);
      expect(run.request.mainSkillId).toBe(
        suite.cases.find((c) => c.id === run.caseId)?.mainSkillId,
      );
      expect(run.request.skillIdea).not.toMatch(/\d/);
    }
  });

  it("reports a gem that is not in the release as a problem of the suite", () => {
    const broken = {
      ...suite,
      cases: [{ ...suite.cases[0], id: "x", mainSkillId: "astrolabe-eval-invented-gem" }],
    } as typeof suite;
    expect(suiteProblems(broken, catalog, budgetTiers)).toEqual([
      "case x: gem astrolabe-eval-invented-gem is not in the release",
    ]);
  });
});

// The first case of the suite and its reference guide: the boneshatter reference build is that
// case's skill and class (both read from the suite and the guide, not written here).
function firstCase(): { first: (typeof suite.cases)[number]; profile: string } {
  const first = suite.cases[0];
  const profile = first?.profiles[0];
  if (first === undefined || profile === undefined) throw new Error("the suite has no case");
  return { first, profile };
}
const { first: FIRST, profile: FIRST_PROFILE } = firstCase();
const FIRST_KEY = `${FIRST.id}@${FIRST_PROFILE}`;

/** A stored run in the shape of GET /api/runs/:id, made of a reference guide. */
function storedRun(over: {
  runId?: string;
  createdAt?: string;
  passed?: boolean;
  g1Errors?: number;
  returns?: Record<string, number>;
  minutes?: number;
  draft?: unknown;
  verdicts?: { id: string; met: boolean }[];
  profile?: string;
}) {
  const profile = suite.profiles[over.profile ?? FIRST_PROFILE];
  const createdAt = over.createdAt ?? "2026-11-28T10:00:00.000Z";
  const end = new Date(Date.parse(createdAt) + (over.minutes ?? 60) * 60_000).toISOString();
  const draft = over.draft ?? reference("boneshatter");
  const gates = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"].map((gate) => ({
    gate,
    passed: gate === "G1" ? (over.g1Errors ?? 0) === 0 : (over.passed ?? true),
    findings:
      gate === "G1"
        ? Array.from({ length: over.g1Errors ?? 0 }, () => ({
            gate: "G1",
            severity: "error",
            code: "unknown_entity",
            message: "x",
          }))
        : [],
  }));
  return {
    runId: over.runId ?? "run-1",
    createdAt,
    phase: "done",
    request: {
      dataReleaseId: suite.dataReleaseId,
      skillIdea: "idea",
      mode: profile?.mode,
      budget: profile?.budget,
      preferences: { ...profile?.preferences, playstyleTags: [], defenceLayers: [] },
    },
    results: {
      "S0.skill": {
        type: "S0.skill",
        by: "claude",
        value: { mainSkillId: FIRST.mainSkillId },
        at: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      },
      ...(over.verdicts === undefined
        ? {}
        : {
            "S10.quality-summary": {
              type: "S10.quality",
              by: "claude",
              value: { verdicts: over.verdicts.map((v) => ({ ...v, evidence: "e" })) },
              at: end,
            },
          }),
      "S10.report": {
        type: "S10",
        by: "server",
        value: {
          passed: (over.passed ?? true) && (over.g1Errors ?? 0) === 0,
          gates,
          draft,
        },
        at: end,
      },
    },
    returns: over.returns ?? {},
    taskCounter: 3,
  };
}

describe("metrics of a stored run", () => {
  it("uses the reference guide of the suite's first case", () => {
    const summary = (
      reference("boneshatter") as { summary: { mainSkillId: string; classId: string } }
    ).summary;
    expect([summary.mainSkillId, summary.classId]).toEqual([FIRST.mainSkillId, FIRST.classId]);
  });

  it("finds the case and profile, gates, quality share, runtime per stage and returns", () => {
    const m = measureRun(storedRun({ returns: { S6: 1, S7: 2 }, minutes: 90 }), suite, rubric);
    expect(m.key).toBe(FIRST_KEY);
    expect(m.classId).toBe(FIRST.classId);
    expect(m.passed).toBe(true);
    expect(m.gates["G1"]).toEqual({ passed: true, errors: 0, warnings: 0 });
    expect(m.returns).toBe(3);
    expect(m.runtimeSeconds).toBe(90 * 60);
    expect(m.stageSeconds).toEqual({ S0: 60, S10: 89 * 60 });
    expect(m.quality?.rubricVersion).toBe(rubric.version);
    expect(m.quality?.rulesChecked).toBeGreaterThan(50);
    expect(m.quality?.share).toBe(1);
  });

  it("counts judged questions of this rubric and leaves out ids it does not know", () => {
    const question = rubric.questions[0]?.id ?? "";
    const m = measureRun(
      storedRun({
        verdicts: [
          { id: question, met: false },
          { id: "not-in-this-rubric", met: true },
        ],
      }),
      suite,
      rubric,
    );
    expect(m.quality?.questionsJudged).toBe(1);
    expect(m.quality?.questionsMet).toBe(0);
    expect(m.quality?.share).toBeLessThan(1);
  });

  it("tells a thin guide from a detailed one", () => {
    const thin = measureRun(storedRun({ draft: thinReference() }), suite, rubric);
    expect(thin.quality?.share).toBeLessThan(0.5);
  });

  it("never counts a run without a validation report as passed", () => {
    const run = storedRun({});
    const rest = Object.fromEntries(
      Object.entries(run.results).filter(([key]) => key !== "S10.report"),
    );
    const m = measureRun({ ...run, phase: "S7", results: rest }, suite, rubric);
    expect(m).toMatchObject({ passed: false, reported: false, quality: undefined });
    // It still belongs to its case (skill and profile name exactly one), so it is counted.
    expect(m.key).toBe(FIRST_KEY);
  });

  it("refuses a report whose draft is not a guide draft, so quality cannot drop out silently", () => {
    const run = storedRun({ draft: { summary: {} } });
    expect(() => measureRun(run, suite, rubric)).toThrow(/not a validation report/);
  });

  it("refuses a report that does not match the contract instead of guessing", () => {
    const run = storedRun({});
    const broken = {
      ...run,
      results: { ...run.results, "S10.report": { ...run.results["S10.report"], value: { x: 1 } } },
    };
    expect(() => measureRun(broken, suite, rubric)).toThrow(/not a validation report/);
  });

  it("measures a run of another profile as unlisted", () => {
    const run = storedRun({});
    const other = { ...run, request: { ...run.request, mode: { hardcore: true, ssf: false } } };
    expect(measureRun(other, suite, rubric).key).toBeUndefined();
  });
});

describe("report and comparison", () => {
  const measure = (over: Parameters<typeof storedRun>[0]) =>
    measureRun(storedRun(over), suite, rubric);

  it("keeps the run created last per key and lists what the suite still misses", () => {
    const older = measure({ runId: "a", createdAt: "2026-11-28T10:00:00.000Z" });
    const newer = measure({ runId: "b", createdAt: "2026-11-28T12:00:00.000Z" });
    const report = buildReport(suite, [newer, older], "2026-11-28T13:00:00.000Z");
    expect(report.runs[FIRST_KEY]?.runId).toBe("b");
    expect(report.missing).toHaveLength(suiteKeys(suite).length - 1);
    expect(StoredReport.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
  });

  it("summarises gate pass rate, G1 hallucinations and quality per rubric version", () => {
    const s = summarize([measure({}), measure({ runId: "x", g1Errors: 2 })]);
    expect(s.gatePassRate).toBe(0.5);
    expect(s.perGate["G1"]).toBe(0.5);
    expect(s.unknownEntityRuns).toBe(1);
    expect(s.rubricVersion).toBe(rubric.version);
    const one = measure({});
    if (one.quality === undefined) throw new Error("fixture run has no quality");
    const mixed = summarize([one, { ...one, quality: { ...one.quality, rubricVersion: "other" } }]);
    expect(mixed.meanQualityShare).toBeUndefined();
  });

  const reportOf = (over: Parameters<typeof storedRun>[0]) =>
    buildReport(suite, [measure(over)], "2026-11-28T13:00:00.000Z");

  it("passes an unchanged report", () => {
    const c = compareReports(reportOf({}), reportOf({}), suite.tolerances);
    expect(c.regressions).toEqual([]);
    expect(c.common).toEqual([FIRST_KEY]);
  });

  it("fails on a lost gate pass, a hallucination, a slower run and more returns", () => {
    const c = compareReports(
      reportOf({}),
      reportOf({ g1Errors: 1, minutes: 200, returns: { S5: 2 } }),
      suite.tolerances,
    );
    expect(c.regressions.join("\n")).toMatch(/passed every gate before/);
    expect(c.regressions.join("\n")).toMatch(/gate pass rate/);
    expect(c.regressions.join("\n")).toMatch(/G1/);
    expect(c.regressions.join("\n")).toMatch(/median runtime/);
    expect(c.regressions.join("\n")).toMatch(/stage returns/);
  });

  it("fails on lower quality, and does not compare quality across rubric versions", () => {
    // The thin guide under the case of the detailed one, so both reports hold the same key.
    const thinGuide = thinReference() as { summary: Record<string, unknown> };
    const thin = reportOf({
      draft: { ...thinGuide, summary: { ...thinGuide.summary, classId: FIRST.classId } },
    });
    expect(compareReports(reportOf({}), thin, suite.tolerances).regressions.join("\n")).toMatch(
      /quality share/,
    );
    const base = reportOf({});
    const key = FIRST_KEY;
    const run = base.runs[key];
    if (run?.quality === undefined) throw new Error("fixture run has no quality");
    const otherRubric = {
      runs: { [key]: { ...run, quality: { ...run.quality, rubricVersion: "guide-rubric-x" } } },
    };
    const c = compareReports(otherRubric, thin, suite.tolerances);
    expect(c.notComparable.join("\n")).toMatch(/rubric/);
    expect(c.regressions.join("\n")).not.toMatch(/quality share/);
  });

  it("fails when nothing can be compared instead of passing silently", () => {
    const empty = buildReport(suite, [], "2026-11-28T13:00:00.000Z");
    expect(compareReports(reportOf({}), empty, suite.tolerances).regressions).toEqual([
      `${FIRST_KEY}: in the baseline, not measured now`,
      "no run key is in both reports",
    ]);
    expect(compareReports({ runs: {} }, reportOf({}), suite.tolerances).regressions).toEqual([
      "no run key is in both reports",
    ]);
  });

  it("fails when a run of the baseline is missing now, even if the rest is fine", () => {
    const other = suite.cases[1];
    if (other === undefined) throw new Error("the suite needs two cases");
    const both = buildReport(
      suite,
      [measure({}), { ...measure({ runId: "o" }), key: `${other.id}@${FIRST_PROFILE}` }],
      "2026-11-28T13:00:00.000Z",
    );
    const c = compareReports(both, reportOf({}), suite.tolerances);
    expect(c.regressions).toEqual([
      `${other.id}@${FIRST_PROFILE}: in the baseline, not measured now`,
    ]);
  });

  it("counts a run that broke off before its report as a lost pass", () => {
    const run = storedRun({ createdAt: "2026-11-28T14:00:00.000Z" });
    const broken = measureRun(
      {
        ...run,
        phase: "failed",
        results: Object.fromEntries(
          Object.entries(run.results).filter(([key]) => key !== "S10.report"),
        ),
      },
      suite,
      rubric,
    );
    const now = buildReport(suite, [broken], "2026-11-28T15:00:00.000Z");
    expect(now.unlisted).toEqual([]);
    expect(compareReports(reportOf({}), now, suite.tolerances).regressions.join("\n")).toMatch(
      /passed every gate before, fails now/,
    );
  });

  it("reads back only well-formed stored reports", () => {
    const report = JSON.parse(JSON.stringify(reportOf({}))) as { runs: Record<string, object> };
    expect(StoredReport.safeParse(report).success).toBe(true);
    const broken = { ...report, runs: { [FIRST_KEY]: { runId: "x" } } };
    expect(StoredReport.safeParse(broken).success).toBe(false);
  });
});
