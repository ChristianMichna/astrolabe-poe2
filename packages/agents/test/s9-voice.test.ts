import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PipelineContext } from "../src/pipeline.js";
import { defineTask } from "../src/pipeline.js";
import { commentEffect } from "../src/section-dependents.js";
import {
  fingerprint,
  needsCut,
  needsVoice,
  nextRound,
  voiceProblems,
  voiceTask,
  writtenResult,
} from "../src/stages/s9-cut.js";
import { outlineKey } from "../src/stages/s9-outline.js";

// Invented placeholder prose only.
const text = (t: string) => [{ type: "text" as const, text: t }];
const gem = (id: string) => ({ type: "entity" as const, ref: { kind: "gem" as const, id } });
const rules = {
  maxGrowth: 1,
  minOverlap: 0.5,
  minContentWords: 4,
  maxNewContent: 0.5,
  keepWords: ["not", "never", "only", "don't"],
  stopWords: ["the", "a", "you", "to", "and", "is", "at", "it", "your"],
  minWordLength: 3,
};

const cut = {
  intro: [
    { type: "text" as const, text: "Socket " },
    gem("Blue"),
    { type: "text" as const, text: " first because it carries the early lantern acts." },
  ],
  notes: [
    { reason: text("Keep the lantern lit at night near the old well.") },
    { reason: text("Do not rest at the inn.") },
  ],
  kind: "campaign",
};

const voiced = {
  intro: [
    gem("Blue"),
    { type: "text" as const, text: " goes in first. It carries the early lantern acts." },
  ],
  notes: [
    { reason: text("Lantern lit at night, near the old well.") },
    { reason: text("Don't rest at the inn.") },
  ],
  kind: "campaign",
};

describe("voice check", () => {
  it("accepts the same statements reworded, with segments moved inside a text", () => {
    expect(voiceProblems(cut, voiced, rules)).toEqual([]);
  });

  it("holds the shape: fields, list entries in order, values", () => {
    expect(voiceProblems(cut, { ...voiced, notes: [voiced.notes[0]] }, rules)).toEqual([
      "/notes: keep every list entry, in its order",
    ]);
    expect(voiceProblems(cut, { intro: voiced.intro, notes: voiced.notes }, rules)).toEqual([
      "/kind: keep this field",
    ]);
    expect(voiceProblems(cut, { ...voiced, kind: "endgame" }, rules)).toEqual([
      "/kind: a value changed; only the wording may change",
    ]);
    expect(voiceProblems(cut, { ...voiced, extra: text("New.") }, rules)).toEqual([
      "/extra: the text worked on has no such field",
    ]);
  });

  it("keeps every entity, calc and source segment, and adds none", () => {
    const dropped = {
      ...voiced,
      intro: text("It goes in first and carries the early lantern acts."),
    };
    expect(voiceProblems(cut, dropped, rules)).toEqual([
      "/intro: keep every entity, calc and source segment, none added",
    ]);
    const added = {
      ...voiced,
      notes: [
        { reason: [gem("Red"), ...text(" lantern lit at night near the old well.")] },
        voiced.notes[1],
      ],
    };
    expect(voiceProblems(cut, added, rules)).toEqual([
      "/notes/0/reason: keep every entity, calc and source segment, none added",
    ]);
  });

  it("keeps every content word of a short text, and reads word forms as one", () => {
    const short = { intro: text("Lantern beats torch.") };
    expect(voiceProblems(short, { intro: text("Lantern beats sword.") }, rules)).toEqual([
      "/intro: reword less; keep the words that carry the statement",
    ]);
    const long = {
      intro: text("Swapping lanterns improves survival during night encounters considerably."),
    };
    expect(
      voiceProblems(
        long,
        { intro: text("Swap lanterns. You survive night encounters much better.") },
        rules,
      ),
    ).toEqual([]);
  });

  it("adds no new advice and no negation", () => {
    const well = { intro: text("Keep the lantern lit at night near the old well.") };
    expect(
      voiceProblems(
        well,
        { intro: text("Lantern lit near the well. Ignore swamp spiders, sell torches.") },
        rules,
      ),
    ).toEqual(["/intro: say nothing new; reword what is there"]);
    expect(
      voiceProblems(
        well,
        { intro: text("Never keep the lantern lit at night near the old well.") },
        rules,
      ),
    ).toEqual(["/intro: keep each negation or limit such as not, never or only, and add none"]);
    // Contractions outside the keep words still count as negations.
    const did = { intro: text("The trader did not restock the lantern oil.") };
    expect(
      voiceProblems(did, { intro: text("The trader didn't restock lantern oil.") }, rules),
    ).toEqual([]);
  });

  it("keeps the words that carry a statement and every negation", () => {
    const other = {
      ...voiced,
      notes: [{ reason: text("Carry a torch through the swamp.") }, voiced.notes[1]],
    };
    expect(voiceProblems(cut, other, rules)).toEqual([
      "/notes/0/reason: reword less; keep the words that carry the statement",
      "/notes/0/reason: say nothing new; reword what is there",
    ]);
    const flipped = { ...voiced, notes: [voiced.notes[0], { reason: text("Rest at the inn.") }] };
    expect(voiceProblems(cut, flipped, rules)).toEqual([
      "/notes/1/reason: keep each negation or limit such as not, never or only, and add none",
    ]);
  });
});

const ctx = (results: Record<string, unknown>, comments: Record<string, string[]> = {}) =>
  ({
    result: (k: string) => results[k],
    commentsOn: (s: string) => comments[s] ?? [],
  }) as never as PipelineContext;
