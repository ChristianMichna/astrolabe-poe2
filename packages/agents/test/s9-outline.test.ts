import { describe, expect, it } from "vitest";
import type { GearPlan, ProgressionPlan, RichText } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { StageConfig } from "../src/config.js";
import { GuideStyle, styleFindings } from "../src/quality/style.js";
import { commentEffect } from "../src/section-dependents.js";
import { slotDetailKey, stageDetailKey, tierDetailKey } from "../src/stages/s9-detail.js";
import { sectionKey } from "../src/stages/s9-guide.js";
import {
  outlineCheck,
  outlineContext,
  outlineElsewhere,
  outlineFindings,
  outlineKey,
  outlineTask,
  type OutlineHome,
} from "../src/stages/s9-outline.js";
import { contentPlanStep, outlineHomes } from "../src/stages/s9-outline-step.js";

// Invented placeholder statements and fixture plans: no game knowledge.
const text = (t: string): RichText => [{ type: "text", text: t }];
const gem = (id: string): RichText[number] => ({ type: "entity", ref: { kind: "gem", id } });
const fact = (id: string, home: string, claim: RichText) => ({ id, home, claim });

const plans = {
  progression: { stages: [{ key: "s-one", label: "One" }] } as unknown as ProgressionPlan,
  gear: {
    tiers: [{ budgetTier: "starter", slots: [{ slot: "Helmet" }], upgradeOrder: [], calcs: {} }],
  } as unknown as GearPlan,
  crafting: [{ key: "S8.craft-starter-helmet", slot: "Helmet" }] as never,
};

const style = GuideStyle.parse({
  version: "t",
  tasks: ["S9.*"],
  rules: [],
  redundancy: {
    appliesTo: ["S9.*"],
    stopWords: ["the", "a", "you", "to", "and", "is"],
    minWordLength: 3,
    duplicate: { description: "Once.", minContentWords: 4, minShared: 3, overlap: 0.6 },
    reasons: {
      description: "Fewer.",
      appliesTo: ["S9.*"],
      pattern: "because",
      maxShare: 0.25,
      minSentences: 4,
    },
    sameOpener: { description: "Vary.", words: 2 },
  },
});
const outline = {
  maxFacts: { section: 2, stage: 2, tier: 1, slot: 1 },
  minFactsPerSection: 1,
  maxClaimWords: 12,
};

const ctxWith = (results: Record<string, unknown>) =>
  ({
    run: { request: {}, interventions: [] },
    catalog: {},
    result: (k: string) => results[k],
  }) as never as PipelineContext;

describe("content plan homes", () => {
  it("gives gear the tiers and slots, progression the stages and the guide its sections", () => {
    expect(outlineHomes("gear", plans).map((h) => h.key)).toEqual([
      tierDetailKey("starter"),
      slotDetailKey("starter", "Helmet"),
    ]);
    expect(outlineHomes("progression", plans).map((h) => h.key)).toEqual([stageDetailKey("s-one")]);
    expect(outlineHomes("guide", plans).map((h) => h.key)).toContain(sectionKey("faq"));
  });
});

