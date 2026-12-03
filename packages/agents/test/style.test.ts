import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RichText } from "@astrolabe/contracts/build";
import { GuideStyle, plainText, styleFindings, withGuideStyle } from "../src/quality/style.js";
import { withGuideRules } from "../src/pipeline-forge.js";
import type { StageConfig } from "../src/config.js";

// Invented placeholder prose only: no game entities, no game knowledge.
const text = (t: string): RichText => [{ type: "text", text: t }];
const at = (path: string, t: string) => ({ path, text: text(t) });

const style = GuideStyle.parse({
  version: "test-style",
  tasks: ["S9.playstyle", "S9.faq", "S9.slot-*", "S9.stage-*"],
  rules: [
    {
      id: "not-x",
      description: "Say what to do, without the 'not X' half.",
      appliesTo: ["S9.*"],
      pattern: ", not (?:the |a )?\\w+",
      allowPerWords: 400,
    },
    {
      id: "question",
      description: "No questions in guide text.",
      appliesTo: ["S9.*"],
      pattern: "\\?$",
      exceptPath: "/question$",
    },
    {
      id: "ai-words",
      description: "Remove the AI-typical word.",
      appliesTo: ["S9.*"],
      words: ["delve", "it is worth noting"],
    },
    {
      id: "only-slots",
      description: "Slot rule.",
      appliesTo: ["S9.slot-*"],
      pattern: "frobnicate",
    },
  ],
  redundancy: {
    appliesTo: ["S9.*"],
    exceptPath: "/question$",
    stopWords: [
      "the",
      "a",
      "you",
      "your",
      "to",
      "and",
      "it",
      "on",
      "for",
      "with",
      "is",
      "of",
      "in",
    ],
    minWordLength: 3,
    duplicate: {
      description: "Say each fact once.",
      minContentWords: 4,
      minShared: 3,
      overlap: 0.6,
    },
    reasons: {
      description: "Drop the reason where a veteran sees it.",
      appliesTo: ["S9.*"],
      pattern: "\\b(because|since|so that)\\b",
      exceptPath: "/reason$",
      maxShare: 0.25,
      minSentences: 4,
    },
    sameOpener: { description: "Vary the openings.", words: 2 },
  },
});

const codes = (fs: { code: string }[]) => fs.map((f) => f.code);

