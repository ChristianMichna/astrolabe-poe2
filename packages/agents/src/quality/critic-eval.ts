import { z } from "zod";
import { JsonValue } from "@astrolabe/contracts/common";
import { CRITIC_ISSUE_KINDS } from "../stages/s10-validate.js";
import { QualityVerdict } from "../stages/s10-quality.js";
import { RUBRIC_SECTIONS, type QualityRubric } from "./rubric.js";

/*
 * Eval set of the guide critic (evals/critic): invented section passages with the verdict a careful
 * reviewer gives. A reviewer (Claude, Gemini, any model) answers each case once, the answers are
 * stored as a file and scored here, so a change to the prompts or the rubric shows whether the
 * critic still tells good from bad. No model is called here or in tests.
 */

const caseId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/);

/** A judge case: one section passage and the expected answer to some of its questions. */
export const QualityCase = z.object({
  id: caseId,
  kind: z.literal("quality"),
  description: z.string().min(1).max(500),
  section: z.enum(RUBRIC_SECTIONS),
  /** The section in the shape the judge sees it (sectionView). */
  content: JsonValue,
  /** Question id → whether the passage meets it. */
  expected: z.record(z.string(), z.boolean()),
});
export type QualityCase = z.infer<typeof QualityCase>;

/** A critic case: one passage with the kinds of issue it holds (none for a clean passage). */
export const CriticCase = z.object({
  id: caseId,
  kind: z.literal("critic"),
  description: z.string().min(1).max(500),
  section: z.enum(RUBRIC_SECTIONS),
  /** What the request said (mode, budget), when the case depends on it. */
  request: JsonValue.optional(),
  content: JsonValue,
  expectedKinds: z.array(z.enum(CRITIC_ISSUE_KINDS)),
});
export type CriticCase = z.infer<typeof CriticCase>;

export const CriticEvalCase = z.discriminatedUnion("kind", [QualityCase, CriticCase]);
export type CriticEvalCase = z.infer<typeof CriticEvalCase>;

export const CriticAnswer = z.object({
  issues: z.array(z.object({ kind: z.enum(CRITIC_ISSUE_KINDS), message: z.string().min(1) })),
});

/** One reviewer's answers to the eval set. */
export const CriticEvalAnswers = z.object({
  /** Who answered (model or client), for comparing runs; free text. */
  reviewer: z.string().min(1).max(200),
  rubricVersion: z.string().min(1),
  promptVersion: z.string().min(1),
  answers: z.record(z.string(), z.union([QualityVerdict, CriticAnswer])),
});
export type CriticEvalAnswers = z.infer<typeof CriticEvalAnswers>;

/** Bars the critic must hold (config/agents/critic-eval.json). */
export const CriticEvalConfig = z.object({
  /** Share of question verdicts that agree with the expected answer. */
  minAgreement: z.number().min(0).max(1),
  /** Share of expected failures the judge passed: the worst mistake, a weak text let through. */
  maxFalsePass: z.number().min(0).max(1),
  /** Share of expected issue kinds the critic found. */
  minIssueRecall: z.number().min(0).max(1),
  /** Share of clean critic cases with any issue: a critic that cries wolf is not used. */
  maxFalseAlarm: z.number().min(0).max(1),
});
export type CriticEvalConfig = z.infer<typeof CriticEvalConfig>;

export interface CriticEvalMiss {
  caseId: string;
  what: string;
}

export interface CriticEvalScore {
  verdicts: number;
  agreement: number;
  falsePass: number;
  issueRecall: number;
  falseAlarm: number;
  /** Cases without an answer; they count as wrong, never as skipped. */
  unanswered: string[];
  misses: CriticEvalMiss[];
  passed: boolean;
  /** Which bars failed, in words. */
  failures: string[];
}

/** Problems of the case set against the rubric: unknown questions or questions of another section. */
export function caseProblems(cases: readonly CriticEvalCase[], rubric: QualityRubric): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) out.push(`Case ${c.id} exists twice.`);
    ids.add(c.id);
    if (c.kind !== "quality") continue;
    const keys = Object.keys(c.expected);
    if (keys.length === 0) out.push(`Case ${c.id} expects no answer.`);
    for (const q of keys) {
      const question = rubric.questions.find((x) => x.id === q);
      if (question === undefined) out.push(`Case ${c.id}: question ${q} is not in the rubric.`);
      else if (question.section !== c.section) {
        out.push(`Case ${c.id}: question ${q} belongs to ${question.section}, not ${c.section}.`);
      }
    }
  }
  return out;
}

const share = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);

/** Scores one reviewer's answers against the cases and the bars. */
export function scoreCritic(
  cases: readonly CriticEvalCase[],
  answers: CriticEvalAnswers,
  bars: CriticEvalConfig,
): CriticEvalScore {
  const misses: CriticEvalMiss[] = [];
  const unanswered: string[] = [];
  let verdicts = 0;
  let agree = 0;
  let expectedFail = 0;
  let falsePass = 0;
  let expectedKinds = 0;
  let foundKinds = 0;
  let cleanCases = 0;
  let alarms = 0;
  for (const c of cases) {
    const raw = answers.answers[c.id];
    if (c.kind === "quality") {
      const answer = raw === undefined ? undefined : QualityVerdict.safeParse(raw);
      if (answer === undefined || !answer.success) unanswered.push(c.id);
      for (const [q, want] of Object.entries(c.expected)) {
        verdicts += 1;
        if (!want) expectedFail += 1;
        const got =
          answer?.success === true ? answer.data.verdicts.find((v) => v.id === q)?.met : undefined;
        if (got === want) {
          agree += 1;
          continue;
        }
        if (!want && got === true) falsePass += 1;
        misses.push({
          caseId: c.id,
          what: `${q}: expected ${want ? "met" : "not met"}, judged ${got === undefined ? "nothing" : got ? "met" : "not met"}`,
        });
      }
    } else {
      const answer = raw === undefined ? undefined : CriticAnswer.safeParse(raw);
      if (answer === undefined || !answer.success) unanswered.push(c.id);
      const found = new Set(answer?.success === true ? answer.data.issues.map((i) => i.kind) : []);
      if (c.expectedKinds.length === 0) {
        cleanCases += 1;
        if (found.size > 0) {
          alarms += 1;
          misses.push({ caseId: c.id, what: `clean passage, reported ${[...found].join(", ")}` });
        }
      }
      for (const kind of c.expectedKinds) {
        expectedKinds += 1;
        if (found.has(kind)) foundKinds += 1;
        else misses.push({ caseId: c.id, what: `missed issue kind ${kind}` });
      }
    }
  }
  const score = {
    verdicts,
    agreement: share(agree, verdicts),
    falsePass: share(falsePass, expectedFail),
    issueRecall: expectedKinds === 0 ? 1 : share(foundKinds, expectedKinds),
    falseAlarm: share(alarms, cleanCases),
  };
  const failures = [
    ...(score.agreement < bars.minAgreement ? ["agreement below the bar"] : []),
    ...(score.falsePass > bars.maxFalsePass ? ["too many weak passages judged met"] : []),
    ...(score.issueRecall < bars.minIssueRecall ? ["too few issue kinds found"] : []),
    ...(score.falseAlarm > bars.maxFalseAlarm ? ["too many issues on clean passages"] : []),
    ...(unanswered.length > 0 ? ["cases without an answer"] : []),
  ];
  return { ...score, unanswered, misses, passed: failures.length === 0, failures };
}