const part = { ...cut, intro: [...cut.intro, ...text(" Swap it later.")] };
const stored = (of: unknown, p: unknown) => ({ of: fingerprint(of), part: p });
const planned = {
  [outlineKey("guide")]: {
    facts: [{ id: "aa", home: "S9.summary", claim: text("Socket the blue gem first.") }],
  },
};

describe("rounds of a part", () => {
  it("uses the voiced cut, the cut, or the part, whichever is current", () => {
    const written = { "S9.summary": part };
    const withCut = { ...written, "S9.cut-summary": stored(part, cut) };
    const withVoice = { ...withCut, "S9.voice-summary": stored(cut, voiced) };
    expect(writtenResult(ctx(written), "S9.summary")).toBe(part);
    expect(writtenResult(ctx(withCut), "S9.summary")).toBe(cut);
    expect(writtenResult(ctx(withVoice), "S9.summary")).toBe(voiced);
    expect(needsVoice(ctx(withVoice), "S9.summary")).toBe(false);
    // The part is written again: neither round fits, the guide shows the part until both rerun.
    const rewritten = { ...withVoice, "S9.summary": { ...part, kind: "endgame" } };
    expect(writtenResult(ctx(rewritten), "S9.summary")).toEqual({ ...part, kind: "endgame" });
    expect(needsCut(ctx(rewritten), "S9.summary")).toBe(true);
    expect(needsVoice(ctx(rewritten), "S9.summary")).toBe(true);
    // Only the cut is made again: the voiced text was made from the old cut and no longer fits.
    const recut = {
      ...withVoice,
      "S9.cut-summary": stored(part, { ...cut, kind: "campaign", notes: [cut.notes[0]] }),
    };
    expect(needsVoice(ctx(recut), "S9.summary")).toBe(true);
    expect(writtenResult(ctx(recut), "S9.summary")).toEqual({ ...cut, notes: [cut.notes[0]] });
    // A voice round made from the part itself (no cut round for it) fits the part.
    expect(
      writtenResult(ctx({ ...written, "S9.voice-summary": stored(part, voiced) }), "S9.summary"),
    ).toBe(voiced);
  });

  it("cuts a part, then voices it, before the next part", () => {
    const tasks = { cut: ["S9.*"], voice: ["S9.summary"] };
    const keys = ["S9.summary", "S9.faq"];
    const at = (results: Record<string, unknown>) =>
      nextRound(ctx({ ...planned, ...results }), tasks, keys);
    expect(at({ "S9.summary": part })).toEqual({ key: "S9.summary", round: "cut" });
    const withCut = { "S9.summary": part, "S9.cut-summary": stored(part, cut) };
    expect(at(withCut)).toEqual({ key: "S9.summary", round: "voice" });
    const done = { ...withCut, "S9.voice-summary": stored(cut, voiced) };
    expect(at(done)).toBeUndefined();
    // The faq gets a cut, but no voice round.
    const faq = { ...done, "S9.faq": part };
    expect(at(faq)).toEqual({ key: "S9.faq", round: "cut" });
    expect(at({ ...faq, "S9.cut-faq": stored(part, cut) })).toBeUndefined();
    expect(nextRound(ctx(done), tasks, keys)).toBeUndefined();
  });

  it("takes no comments: they go to the part, and drop its rounds", () => {
    expect(commentEffect("S9.voice-summary")).toBeUndefined();
    expect(commentEffect("S9.summary")).toEqual({
      effect: "rewrite",
      drop: ["S9.summary", "S9.cut-summary", "S9.voice-summary"],
    });
  });
});

describe("voice task", () => {
  const writing = defineTask<{ intro: unknown }>({
    key: "S9.summary",
    type: "S9.summary",
    instructions: "Write it.",
    promptVersion: "t",
    context: { outline: { yours: [] } },
    schema: z.looseObject({ intro: z.unknown() }),
    allowedTools: [],
    check: (p) =>
      Promise.resolve(
        JSON.stringify(p).includes("lantern")
          ? []
          : [{ gate: "G7" as const, severity: "error" as const, code: "too_thin", message: "x" }],
      ),
  });
  const results = { "S9.summary": part, "S9.cut-summary": stored(part, cut) };

  it("rewords the cut, holds it to the voice check and the writing checks, and stores its source", async () => {
    const spec = voiceTask(ctx(results, { "S9.summary": ["Shorter."] }), writing, "t", rules);
    expect(spec.key).toBe("S9.voice-summary");
    expect(spec.context).toEqual({
      part: "S9.summary",
      draft: cut,
      outline: { yours: [] },
      comments: ["Shorter."],
    });
    const parse = (p: unknown) => spec.schema.parse(p);
    expect(parse(voiced)).toEqual({ of: fingerprint(cut), part: voiced });
    const codes = async (p: unknown) =>
      ((await spec.check?.(parse(p), ctx({}))) ?? []).map((f) => f.code);
    expect(await codes(voiced)).toEqual([]);
    const longer = {
      ...voiced,
      notes: [
        { reason: text("Keep that lantern lit at night near the old well, always, every night.") },
        voiced.notes[1],
      ],
    };
    expect(await codes(longer)).toEqual(["voice_changed_content"]);
    expect(await codes({ ...voiced, notes: [voiced.notes[1]] })).toEqual(["voice_changed_content"]);
    expect(
      writtenResult(ctx({ ...results, "S9.voice-summary": parse(voiced) }), "S9.summary"),
    ).toEqual(voiced);
    expect(() => voiceTask(ctx({}), writing, "t", rules)).toThrow();
  });
});