describe("guide style check", () => {
  it("passes plain, varied prose", () => {
    const texts = [
      at("/notes/0", "Socket the blue gem first."),
      at("/notes/1", "Keep the red orb until the second boss falls."),
      at("/notes/2", "Swap boots once the trader restocks."),
    ];
    expect(styleFindings(style, "S9.playstyle", texts)).toEqual([]);
  });

  it("names the sentence that matches a forbidden pattern", () => {
    const texts = [at("/notes/0", "Use the blue gem, not the red one. Keep moving.")];
    const out = styleFindings(style, "S9.playstyle", texts);
    expect(codes(out)).toEqual(["style-not-x"]);
    expect(out[0]?.gate).toBe("G7");
    expect(out[0]?.severity).toBe("error");
    expect(out[0]?.path).toBe("/notes/0");
    expect(out[0]?.message).toContain("Use the blue gem, not the red one.");
  });

  it("allows a pattern once per so many words when the rule says so", () => {
    const filler = "Walk on through the quiet valley and wait there. ".repeat(45);
    const texts = [at("/a", `${filler}Use the blue gem, not the red one.`)];
    expect(codes(styleFindings(style, "S9.playstyle", texts))).not.toContain("style-not-x");
  });

  it("matches listed words as whole words, case-insensitively", () => {
    expect(
      codes(styleFindings(style, "S9.faq", [at("/a", "Delve into the cave at dusk.")])),
    ).toEqual(["style-ai-words"]);
    expect(codes(styleFindings(style, "S9.faq", [at("/a", "The delver waits at dusk.")]))).toEqual(
      [],
    );
  });

  it("applies a rule only to the tasks it names and skips excepted paths", () => {
    const t = [at("/a", "Frobnicate the lever twice.")];
    expect(codes(styleFindings(style, "S9.slot-high-helmet", t))).toEqual(["style-only-slots"]);
    expect(codes(styleFindings(style, "S9.stage-act-one", t))).toEqual([]);
    expect(codes(styleFindings(style, "S9.faq", [at("/faq/0/question", "Why so slow?")]))).toEqual(
      [],
    );
    expect(codes(styleFindings(style, "S9.faq", [at("/faq/0/answer", "Why so slow?")]))).toEqual([
      "style-question",
    ]);
  });

  it("finds a statement made twice in one answer", () => {
    const texts = [
      at("/a/0", "Keep the blue lantern lit during the long night march."),
      at("/a/1", "Swap boots once the trader restocks."),
      at("/a/2", "During the night march the blue lantern must stay lit."),
    ];
    const out = styleFindings(style, "S9.playstyle", texts);
    expect(codes(out)).toEqual(["style-duplicate"]);
    expect(out[0]?.path).toBe("/a/2");
  });

  it("finds a statement an earlier section already made", () => {
    const earlier = [
      { label: "summary", texts: [at("/x", "Keep the blue lantern lit during the night march.")] },
    ];
    const texts = [at("/a", "During the night march keep the blue lantern lit.")];
    const out = styleFindings(style, "S9.playstyle", texts, earlier);
    expect(codes(out)).toEqual(["style-duplicate"]);
    expect(out[0]?.message).toContain("summary");
  });

  it("needs more shared words against another part than within one answer", () => {
    const strict = GuideStyle.parse({
      ...style,
      redundancy: {
        ...style.redundancy,
        duplicate: { ...style.redundancy.duplicate, minSharedAcrossParts: 4 },
      },
    });
    // Three shared content words: lantern, night, march.
    const a = "Carry the lantern during the night march.";
    const b = "The night march needs one lantern.";
    expect(codes(styleFindings(strict, "S9.playstyle", [at("/a", a), at("/b", b)]))).toEqual([
      "style-duplicate",
    ]);
    const earlier = [{ label: "the summary section", texts: [at("/x", a)] }];
    expect(styleFindings(strict, "S9.playstyle", [at("/b", b)], earlier)).toEqual([]);
    const four = "During the night march carry one lantern.";
    expect(codes(styleFindings(strict, "S9.playstyle", [at("/b", four)], earlier))).toEqual([
      "style-duplicate",
    ]);
  });

  it("treats entity mentions as words, so two sentences about different entities differ", () => {
    const e = (id: string): RichText => [
      { type: "text", text: "Keep " },
      { type: "entity", ref: { kind: "gem", id } },
      { type: "text", text: " socketed through the long night march." },
    ];
    expect(plainText(e("A"))).toBe("Keep {gem:A} socketed through the long night march.");
    const out = styleFindings(style, "S9.playstyle", [
      { path: "/a", text: e("A") },
      { path: "/b", text: e("B") },
    ]);
    expect(codes(out)).not.toContain("style-duplicate");
  });

  it("caps the share of sentences that carry a reason", () => {
    const texts = [
      at("/a/0", "Take the left road because the bridge is out."),
      at("/a/1", "Buy rope at the market since the cliffs are steep."),
      at("/a/2", "Rest at the inn so that the lamp oil refills."),
      at("/a/3", "Swap boots once the trader restocks."),
    ];
    const out = styleFindings(style, "S9.playstyle", texts);
    expect(codes(out)).toEqual(["style-reasons"]);
    expect(out[0]?.message).toContain("3 of 4");
    // Short answers are not measured.
    expect(codes(styleFindings(style, "S9.playstyle", texts.slice(0, 3)))).toEqual([]);
  });

  it("finds two sentences in a row with the same opening within one text", () => {
    const one = [at("/a/0", "You need the blue gem first. You need a lantern after dusk.")];
    expect(codes(styleFindings(style, "S9.playstyle", one))).toEqual(["style-same-opener"]);
    // Parallel openings of list entries are normal in a list.
    const list = [
      at("/a/0", "You need the blue gem first."),
      at("/a/1", "You need a lantern after dusk."),
    ];
    expect(codes(styleFindings(style, "S9.playstyle", list))).toEqual([]);
  });

  it("never applies phrasing rules to entity ids", () => {
    const t: RichText = [
      { type: "text", text: "Socket " },
      { type: "entity", ref: { kind: "gem", id: "Delve - Deep; Dark!" } },
      { type: "text", text: " first." },
    ];
    expect(plainText(t, true)).toBe("Socket {entity} first.");
    expect(styleFindings(style, "S9.playstyle", [{ path: "/a", text: t }])).toEqual([]);
  });

  it("leaves excepted texts out of the comparison and reason fields out of the share", () => {
    const repeated = "Keep the blue lantern lit during the long night march.";
    expect(
      codes(
        styleFindings(style, "S9.faq", [
          at("/faq/0/question", repeated),
          at("/faq/0/answer", repeated),
        ]),
      ),
    ).toEqual([]);
    const reasons = [
      at("/notes/0/reason", "Take the left road because the bridge is out."),
      at("/notes/1/reason", "Buy rope at the market since the cliffs are steep."),
      at("/notes/2/reason", "Rest at the inn so that the lamp oil refills."),
      at("/notes/3", "Swap boots once the trader restocks."),
    ];
    expect(codes(styleFindings(style, "S9.playstyle", reasons))).toEqual([]);
  });

  it("allows at least one reason however short the answer", () => {
    const texts = [
      at("/a/0", "Take the left road because the bridge is out."),
      at("/a/1", "Swap boots once the trader restocks."),
      at("/a/2", "Socket the blue gem first."),
      at("/a/3", "Keep the red orb until the second boss falls."),
    ];
    expect(codes(styleFindings(style, "S9.playstyle", texts))).toEqual([]);
  });

  it("checks only the writing tasks the style names", () => {
    const t = [at("/a", "Delve into the cave at dusk.")];
    expect(styleFindings(style, "S9.research-summary", t)).toEqual([]);
    expect(withGuideStyle("Write it.", "S9.research-summary", style)).toBe("Write it.");
  });

  it("returns nothing without a style", () => {
    expect(styleFindings(undefined, "S9.faq", [at("/a", "Delve, not dig?")])).toEqual([]);
  });

  it("lists the rules of a task in its instructions", () => {
    const out = withGuideStyle("Write it.", "S9.slot-high-helmet", style);
    expect(out).toContain("Slot rule.");
    expect(out).toContain("Say each fact once.");
    expect(withGuideStyle("Write it.", "S9.faq", style)).not.toContain("Slot rule.");
    expect(withGuideStyle("Write it.", "S2.candidates", style)).toBe("Write it.");
    expect(withGuideStyle("Write it.", "S9.stage-act-one", style)).not.toContain("Slot rule.");
  });

  it("gives a writing task the style rules and the style version in its prompt version", () => {
    const s9 = { style } as unknown as StageConfig["s9"];
    const task = { key: "S9.slot-high-helmet", instructions: "Write it.", promptVersion: "p-1" };
    const out = withGuideRules(task, s9);
    expect(out.instructions).toContain("Slot rule.");
    expect(out.promptVersion).toBe("p-1+test-style");
    expect(withGuideRules({ ...task, key: "S2.candidates" }, s9).instructions).toBe("Write it.");
    expect(withGuideRules(task, undefined)).toEqual({
      instructions: "Write it.",
      promptVersion: "p-1",
    });
  });

  it("rejects a rule id that a redundancy finding uses", () => {
    expect(() =>
      GuideStyle.parse({
        ...style,
        rules: [{ id: "duplicate", description: "x", appliesTo: ["S9.*"], pattern: "x" }],
      }),
    ).toThrow();
  });

  it("rejects a pattern that does not compile", () => {
    expect(() =>
      GuideStyle.parse({
        ...style,
        rules: [{ id: "bad", description: "x", appliesTo: ["S9.*"], pattern: "(" }],
      }),
    ).toThrow();
  });
});

