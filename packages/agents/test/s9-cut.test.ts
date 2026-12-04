import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PipelineContext } from "../src/pipeline.js";
import { defineTask } from "../src/pipeline.js";
import { commentEffect } from "../src/section-dependents.js";
import {
  cutKey,
  cutTask,
  deletionProblems,
  fingerprint,
  needsCut,
  nextCut,
  writtenResult,
} from "../src/stages/s9-cut.js";
import { outlineKey } from "../src/stages/s9-outline.js";

// Invented placeholder prose only.
const text = (t: string) => [{ type: "text" as const, text: t }];
const gem = (id: string) => ({ type: "entity" as const, ref: { kind: "gem" as const, id } });
const rules = { keepWords: ["not", "never", "only", "don't"] };

const original = {
  intro: text("Socket the blue gem first, because it carries the early acts."),
  notes: [
    { reason: text("Keep the lantern lit at night.") },
    {
      reason: [
        { type: "text" as const, text: "Swap to " },
        gem("Red"),
        { type: "text" as const, text: " once the trader restocks." },
      ],
    },
    { reason: text("Rest at the inn before the bridge.") },
  ],
  kind: "campaign",
};

describe("deletion check", () => {
  it("accepts words, segments and list entries left out, with case and punctuation fixed", () => {
    const cut = {
      intro: text("Socket the blue gem first."),
      notes: [
        {
          reason: [
            { type: "text" as const, text: "Swap to " },
            gem("Red"),
            { type: "text" as const, text: "." },
          ],
        },
        { reason: text("rest at the inn") },
      ],
      kind: "campaign",
    };
    expect(deletionProblems(original, cut)).toEqual([]);
  });

  it("keeps every field and a list that had entries, so nothing falls back to another value", () => {
    expect(deletionProblems(original, { intro: original.intro })).toEqual([
      "/notes: keep this field; shorten it instead",
      "/kind: keep this field; shorten it instead",
    ]);
    expect(deletionProblems(original, { ...original, notes: [] })).toEqual([
      "/notes: keep at least one entry of this list",
    ]);
  });

  it("rejects added, reordered or reworded words", () => {
    const intro = (t: string) => deletionProblems(original, { ...original, intro: text(t) });
    expect(intro("Socket the red gem first.")).toEqual([
      "/intro: the text adds, reorders or rewords words or marks",
    ]);
    expect(intro("First socket the blue gem.")).toHaveLength(1);
  });

  it("lets a deletion add only a full stop or comma, and reads curly apostrophes as plain", () => {
    const lantern = { intro: text("Prefer the lantern over the torch in caves.") };
    expect(deletionProblems(lantern, { intro: text("Prefer the lantern, in caves.") })).toEqual([]);
    expect(
      deletionProblems(lantern, { intro: text("Prefer the lantern > torch in caves!?") }),
    ).toHaveLength(1);
    expect(
      deletionProblems(lantern, { intro: text("Prefer the lantern; in caves.") }),
    ).toHaveLength(1);
    const contraction = { intro: text("Don't rest at the inn.") };
    expect(deletionProblems(contraction, { intro: text("Don’t rest.") })).toEqual([]);
  });

  it("drops a negation or limit only with its whole sentence", () => {
    const torch = { intro: text("Do not use the torch. Use the lantern only in caves.") };
    expect(deletionProblems(torch, { intro: text("Use the torch.") }, "", rules)).toEqual([
      '/intro: the text drops "not" from a sentence it keeps, which turns the meaning; keep the word or delete the whole sentence',
    ]);
    // The first sentence goes whole, although its words recur in the second one.
    expect(deletionProblems(torch, { intro: text("Use the lantern only.") }, "", rules)).toEqual(
      [],
    );
    expect(deletionProblems(torch, { intro: text("Use the lantern.") }, "", rules)).toEqual([
      '/intro: the text drops "only" from a sentence it keeps, which turns the meaning; keep the word or delete the whole sentence',
    ]);
    expect(deletionProblems(torch, { intro: text("Use the lantern.") })).toEqual([]);
  });

  it("rejects an added entity, a reordered list, a changed value and a new field", () => {
    const withEntity = {
      notes: [{ reason: [gem("Blue"), { type: "text" as const, text: " lit at night." }] }],
    };
    const problems = (change: object) => deletionProblems(original, { ...original, ...change });
    expect(problems(withEntity)).toEqual([
      "/notes/0: this entry is not one of the original's, shortened",
    ]);
    expect(problems({ notes: [original.notes[2], original.notes[0]] })).toHaveLength(1);
    expect(problems({ kind: "endgame" })).toEqual([
      "/kind: a value changed; only deleting is allowed",
    ]);
    expect(problems({ extra: text("New.") })).toEqual(["/extra: the original has no such field"]);
    expect(problems({ toString: text("x") })).toEqual([
      "/toString: the original has no such field",
    ]);
  });
});

