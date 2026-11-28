import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BuildRequest } from "@astrolabe/contracts/build";
import { GuideSpec, specRubricGaps } from "../src/guide-spec.js";
import { S10_CRITIC, S10_QUALITY, INDEPENDENT_REVIEW } from "../src/prompts.js";
import {
  caseProblems,
  CriticEvalAnswers,
  CriticEvalCase,
  CriticEvalConfig,
  scoreCritic,
  type CriticEvalCase as Case,
} from "../src/quality/critic-eval.js";
import { QualityRubric, RubricQuestion } from "../src/quality/rubric.js";
import { judgeQuestions } from "../src/stages/s10-quality.js";
import { CRITIC_ISSUE_KINDS, CriticVerdict } from "../src/stages/s10-validate.js";

const repo = new URL("../../../", import.meta.url);
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, repo), "utf8"));
const rubric = QualityRubric.parse(json("config/agents/guide-rubric.json"));
const spec = GuideSpec.parse(json("config/agents/guide-spec.json"));
const bars = CriticEvalConfig.parse(json("config/agents/critic-eval.json"));
const caseDir = new URL("evals/critic/cases/", repo);
const cases: Case[] = readdirSync(caseDir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => CriticEvalCase.parse(json(`evals/critic/cases/${f}`)));

describe("calibrated rubric", () => {
  it("gives every judged question a passage that meets it and one that does not", () => {
    for (const q of rubric.questions) {
      expect(q.examples, q.id).toBeDefined();
      expect(
        q.examples?.some((e) => e.met),
        q.id,
      ).toBe(true);
      expect(
        q.examples?.some((e) => !e.met),
        q.id,
      ).toBe(true);
    }
  });

  it("asks about generic text, endgame depth and the catalog", () => {
    const ids = rubric.questions.map((q) => q.id);
    for (const id of [
      "summary-specific",
      "mechanics-catalog",
      "stage-specific",
      "gear-upgrade-path",
      "gear-aspirational",
      "playstyle-specific",
      "atlas-build-specific",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("rejects examples with digits or with only one kind of verdict", () => {
    const base = { id: "x-y", section: "summary", question: "Q?", returnTo: "S9.summary" };
    const ok = { met: true, text: "Good <MainSkill> text.", why: "Specific." };
    const bad = { met: false, text: "Any build.", why: "Generic." };
    expect(RubricQuestion.safeParse({ ...base, examples: [ok, bad] }).success).toBe(true);
    expect(RubricQuestion.safeParse({ ...base, examples: [ok] }).success).toBe(false);
    expect(
      RubricQuestion.safeParse({ ...base, examples: [{ ...ok, text: "Deals 2x damage." }, bad] })
        .success,
    ).toBe(false);
  });

  it("is fully explained by the guide specification", () => {
    expect(specRubricGaps(spec, rubric)).toEqual({ unknown: [], unreferenced: [] });
  });

  it("hands the examples to the judge", () => {
    const qs = judgeQuestions(rubric, "summary") as { id: string; examples?: unknown[] }[];
    expect(qs.find((q) => q.id === "summary-specific")?.examples?.length).toBeGreaterThan(1);
  });
});

describe("independent review", () => {
  it("is asked for by both review prompts", () => {
    expect(S10_CRITIC).toContain(INDEPENDENT_REVIEW);
    expect(S10_QUALITY).toContain(INDEPENDENT_REVIEW);
  });

  it("names every issue kind in the critic prompt", () => {
    for (const kind of CRITIC_ISSUE_KINDS) expect(S10_CRITIC).toContain(`${kind}:`);
  });

  it("accepts an issue kind and rejects an unknown one", () => {
    const reviewed = [
      "summary",
      "mechanics",
      "progression",
      "gear",
      "crafting",
      "playstyle",
      "atlas",
      "variants",
      "faq",
    ];
    const issue = { section: "faq", message: "Contradicts the gear plan." };
    expect(
      CriticVerdict.safeParse({ reviewed, issues: [{ ...issue, kind: "contradiction" }] }).success,
    ).toBe(true);
    expect(
      CriticVerdict.safeParse({ reviewed, issues: [{ ...issue, kind: "style" }] }).success,
    ).toBe(false);
  });
});

describe("critic eval set", () => {
  it("fits the rubric", () => {
    expect(caseProblems(cases, rubric)).toEqual([]);
  });

  it("covers good and weak passages and clean and faulty critic cases", () => {
    const quality = cases.filter((c) => c.kind === "quality");
    const verdicts = quality.flatMap((c) => Object.values(c.expected));
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
    const critic = cases.filter((c) => c.kind === "critic");
    expect(critic.some((c) => c.expectedKinds.length === 0)).toBe(true);
    const kinds = new Set(critic.flatMap((c) => c.expectedKinds));
    for (const kind of CRITIC_ISSUE_KINDS.filter((k) => k !== "catalog-mismatch")) {
      expect(kinds).toContain(kind);
    }
  });

  it("states requests in the shape the critic sees in a run", () => {
    const shape = BuildRequest.pick({ mode: true, budget: true });
    for (const c of cases) {
      if (c.kind === "critic" && c.request !== undefined) {
        expect(shape.safeParse(c.request).success, c.id).toBe(true);
      }
    }
  });

  it("holds no digits in its passages", () => {
    for (const c of cases) {
      const texts = JSON.stringify(c.content).match(/"text":"[^"]*"/g) ?? [];
      for (const t of texts) expect(t, c.id).not.toMatch(/\d/);
    }
  });

  it("passes a reviewer that answers as expected", () => {
    const answers = CriticEvalAnswers.parse({
      reviewer: "expected answers",
      rubricVersion: rubric.version,
      promptVersion: "test",
      answers: Object.fromEntries(cases.map((c) => [c.id, perfect(c)])),
    });
    const score = scoreCritic(cases, answers, bars);
    expect(score.failures).toEqual([]);
    expect(score.agreement).toBe(1);
  });

  it("fails a reviewer that passes everything and counts missing answers as wrong", () => {
    const lenient = CriticEvalAnswers.parse({
      reviewer: "lenient",
      rubricVersion: rubric.version,
      promptVersion: "test",
      answers: Object.fromEntries(
        cases.slice(1).map((c) => [
          c.id,
          c.kind === "quality"
            ? {
                verdicts: Object.keys(c.expected).map((id) => ({
                  id,
                  met: true,
                  evidence: "ok",
                })),
              }
            : { issues: [] },
        ]),
      ),
    });
    const score = scoreCritic(cases, lenient, bars);
    expect(score.passed).toBe(false);
    expect(score.falsePass).toBeGreaterThan(bars.maxFalsePass);
    expect(score.unanswered).toEqual([cases[0]?.id]);
  });
});

function perfect(c: Case): unknown {
  if (c.kind === "quality") {
    return {
      verdicts: Object.entries(c.expected).map(([id, met]) => ({
        id,
        met,
        evidence: "as expected",
      })),
    };
  }
  return { issues: c.expectedKinds.map((kind) => ({ kind, message: "as expected" })) };
}