describe("config/agents/stages.json style", () => {
  const raw = JSON.parse(
    readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
  ) as { s9: { style: unknown } };
  const real = GuideStyle.parse(raw.s9.style);

  it("lets terse, varied notes through", () => {
    const texts = [
      at("/n/0", "Fill the water skins before you leave the camp."),
      at("/n/1", "Get the brass compass next. It saves the most time after the map."),
      at("/n/2", "Replace the boots and cloak only when you start falling behind."),
      at("/n/3", "Skip the lantern upgrades."),
    ];
    expect(codes(styleFindings(real, "S9.tier-high", texts))).toEqual([]);
  });

  it("catches the typical machine phrasing", () => {
    const texts = [
      at("/n/0", "Moreover, the compass is crucial; it carries the trip."),
      at("/n/1", "The catch: the cloak does nothing here."),
      at("/n/2", "This guide recommends the map next — it is a seamless upgrade."),
    ];
    const out = codes(styleFindings(real, "S9.tier-high", texts));
    expect(styleFindings(real, "S9.research-summary", texts)).toEqual([]);
    for (const c of [
      "style-ai-words",
      "style-semicolon",
      "style-colon-reveal",
      "style-self-reference",
      "style-dash",
    ]) {
      expect(out).toContain(c);
    }
  });
});

describe("config/agents/guide-rubric.json examples", () => {
  const read = (f: string): unknown =>
    JSON.parse(readFileSync(new URL(`../../../config/agents/${f}`, import.meta.url), "utf8"));
  const real = GuideStyle.parse((read("stages.json") as { s9: { style: unknown } }).s9.style);
  const rubric = read("guide-rubric.json") as {
    questions: { id: string; returnTo: string; examples?: { met: boolean; text: string }[] }[];
  };

  it("shows the judge only passing passages that the style check accepts", () => {
    // The judge in S10 is calibrated with these passages; they must not praise a style S9 rejects.
    const task = (returnTo: string): string =>
      returnTo.startsWith("detail:") ? `S9.${returnTo.slice("detail:".length)}-x` : returnTo;
    const failing = rubric.questions.flatMap((q) =>
      (q.examples ?? [])
        .filter((e) => e.met)
        .flatMap((e) =>
          styleFindings(real, task(q.returnTo), [at("/example", e.text)]).map(
            (f) => `${q.id}: ${f.code}`,
          ),
        ),
    );
    expect(failing).toEqual([]);
  });
});
