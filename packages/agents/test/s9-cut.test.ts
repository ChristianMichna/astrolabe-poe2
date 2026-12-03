import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PipelineContext } from "../src/pipeline.js";
import { defineTask } from "../src/pipeline.js";
import {
  cutKey,
  cutTask,
  deletionProblems,
  needsCut,
  writtenResult,
} from "../src/stages/s9-cut.js";

// Invented placeholder prose only.
const text = (t: string) => [{ type: "text" as const, text: t }];
const gem = (id: string) => ({ type: "entity" as const, ref: { kind: "gem" as const, id } });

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
    expect(deletionProblems(original, { intro: original.intro })).toEqual([]);
  });

  it("rejects added, reordered or reworded words", () => {
    expect(deletionProblems(original, { intro: text("Socket the red gem first.") })).toEqual([
      "/intro: the text adds, reorders or rewords words",
    ]);
    expect(deletionProblems(original, { intro: text("First socket the blue gem.") })).toHaveLength(
      1,
    );
  });

  it("rejects an added entity, a reordered list, a changed value and a new field", () => {
    const withEntity = {
      notes: [{ reason: [gem("Blue"), { type: "text" as const, text: " lit at night." }] }],
    };
    expect(deletionProblems(original, withEntity)).toEqual([
      "/notes/0: this entry is not one of the original's, shortened",
    ]);
    const reordered = { notes: [original.notes[2], original.notes[0]] };
    expect(deletionProblems(original, reordered)).toHaveLength(1);
    expect(deletionProblems(original, { kind: "endgame" })).toEqual([
      "/kind: a value changed; only deleting is allowed",
    ]);
    expect(deletionProblems(original, { extra: text("New.") })).toEqual([
      "/extra: the original has no such field",
    ]);
  });
});

describe("cut results", () => {
  const ctx = (results: Record<string, unknown>) =>
    ({ result: (k: string) => results[k] }) as never as PipelineContext;
  const short = { intro: text("Socket the blue gem first.") };

  it("names the cut task after its part", () => {
    expect(cutKey("S9.summary")).toBe("S9.cut-summary");
    expect(cutKey("S9.slot-high-helmet")).toBe("S9.cut-slot-high-helmet");
    expect(() => cutKey("S8.plan")).toThrow();
  });

  it("uses a current cut, falls back to the part when the cut is stale, and asks again", () => {
    expect(writtenResult(ctx({ "S9.summary": original }), "S9.summary")).toBe(original);
    expect(needsCut(ctx({ "S9.summary": original }), "S9.summary")).toBe(true);
    const both = ctx({ "S9.summary": original, "S9.cut-summary": short });
    expect(writtenResult(both, "S9.summary")).toBe(short);
    expect(needsCut(both, "S9.summary")).toBe(false);
    // The part was written again after a return; the old cut no longer fits it.
    const rewritten = { intro: text("Take the red gem.") };
    const stale = ctx({ "S9.summary": rewritten, "S9.cut-summary": short });
    expect(writtenResult(stale, "S9.summary")).toBe(rewritten);
    expect(needsCut(stale, "S9.summary")).toBe(true);
    expect(needsCut(ctx({}), "S9.summary")).toBe(false);
  });

  it("holds the cut to the deletion check and to the writing task's own checks", async () => {
    const writing = defineTask<{ intro: unknown }>({
      key: "S9.summary",
      type: "S9.summary",
      instructions: "Write it.",
      promptVersion: "t",
      context: { outline: { yours: [] } },
      schema: z.object({ intro: z.unknown() }),
      allowedTools: [],
      check: (p) =>
        Promise.resolve(
          JSON.stringify(p).includes("blue")
            ? []
            : [{ gate: "G7" as const, severity: "error" as const, code: "too_thin", message: "x" }],
        ),
    });
    const spec = cutTask(ctx({ "S9.summary": original }), writing, "t") as never as {
      key: string;
      context: { draft: unknown; outline?: unknown };
      check: (p: unknown, c: PipelineContext) => Promise<{ code: string }[]>;
    };
    expect(spec.key).toBe("S9.cut-summary");
    expect(spec.context.draft).toBe(original);
    expect(spec.context.outline).toEqual({ yours: [] });
    const codes = async (p: unknown) => (await spec.check(p, ctx({}))).map((f) => f.code);
    expect(await codes(short)).toEqual([]);
    expect(await codes({ intro: text("Socket the gem first.") })).toEqual(["too_thin"]);
    expect(await codes({ intro: text("Socket the green gem.") })).toEqual([
      "cut_not_deletion",
      "too_thin",
    ]);
    expect(() => cutTask(ctx({}), writing, "t")).toThrow();
  });
});