const ctx = (results: Record<string, unknown>, comments: Record<string, string[]> = {}) =>
  ({
    result: (k: string) => results[k],
    commentsOn: (s: string) => comments[s] ?? [],
  }) as never as PipelineContext;
const short = { ...original, intro: text("Socket the blue gem first.") };
const stored = (of: unknown, part: unknown) => ({ of: fingerprint(of), part });

describe("cut results", () => {
  it("names the cut task after its part", () => {
    expect(cutKey("S9.summary")).toBe("S9.cut-summary");
    expect(cutKey("S9.slot-high-helmet")).toBe("S9.cut-slot-high-helmet");
    expect(() => cutKey("S8.plan")).toThrow();
  });

  it("uses a cut of the part as stored, and asks again once the part is written again", () => {
    expect(writtenResult(ctx({ "S9.summary": original }), "S9.summary")).toBe(original);
    expect(needsCut(ctx({ "S9.summary": original }), "S9.summary")).toBe(true);
    const both = ctx({ "S9.summary": original, "S9.cut-summary": stored(original, short) });
    expect(writtenResult(both, "S9.summary")).toBe(short);
    expect(needsCut(both, "S9.summary")).toBe(false);
    // Written again after a comment, with an added note: the old cut is still a deletion of the
    // new part, but it was made from the old one and would lose the note.
    const extended = { ...original, notes: [...original.notes, { reason: text("Mind the ice.") }] };
    const stale = ctx({ "S9.summary": extended, "S9.cut-summary": stored(original, short) });
    expect(writtenResult(stale, "S9.summary")).toBe(extended);
    expect(needsCut(stale, "S9.summary")).toBe(true);
    // A cut in an old shape.
    expect(needsCut(ctx({ "S9.summary": original, "S9.cut-summary": short }), "S9.summary")).toBe(
      true,
    );
    expect(needsCut(ctx({}), "S9.summary")).toBe(false);
  });

  it("takes no comments: they go to the part, and drop the part's cut with it", () => {
    expect(commentEffect("S9.cut-summary")).toBeUndefined();
    expect(commentEffect("S9.summary")).toEqual({
      effect: "rewrite",
      drop: ["S9.summary", "S9.cut-summary", "S9.voice-summary"],
    });
  });
});

describe("next part to cut", () => {
  const planned = {
    [outlineKey("guide")]: {
      facts: [{ id: "aa", home: "S9.summary", claim: text("Socket the blue gem first.") }],
    },
  };
  const keys = ["S9.summary", "S9.mechanics", "S9.faq"];
  const patterns = ["S9.summary", "S9.mechanics", "S9.faq"];

  it("cuts each written part right after it is written, in writing order", () => {
    expect(nextCut(ctx({ ...planned }), patterns, keys)).toBeUndefined();
    expect(nextCut(ctx({ ...planned, "S9.summary": original }), patterns, keys)).toBe("S9.summary");
    const cutOnce = {
      ...planned,
      "S9.summary": original,
      "S9.cut-summary": stored(original, short),
    };
    expect(nextCut(ctx(cutOnce), patterns, keys)).toBeUndefined();
    expect(nextCut(ctx({ ...cutOnce, "S9.mechanics": original }), patterns, keys)).toBe(
      "S9.mechanics",
    );
    expect(nextCut(ctx({ ...cutOnce, "S9.mechanics": original }), ["S9.summary"], keys)).toBe(
      undefined,
    );
  });

  it("waits for a part that is not written, so a later part's cut never misses it", () => {
    // A comment dropped the summary; the mechanics section has no cut yet.
    const results = { ...planned, "S9.mechanics": original };
    expect(nextCut(ctx(results), patterns, keys)).toBeUndefined();
  });

  it("gives no cuts to a run without a content plan or without cut tasks", () => {
    expect(nextCut(ctx({ "S9.summary": original }), patterns, keys)).toBeUndefined();
    expect(nextCut(ctx({ ...planned, "S9.summary": original }), [], keys)).toBeUndefined();
  });
});