describe("content plan check", () => {
  const homes: OutlineHome[] = [
    { key: "S9.summary", kind: "section", label: "summary section" },
    { key: "S9.faq", kind: "section", label: "faq section" },
  ];
  const check = (facts: ReturnType<typeof fact>[], earlier: ReturnType<typeof fact>[] = []) =>
    outlineCheck(outline, homes, earlier, style)({ facts }).map((f) => f.code);

  it("accepts short, distinct statements in known homes", () => {
    expect(
      check([
        fact("a", "S9.summary", text("Socket the blue gem first.")),
        fact("b", "S9.faq", text("Swap boots once the trader restocks.")),
      ]),
    ).toEqual([]);
  });

  it("rejects unknown homes, reused ids, long or double statements and caps", () => {
    expect(check([fact("a", "S9.atlas", text("Socket the blue gem first."))])).toContain(
      "outline_home",
    );
    expect(
      check(
        [
          fact("a", "S9.summary", text("Socket the blue gem first.")),
          fact("b", "S9.faq", text("Swap boots.")),
        ],
        [fact("a", "S9.stage-x", text("Rest at the inn."))],
      ),
    ).toContain("outline_duplicate_id");
    expect(
      check([
        fact("a", "S9.summary", text("Socket the blue gem first. Then wait.")),
        fact("b", "S9.faq", text("Swap boots.")),
      ]),
    ).toContain("outline_claim_long");
    expect(
      check([
        fact(
          "a",
          "S9.summary",
          text("Socket the blue gem first and then wait by the old well for the trader."),
        ),
        fact("b", "S9.faq", text("Swap boots.")),
      ]),
    ).toEqual(["outline_claim_long"]);
    const many = ["a", "b", "c"].map((id) => fact(id, "S9.summary", text(`Do ${id} now.`)));
    expect(check([...many, fact("d", "S9.faq", text("Swap boots."))])).toContain(
      "outline_too_many",
    );
    expect(check([fact("a", "S9.summary", text("Socket the blue gem first."))])).toContain(
      "outline_too_few",
    );
  });

  it("rejects a statement made twice, within the area or against another area", () => {
    const lantern = "Keep the blue lantern lit during the night march.";
    expect(
      check([
        fact("a", "S9.summary", text(lantern)),
        fact("b", "S9.faq", text("During the night march keep the blue lantern lit.")),
      ]),
    ).toEqual(["style-duplicate"]);
    expect(
      check(
        [
          fact("a", "S9.summary", text("During the night march keep the blue lantern lit.")),
          fact("b", "S9.faq", text("Swap boots.")),
        ],
        [fact("z", "S9.stage-x", text(lantern))],
      ),
    ).toEqual(["style-duplicate"]);
  });
});

describe("writing against the content plan", () => {
  const results = {
    [outlineKey("gear")]: {
      facts: [
        fact("g1", "S9.tier-starter", text("Keep the blue lantern lit during the night march.")),
      ],
    },
    [outlineKey("guide")]: {
      facts: [
        fact("s1", "S9.summary", [
          { type: "text", text: "Socket " },
          gem("Blue"),
          { type: "text", text: " first." },
        ]),
      ],
    },
  };
  const ctx = ctxWith(results);

  it("shows a part its own statements and the ones others own", () => {
    expect(outlineContext(ctx, "S9.summary")).toEqual({
      yours: [[{ type: "text", text: "Socket " }, gem("Blue"), { type: "text", text: " first." }]],
      elsewhere: [
        {
          home: "S9.tier-starter",
          claim: text("Keep the blue lantern lit during the night march."),
        },
      ],
    });
    expect(outlineContext(ctxWith({}), "S9.summary")).toBeUndefined();
  });

  it("asks for every entity of the part's statements, in text or in structured fields", () => {
    // walkSection lists both: entity segments of the text and refs such as a stat priority's mod.
    const named = [{ ref: { kind: "gem" as const, id: "Blue" } }];
    expect(outlineFindings(ctx, "S9.summary", named)).toEqual([]);
    expect(outlineFindings(ctx, "S9.summary", []).map((f) => f.code)).toEqual([
      "outline_uncovered",
    ]);
    expect(outlineFindings(ctx, "S9.faq", [])).toEqual([]);
  });

  it("sends back a writing task that repeats a statement another part owns", () => {
    const repeat = [
      { path: "/a", text: text("During the long night march keep the blue lantern lit.") },
    ];
    const own = styleFindings(style, "S9.summary", repeat, outlineElsewhere(ctx, "S9.summary"));
    expect(own.map((f) => f.code)).toEqual(["style-duplicate"]);
    expect(own[0]?.message).toContain("another part of the guide owns");
    expect(
      styleFindings(style, "S9.tier-starter", repeat, outlineElsewhere(ctx, "S9.tier-starter")),
    ).toEqual([]);
  });

  it("lists the statements other parts own for the repeat check", () => {
    expect(outlineElsewhere(ctx, "S9.tier-starter").flatMap((e) => e.texts).length).toBe(1);
    expect(outlineElsewhere(ctxWith({}), "S9.summary")).toEqual([]);
  });

  it("builds an outline task that sees what earlier areas planned", () => {
    const config = { promptVersion: "t", s9: { style } } as unknown as StageConfig;
    const spec = outlineTask(ctx, config, outline, "progression", {
      chosen: {} as never,
      plans: {},
      homes: outlineHomes("progression", plans),
    }) as never as { key: string; context: { planned: unknown[]; homes: { key: string }[] } };
    expect(spec.key).toBe("S9.outline-progression");
    expect(spec.context.planned).toHaveLength(1);
    expect(spec.context.homes.map((h) => h.key)).toEqual([stageDetailKey("s-one")]);
  });
});

