import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  calcsOf,
  measureRubric,
  matchPath,
  QualityRubric,
  rubricChecks,
  wordsOf,
} from "../src/quality/rubric.js";
import {
  DETAIL_KEYS,
  asOpenPoints,
  judgedFindings,
  judgedSections,
  qualityTask,
} from "../src/stages/s10-quality.js";
import type { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import type { GuideDraft } from "../src/stages/s10-validate.js";
import type { RubricSection } from "../src/quality/rubric.js";

const rubric = QualityRubric.parse(
  JSON.parse(
    readFileSync(new URL("../../../config/agents/guide-rubric.json", import.meta.url), "utf8"),
  ),
);
const text = (n: number) => [
  { type: "text", text: Array.from({ length: n }, () => "word").join(" ") },
];

describe("guide rubric file", () => {
  it("is valid and has a question for the sections that need a human-like judge", () => {
    expect(rubric.rules.length).toBeGreaterThan(20);
    expect(judgedSections(rubric)).toEqual([
      "summary",
      "mechanics",
      "progression",
      "gear",
      "crafting",
      "playstyle",
      "atlas",
      "variants",
      "faq",
    ]);
  });
});

describe("measured rules", () => {
  it("counts words of text segments and entries of lists at a pointer with wildcards", () => {
    expect(wordsOf([...text(3), { type: "entity", ref: { kind: "gem", id: "x" } }])).toBe(3);
    const draft = { a: [{ b: [1, 2] }, { b: [] }] };
    expect(
      matchPath(draft, "/a/*/b").map((m) => [m.pointer, (m.value as unknown[]).length]),
    ).toEqual([
      ["/a/0/b", 2],
      ["/a/1/b", 0],
    ]);
  });

  const guide = (words: number, hasGuide = true) =>
    ({
      progression: {
        stages: [
          {
            key: "act-1",
            levelRange: [1, 10],
            ...(hasGuide
              ? {
                  guide: {
                    intro: text(words),
                    treeNotes: [1, 2],
                    checklist: [1, 2],
                    gearNotes: [1],
                  },
                }
              : {}),
          },
        ],
      },
    }) as unknown as GuideDraft;
  const only = (r: { path: string }) => r.path.startsWith("/progression/stages/*/guide");

  it("accepts a stage with enough prose", () => {
    expect(measureRubric(guide(30), rubric, DETAIL_KEYS, only)).toEqual([]);
  });

  it("sends a stage intro that runs long back to the detail task, with the cap in its words", () => {
    const found = measureRubric(guide(60), rubric, DETAIL_KEYS, only);
    expect(found.map((f) => [f.code, f.returnTo])).toEqual([
      ["rubric-stage-intro-words-max", "S9.stage-act-1"],
    ]);
    expect(found[0]?.message).toContain("allows at most 40");
  });

  it("sends a thin stage text back to the detail task of that stage", () => {
    const found = measureRubric(guide(5), rubric, DETAIL_KEYS, only);
    expect(found.map((f) => [f.code, f.returnTo, f.path])).toEqual([
      ["rubric-stage-intro", "S9.stage-act-1", "/progression/stages/0/guide/intro"],
    ]);
  });

  it("treats a stage without any detail text as missing, not as fine", () => {
    const codes = measureRubric(guide(0, false), rubric, DETAIL_KEYS, only).map((f) => f.code);
    expect(codes).toContain("rubric-stage-intro");
    expect(codes).toContain("rubric-stage-checklist");
  });
  it("lists every place a rule applies to, met or not, and the findings are exactly the unmet ones", () => {
    const checks = rubricChecks(guide(5), rubric, only);
    expect(checks.length).toBeGreaterThan(1);
    const unmet = checks.filter((c) => !c.met).map((c) => [`rubric-${c.rule.id}`, c.pointer]);
    expect(unmet).toEqual(
      measureRubric(guide(5), rubric, DETAIL_KEYS, only).map((f) => [f.code, f.path]),
    );
    const intro = checks.find((c) => c.pointer === "/progression/stages/0/guide/intro");
    expect(intro).toMatchObject({ have: 5, met: false });
  });
});

describe("readability caps on quoted numbers", () => {
  const calc = (stat: string) => ({ type: "calc", ref: { calcId: "calc-a", stat } });
  const slotGuide = (calcs: number) =>
    ({
      gear: {
        tiers: [
          {
            budgetTier: "mid",
            slots: [
              {
                slot: "Helmet",
                acquisition: "trade",
                guide: {
                  why: [...text(30), ...Array.from({ length: calcs }, () => calc("CombinedDPS"))],
                },
              },
            ],
          },
        ],
      },
    }) as unknown as GuideDraft;
  const onlySlotNumbers = (r: { id: string }) => r.id === "slot-numbers";

  it("counts calc segments below a node and ignores text and entities", () => {
    expect(
      calcsOf([calc("A"), { type: "entity", ref: { kind: "gem", id: "x" } }, ...text(3)]),
    ).toBe(1);
    expect(calcsOf({ a: [calc("A"), { b: calc("B") }] })).toBe(2);
  });

  it("accepts a slot text without quoted numbers", () => {
    expect(measureRubric(slotGuide(0), rubric, DETAIL_KEYS, onlySlotNumbers)).toEqual([]);
  });

  it("sends a slot text that recites a measured result back to the slot task", () => {
    const found = measureRubric(slotGuide(3), rubric, DETAIL_KEYS, onlySlotNumbers);
    expect(found.map((f) => [f.code, f.returnTo])).toEqual([
      ["rubric-slot-numbers", "S9.slot-mid-helmet"],
    ]);
    expect(found[0]?.message).toContain("allows at most 2");
  });

  it("refuses a rule that requires calcs or per-entry words, or that has neither min nor max", () => {
    const base = {
      id: "x-rule",
      section: "gear",
      description: "d",
      path: "/gear",
      returnTo: "S9.summary",
    };
    expect(() =>
      QualityRubric.shape.rules.parse([{ ...base, measure: "calcs", min: 1 }]),
    ).toThrow();
    expect(() =>
      QualityRubric.shape.rules.parse([{ ...base, measure: "wordsPerEntry", min: 1 }]),
    ).toThrow();
    expect(() => QualityRubric.shape.rules.parse([{ ...base, measure: "words" }])).toThrow();
  });

  it("caps words, entries and the average words of an entry with max", () => {
    const base = {
      id: "x-rule",
      section: "gear",
      description: "d",
      path: "/notes",
      returnTo: "S9.summary",
    };
    const rubric = QualityRubric.parse({
      version: "t",
      questions: [],
      rules: [
        { ...base, id: "w", measure: "words", max: 6 },
        { ...base, id: "c", measure: "count", max: 2 },
        { ...base, id: "e", measure: "wordsPerEntry", max: 4 },
      ],
    });
    const notes = (...n: number[]) => ({
      notes: n.map((w) => [{ type: "text", text: Array.from({ length: w }, () => "w").join(" ") }]),
    });
    const keys = {
      stage: (k: string) => k,
      tier: (k: string) => k,
      slot: (t: string) => t,
      craft: (k: string) => k,
    };
    const ids = (d: unknown) => measureRubric(d, rubric, keys).map((f) => f.code);
    expect(ids(notes(3, 3))).toEqual([]);
    expect(ids(notes(4, 4))).toEqual(["rubric-w"]);
    expect(ids(notes(2, 2, 2))).toEqual(["rubric-c"]);
    expect(ids(notes(5, 5))).toEqual(["rubric-w", "rubric-e"]);
  });
});

describe("judged questions", () => {
  const progressionIds = rubric.questions
    .filter((q) => q.section === "progression")
    .map((q) => q.id);
  const verdictFor = (met: boolean, part?: string) => ({
    verdicts: rubric.questions
      .filter((q) => q.section === "progression")
      .map((q) => ({
        id: q.id,
        met,
        evidence: "words only",
        ...(part === undefined ? {} : { part }),
      })),
  });
  const run = (verdict: ReturnType<typeof verdictFor> | undefined, cause?: string) =>
    judgedFindings(
      { ...rubric, questions: rubric.questions.filter((q) => q.section === "progression") },
      () => verdict,
      () => cause,
      (s: RubricSection) => `S6-${s}`,
    );

  it("fails a section nobody judged yet", () => {
    expect(run(undefined).map((f) => f.code)).toEqual(["quality_not_judged"]);
  });
  it("passes met answers and returns an unmet one to the detail task of its part", () => {
    expect(run(verdictFor(true))).toEqual([]);
    const found = run(verdictFor(false, "act-1"), "S9.stage-act-1");
    expect(found.map((f) => [f.code, f.returnTo])).toEqual(
      progressionIds.map((id) => [`quality-${id}`, "S9.stage-act-1"]),
    );
  });

  it("keeps unmet answers as open points after the last critic round, but not a missing verdict", () => {
    const open = asOpenPoints(run(verdictFor(false, "act-1"), "S9.stage-act-1"));
    expect(open.length).toBe(progressionIds.length);
    expect(open.every((f) => f.severity === "warning" && f.returnTo === undefined)).toBe(true);
    expect(asOpenPoints(run(undefined)).map((f) => f.severity)).toEqual(["error"]);
    // When no judge is asked any more, the missing verdict is no error either.
    expect(asOpenPoints(run(undefined), true)).toEqual([]);
  });

  it("makes the judge name the part of a section made of parts, and every question once", async () => {
    const ctx = {
      run: { request: {}, interventions: [] },
      catalog: {},
      result: () => undefined,
    } as never as PipelineContext;
    const spec = qualityTask(ctx, { promptVersion: "t" } as StageConfig, rubric, "progression", {
      progression: { stages: [] },
    } as never as GuideDraft) as never as { check: (p: unknown) => Promise<{ code: string }[]> };
    expect((await spec.check(verdictFor(true))).map((f) => f.code)).toEqual([]);
    expect((await spec.check(verdictFor(false))).map((f) => f.code)).toEqual(
      progressionIds.map(() => "part_missing"),
    );
    expect((await spec.check({ verdicts: [] })).map((f) => f.code)).toEqual(
      progressionIds.map(() => "missing_answer"),
    );
    expect((await spec.check(verdictFor(false, "no-such-stage"))).map((f) => f.code)).toEqual(
      progressionIds.map(() => "part_unknown"),
    );
  });

  it("refuses a rule that sends a finding to a task that cannot fix it", () => {
    const rule = rubric.rules.find((r) => r.returnTo === "detail:stage");
    expect(rule).toBeDefined();
    const bad = { ...rubric, rules: [{ ...rule, path: "/progression/stages/*/tasks" }] };
    expect(QualityRubric.safeParse(bad).success).toBe(false);
    const typo = { ...rubric, rules: [{ ...rule, returnTo: "S9.sumary" }] };
    expect(QualityRubric.safeParse(typo).success).toBe(false);
  });

  it("fails loudly when a wildcard meets something that is not a list", () => {
    expect(() => matchPath({ a: { b: 1 } }, "/a/*/b")).toThrow(/not a list/);
    expect(matchPath({ a: [{ b: 1 }] }, "/a/*/b")).toHaveLength(1);
  });
});
