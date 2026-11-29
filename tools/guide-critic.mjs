#!/usr/bin/env node
// Offline guide critic: the same review tasks the forge loop hands out in S10, for a stored guide,
// and the critic's eval set. No model is called here; a reviewer answers the task files.
//
//   node tools/guide-critic.mjs measure <guide>                 measured rubric rules (G7), JSON
//   node tools/guide-critic.mjs tasks <guide> --out <dir>       review tasks: critic.json, quality-<section>.json
//   node tools/guide-critic.mjs check <guide> <section> <verdict.json>   is a judge answer storable?
//   node tools/guide-critic.mjs eval-tasks --out <dir>          one task file per case of evals/critic/cases
//   node tools/guide-critic.mjs score <answers.json>            agreement of a reviewer with the eval set
//
// <guide> is a guide file ("Save as guide file"), a GuideView (evals/reference-builds/*.view.json)
// or a bare guide document. Needs `pnpm --filter @astrolabe/agents... build`. Docs: docs/guide-critic/README.md.
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const agents = await import(pathToFileURL(join(root, "packages/agents/dist/index.js")).href);
const { z } = createRequire(join(root, "packages/agents/package.json"))("zod");

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(`Cannot read ${path}`, { cause });
  }
};
const rubric = agents.QualityRubric.parse(readJson(join(root, "config/agents/guide-rubric.json")));
const promptVersion = readJson(join(root, "config/agents/stages.json")).promptVersion;
const schemaOf = (schema) => z.toJSONSchema(schema, { io: "input" });

function loadDraft(path) {
  const raw = readJson(path);
  const doc = typeof raw === "object" && raw !== null && "guide" in raw ? raw.guide : raw;
  const parsed = agents.GuideDraftSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(`${path} is not a guide: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Display names of entity ids, when the input is a GuideView; offline there is no catalog_get. */
function namesOf(path) {
  const raw = readJson(path);
  return typeof raw === "object" && raw !== null && "names" in raw
    ? { entityNames: raw.names }
    : {};
}

const KEYS = agents.DETAIL_KEYS;

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};
const out = flag("--out");
const [command, ...rest] = args;
const write = (dir, name, value) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
};
const usage = () => {
  console.error(
    readFileSync(new URL(import.meta.url), "utf8")
      .split("\n")
      .slice(1, 9)
      .join("\n"),
  );
  process.exit(2);
};

const casesDir = join(root, "evals/critic/cases");
const loadCases = () =>
  readdirSync(casesDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => agents.CriticEvalCase.parse(readJson(join(casesDir, f))));

/**
 * Neutral id of a case in the task files: case ids name the expected answer ("faq-bad"), so the
 * reviewer only ever sees this token; `score` maps it back.
 */
const tokenOf = (id) => `case-${createHash("sha256").update(id).digest("hex").slice(0, 10)}`;

const EXCERPT =
  "The context holds one excerpt of a guide, not the whole draft: report the issues of this excerpt only, as {issues: [{kind, message}]}, and an empty list when it has none.";

switch (command) {
  case "measure": {
    if (rest.length !== 1) usage();
    const draft = loadDraft(rest[0]);
    const findings = agents.measureRubric(draft, rubric, KEYS);
    console.log(JSON.stringify({ rubricVersion: rubric.version, findings }, null, 2));
    break;
  }
  case "tasks": {
    if (rest.length !== 1 || out === undefined) usage();
    const draft = loadDraft(rest[0]);
    write(out, "critic.json", {
      key: "S10.critic",
      instructions: agents.S10_CRITIC,
      promptVersion,
      context: {
        ...agents.criticContext(draft, agents.requestView(draft.request)),
        ...namesOf(rest[0]),
      },
      responseSchema: schemaOf(agents.CriticVerdict),
    });
    for (const section of agents.judgedSections(rubric)) {
      write(out, `quality-${section}.json`, {
        key: `S10.quality-${section}`,
        instructions: `${agents.S10_QUALITY} Section to judge: ${section}.`,
        promptVersion,
        context: {
          ...agents.qualityContext(rubric, section, draft, agents.requestView(draft.request)),
          ...namesOf(rest[0]),
        },
        responseSchema: schemaOf(agents.QualityVerdict),
      });
    }
    console.log(`Wrote review tasks for ${rest[0]} to ${out}.`);
    break;
  }
  case "check": {
    if (rest.length !== 3) usage();
    const draft = loadDraft(rest[0]);
    if (!agents.judgedSections(rubric).includes(rest[1])) {
      throw new Error(
        `Unknown section ${rest[1]}; one of ${agents.judgedSections(rubric).join(", ")}.`,
      );
    }
    const verdict = agents.QualityVerdict.parse(readJson(rest[2]));
    const problems = agents.verdictProblems(rubric, rest[1], draft, verdict);
    console.log(JSON.stringify(problems, null, 2));
    process.exit(problems.length === 0 ? 0 : 1);
    break;
  }
  case "eval-tasks": {
    if (rest.length !== 0 || out === undefined) usage();
    const cases = loadCases();
    const problems = agents.caseProblems(cases, rubric);
    if (problems.length > 0) throw new Error(problems.join("\n"));
    for (const c of cases) {
      const task =
        c.kind === "quality"
          ? {
              instructions: `${agents.S10_QUALITY} Section to judge: ${c.section}.`,
              context: {
                section: c.section,
                content: c.content,
                questions: agents
                  .judgeQuestions(rubric, c.section)
                  .filter((q) => q.id in c.expected),
              },
              responseSchema: schemaOf(agents.QualityVerdict),
            }
          : {
              instructions: `${agents.S10_CRITIC} ${EXCERPT}`,
              context: {
                ...(c.request === undefined ? {} : { request: c.request }),
                section: c.section,
                content: c.content,
              },
              responseSchema: schemaOf(agents.CriticAnswer),
            };
      write(out, `${tokenOf(c.id)}.json`, { caseId: tokenOf(c.id), promptVersion, ...task });
    }
    console.log(
      `Wrote ${String(cases.length)} eval tasks to ${out}. Answers file format: CriticEvalAnswers.`,
    );
    break;
  }
  case "score": {
    if (rest.length !== 1) usage();
    const answers = agents.CriticEvalAnswers.parse(readJson(rest[0]));
    const bars = agents.CriticEvalConfig.parse(
      readJson(join(root, "config/agents/critic-eval.json")),
    );
    const cases = loadCases();
    const byToken = new Map(cases.map((c) => [tokenOf(c.id), c.id]));
    const unknown = Object.keys(answers.answers).filter((k) => !byToken.has(k));
    if (unknown.length > 0) throw new Error(`Answers for unknown cases: ${unknown.join(", ")}`);
    const byId = {
      ...answers,
      answers: Object.fromEntries(
        Object.entries(answers.answers).map(([k, v]) => [byToken.get(k), v]),
      ),
    };
    const score = agents.scoreCritic(cases, byId, bars);
    console.log(
      JSON.stringify(
        { reviewer: answers.reviewer, rubricVersion: answers.rubricVersion, ...score },
        null,
        2,
      ),
    );
    process.exit(score.passed ? 0 : 1);
    break;
  }
  default:
    usage();
}