describe("content plan step", () => {
  const research = {
    enabled: true,
    sections: ["summary", "playstyle"],
    findings: { min: 0, max: 3 },
    hostAllowlist: ["example.org"],
  };
  const config = {
    promptVersion: "t",
    s9: { style, outline, research },
  } as unknown as StageConfig;
  const inputs = { chosen: {} as never, plans: {}, detailPlans: plans };
  const keyOf = (results: Record<string, unknown>, cfg = config) => {
    const step = contentPlanStep(ctxWith(results), cfg, inputs);
    return step?.kind === "task" ? step.spec.key : step?.kind;
  };
  const done = { webAccess: false, findings: [] };
  const planned = { facts: [fact("xx", "S9.summary", text("Socket the blue gem first."))] };

  it("researches every section first, then plans gear, progression and the sections", () => {
    expect(keyOf({})).toBe("S9.research-summary");
    expect(keyOf({ "S9.research-summary": done })).toBe("S9.research-playstyle");
    const researched = { "S9.research-summary": done, "S9.research-playstyle": done };
    expect(keyOf(researched)).toBe("S9.outline-gear");
    expect(keyOf({ ...researched, "S9.outline-gear": planned })).toBe("S9.outline-progression");
    expect(
      keyOf({ ...researched, "S9.outline-gear": planned, "S9.outline-progression": planned }),
    ).toBe("S9.outline-guide");
    expect(
      keyOf({
        ...researched,
        "S9.outline-gear": planned,
        "S9.outline-progression": planned,
        "S9.outline-guide": planned,
      }),
    ).toBeUndefined();
  });

  it("skips an area without parts", () => {
    const noStages = { ...plans, progression: { stages: [] } as unknown as ProgressionPlan };
    const researched = { "S9.research-summary": done, "S9.research-playstyle": done };
    const step = contentPlanStep(ctxWith({ ...researched, "S9.outline-gear": planned }), config, {
      ...inputs,
      detailPlans: noStages,
    });
    expect(step?.kind === "task" ? step.spec.key : undefined).toBe("S9.outline-guide");
  });

  it("leaves a run without a plan that wrote a part of the guide before the plan existed", () => {
    expect(keyOf({ "S9.summary": {} })).toBeUndefined();
    expect(keyOf({ [stageDetailKey("s-one")]: {} })).toBeUndefined();
    // Once a plan is under way it is finished, whatever was written since.
    expect(keyOf({ "S9.outline-gear": planned, "S9.summary": {} })).toBe("S9.research-summary");
  });

  it("does not take comments on the content plan", () => {
    expect(commentEffect("S9.outline-gear")).toBeUndefined();
    expect(commentEffect("S9.summary")).toEqual({
      effect: "rewrite",
      drop: ["S9.summary", "S9.cut-summary", "S9.voice-summary"],
    });
  });

  it("does nothing without the outline setting", () => {
    expect(
      keyOf({}, { promptVersion: "t", s9: { style } } as unknown as StageConfig),
    ).toBeUndefined();
  });
});