describe("cut task", () => {
  const writing = defineTask<{ intro: unknown }>({
    key: "S9.summary",
    type: "S9.summary",
    instructions: "Write it.",
    promptVersion: "t",
    context: { outline: { yours: [] } },
    schema: z.looseObject({ intro: z.unknown() }),
    allowedTools: [],
    entities: () => [{ path: "/intro/0/ref", ref: { kind: "gem", id: "Blue" } }],
    check: (p) =>
      Promise.resolve(
        JSON.stringify(p).includes("blue")
          ? []
          : [{ gate: "G7" as const, severity: "error" as const, code: "too_thin", message: "x" }],
      ),
  });

  it("holds the cut to the deletion check and the writing task's checks, and stores its source", async () => {
    const results = { "S9.summary": original };
    const spec = cutTask(
      ctx(results, { "S9.summary": ["Say more about X."] }),
      writing,
      "t",
      rules,
    );
    expect(spec.key).toBe("S9.cut-summary");
    expect(spec.context).toEqual({
      part: "S9.summary",
      draft: original,
      outline: { yours: [] },
      comments: ["Say more about X."],
    });
    // Claude sees and sends the part; the app stores it with the fingerprint of its source.
    expect(z.toJSONSchema(spec.schema, { io: "input" })).toMatchObject({
      properties: { intro: {} },
    });
    const parse = (p: unknown) => spec.schema.parse(p);
    expect(parse(short)).toEqual({ of: fingerprint(original), part: short });
    expect(spec.entities?.(parse(short))).toEqual([
      { path: "/intro/0/ref", ref: { kind: "gem", id: "Blue" } },
    ]);
    const codes = async (p: unknown) =>
      ((await spec.check?.(parse(p), ctx({}))) ?? []).map((f) => f.code);
    expect(await codes(short)).toEqual([]);
    expect(await codes({ ...original, intro: text("Socket the gem first.") })).toEqual([
      "too_thin",
    ]);
    expect(await codes({ intro: text("Socket the green gem.") })).toEqual([
      "cut_not_deletion",
      "too_thin",
    ]);
    // What is stored is current until the part changes.
    const after = ctx({ ...results, "S9.cut-summary": parse(short) });
    expect(writtenResult(after, "S9.summary")).toEqual(short);
    expect(() => cutTask(ctx({}), writing, "t", rules)).toThrow();
  });

  it("leaves a citation or link the part already had to the part, not to the round", async () => {
    const strict = defineTask<{ intro: unknown }>({
      key: "S9.summary",
      type: "S9.summary",
      instructions: "Write it.",
      promptVersion: "t",
      context: {},
      schema: z.looseObject({ intro: z.unknown() }),
      allowedTools: [],
      check: () =>
        Promise.resolve(
          ["citation_in_text", "link_in_text", "too_thin"].map((code) => ({
            gate: "G7" as const,
            severity: "error" as const,
            code,
            message: "x",
          })),
        ),
    });
    const spec = cutTask(ctx({ "S9.summary": original }), strict, "t", rules);
    const found = (await spec.check?.(spec.schema.parse(short), ctx({}))) ?? [];
    expect(found.map((f) => f.code)).toEqual(["too_thin"]);
  });
});
