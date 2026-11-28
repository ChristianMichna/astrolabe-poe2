#!/usr/bin/env node
/**
 * Guide benchmark on the command line (`node evals/guides/dist/cli.js …` or `pnpm --filter @astrolabe/evals-guides bench …`).
 *
 *   bench requests --suite <suite.json> --catalog <eval catalog.json> --stages <config/agents/stages.json> --out <dir>
 *       writes one BuildRequest per run of the suite (<case>@<profile>.json) to start in the app
 *   bench measure --suite <suite.json> --rubric <guide-rubric.json> --out <report.json> <run.json>...
 *       measures stored runs (GET /api/runs/:id of the local server) into a report
 *   bench compare --suite <suite.json> <baseline.json> <report.json>
 *       exit code 1 when the report is worse than the baseline beyond the suite's tolerances
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { QualityRubric } from "@astrolabe/agents";
import { loadEvalCatalog } from "./catalog.js";
import { measureRun } from "./metrics.js";
import { buildReport, compareReports, StoredReport } from "./report.js";
import { loadSuite, suiteProblems, suiteRuns } from "./suite.js";

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} cannot be read as JSON`, { cause: error });
  }
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined || value === "") throw new Error(`--${flag} is required`);
  return value;
}

const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function main(argv: readonly string[]): number {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      suite: { type: "string" },
      catalog: { type: "string" },
      rubric: { type: "string" },
      stages: { type: "string" },
      out: { type: "string" },
    },
  });
  const suite = loadSuite(required(values.suite, "suite"));
  switch (command) {
    case "requests": {
      const { catalog } = loadEvalCatalog(required(values.catalog, "catalog"));
      const dir = required(values.out, "out");
      // Budget tiers come from the app's stage config, so a profile cannot name one the app lacks.
      const stages = readJson(required(values.stages, "stages")) as {
        s7?: { tiers?: { id?: unknown }[] };
      };
      const tiers = (stages.s7?.tiers ?? []).flatMap((t) =>
        typeof t.id === "string" ? [t.id] : [],
      );
      if (tiers.length === 0) throw new Error("the stage config lists no budget tiers (s7.tiers)");
      const problems = suiteProblems(suite, catalog, tiers);
      if (problems.length > 0) throw new Error(`the suite is not sound:\n${problems.join("\n")}`);
      mkdirSync(dir, { recursive: true });
      const runs = suiteRuns(suite, catalog);
      for (const run of runs) {
        writeFileSync(join(dir, `${run.key}.json`), `${JSON.stringify(run.request, null, 2)}\n`);
      }
      out(`${String(runs.length)} requests written to ${dir}`);
      return 0;
    }
    case "measure": {
      const rubric = QualityRubric.parse(readJson(required(values.rubric, "rubric")));
      if (positionals.length === 0) throw new Error("name at least one stored run");
      const measured = positionals.map((path) => {
        try {
          return measureRun(readJson(path), suite, rubric);
        } catch (error) {
          throw new Error(`${path} cannot be measured`, { cause: error });
        }
      });
      const report = buildReport(suite, measured, new Date().toISOString());
      writeFileSync(required(values.out, "out"), `${JSON.stringify(report, null, 2)}\n`);
      const s = report.summary;
      out(
        `runs of the suite: ${String(s.runs)}, missing: ${String(report.missing.length)}, unlisted: ${String(report.unlisted.length)}`,
      );
      out(`gate pass rate: ${s.gatePassRate === undefined ? "none" : s.gatePassRate.toFixed(3)}`);
      out(
        `quality share (${s.rubricVersion ?? "mixed or none"}): ${s.meanQualityShare?.toFixed(3) ?? "none"}`,
      );
      out(
        `median runtime: ${s.medianRuntimeSeconds?.toFixed(0) ?? "none"} s, returns per run: ${s.meanReturns?.toFixed(2) ?? "none"}`,
      );
      return 0;
    }
    case "compare": {
      const [baselinePath, currentPath] = positionals;
      const baseline = StoredReport.parse(
        readJson(required(baselinePath, "baseline (1st argument)")),
      );
      const current = StoredReport.parse(readJson(required(currentPath, "report (2nd argument)")));
      const c = compareReports(baseline, current, suite.tolerances);
      out(`compared runs: ${String(c.common.length)}`);
      for (const line of c.improvements) out(`better: ${line}`);
      for (const line of c.notComparable) out(`not comparable: ${line}`);
      for (const line of c.regressions) out(`WORSE: ${line}`);
      return c.regressions.length > 0 ? 1 : 0;
    }
    default:
      throw new Error(`unknown command ${String(command)} (requests, measure, compare)`);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  let cause = error instanceof Error ? error.cause : undefined;
  while (cause !== undefined) {
    process.stderr.write(
      `  cause: ${cause instanceof Error ? cause.message : JSON.stringify(cause)}\n`,
    );
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  process.exitCode = 2;
}
