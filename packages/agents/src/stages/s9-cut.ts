import type { Finding } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S9_CUT } from "../prompts.js";

/*
 * S9 cut round (product owner's blind test, 3.12.2026): after a part of the guide is written, a
 * second task shortens it by deleting only. The app checks that the answer is the original with
 * words, segments or list entries removed (nothing added, reordered or reworded) and holds it to
 * every check of the writing task again, so depth minimums, the content plan and the style rules
 * still hold. The guide then uses the shortened part. A cut that no longer is a deletion of the
 * stored part (the part was written again after a return or a comment) is stale: the guide falls
 * back to the part and the cut is asked again.
 */

export const CUT_KEY_PREFIX = "S9.cut-";

/** The key of the cut task of a writing task (`S9.summary` -> `S9.cut-summary`). */
export const cutKey = (writingKey: string): string => {
  if (!writingKey.startsWith("S9.")) throw new Error(`${writingKey} is not a guide part`);
  return `${CUT_KEY_PREFIX}${writingKey.slice("S9.".length)}`;
};

type Json = JsonValue;

const isSegment = (v: unknown): v is Record<string, Json> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  ["text", "calc", "entity", "source"].includes((v as { type?: unknown }).type as string);

const isRichText = (v: unknown): v is Record<string, Json>[] =>
  Array.isArray(v) && v.length > 0 && v.every(isSegment);

/** Words without case and punctuation, plus one token per non-text segment. */
function tokens(text: readonly Record<string, Json>[]): string[] {
  return text.flatMap((seg) =>
    seg.type === "text" && typeof seg.text === "string"
      ? seg.text
          .toLowerCase()
          .split(/\s+/)
          .map((w) => w.replace(/[^\p{L}\p{N}'+#%-]/gu, ""))
          .filter((w) => w.length > 0)
      : [JSON.stringify(seg)],
  );
}

/** Whether `b` is `a` with elements left out, order kept. */
function subsequence<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean {
  let i = 0;
  for (const y of b) {
    while (i < a.length && !same(a[i] as T, y)) i += 1;
    if (i === a.length) return false;
    i += 1;
  }
  return true;
}

/** Where `cut` is not `original` with parts deleted; empty when it is a pure deletion. */
export function deletionProblems(original: unknown, cut: unknown, path = ""): string[] {
  if (isRichText(original) && isRichText(cut)) {
    return subsequence(tokens(original), tokens(cut), (x, y) => x === y)
      ? []
      : [`${path || "/"}: the text adds, reorders or rewords words`];
  }
  if (Array.isArray(original) && Array.isArray(cut)) {
    const ok = subsequence(original, cut, (x, y) => deletionProblems(x, y).length === 0);
    if (ok) return [];
    // Name the first entry that has no match, for a finding the writer can act on.
    let i = 0;
    for (const [j, y] of cut.entries()) {
      while (i < original.length && deletionProblems(original[i], y).length > 0) i += 1;
      if (i === original.length) {
        return [`${path}/${String(j)}: this entry is not one of the original's, shortened`];
      }
      i += 1;
    }
    return [`${path || "/"}: the list is reordered`];
  }
  if (
    typeof original === "object" &&
    original !== null &&
    !Array.isArray(original) &&
    typeof cut === "object" &&
    cut !== null &&
    !Array.isArray(cut)
  ) {
    const o = original as Record<string, unknown>;
    return Object.entries(cut as Record<string, unknown>).flatMap(([k, v]) =>
      k in o
        ? deletionProblems(o[k], v, `${path}/${k}`)
        : [`${path}/${k}: the original has no such field`],
    );
  }
  return JSON.stringify(original) === JSON.stringify(cut)
    ? []
    : [`${path || "/"}: a value changed; only deleting is allowed`];
}

/** Whether the stored cut of a part is a deletion of the part as it is stored now. */
function cutIsCurrent(ctx: PipelineContext, writingKey: string): boolean {
  const original = ctx.result(writingKey);
  const cut = ctx.result(cutKey(writingKey));
  return (
    original !== undefined && cut !== undefined && deletionProblems(original, cut).length === 0
  );
}

/**
 * The text of a written part as the guide uses it: the cut version when it is current, else the
 * part as written (also when the cut round is off).
 */
export function writtenResult(ctx: PipelineContext, writingKey: string): JsonValue | undefined {
  return cutIsCurrent(ctx, writingKey) ? ctx.result(cutKey(writingKey)) : ctx.result(writingKey);
}

/** Whether a written part still needs its cut: none stored, or one for an older version. */
export function needsCut(ctx: PipelineContext, writingKey: string): boolean {
  return ctx.result(writingKey) !== undefined && !cutIsCurrent(ctx, writingKey);
}

/**
 * The cut task of a written part: the writing task's schema and checks, plus the deletion check
 * against the stored part. `writing` is the writing task as it would be asked now.
 */
export function cutTask(
  ctx: PipelineContext,
  writing: AnyTaskSpec,
  promptVersion: string,
): AnyTaskSpec {
  const original = ctx.result(writing.key);
  if (original === undefined) throw new Error(`${writing.key} is not written yet; nothing to cut`);
  const context = writing.context as Record<string, Json>;
  return defineTask<unknown>({
    key: cutKey(writing.key),
    type: cutKey(writing.key),
    promptVersion,
    instructions: S9_CUT,
    context: {
      part: writing.key,
      draft: original,
      // What the part must keep: its statements of the content plan.
      ...(context.outline === undefined ? {} : { outline: context.outline }),
    },
    schema: writing.schema,
    allowedTools: [],
    ...(writing.entities === undefined ? {} : { entities: writing.entities }),
    ...(writing.richText === undefined ? {} : { richText: writing.richText }),
    check: async (payload, pctx): Promise<Finding[]> => {
      const problems = deletionProblems(original, payload);
      const own = (await writing.check?.(payload, pctx)) ?? [];
      return [
        ...(problems.length === 0
          ? []
          : [
              {
                gate: "schema" as const,
                severity: "error" as const,
                code: "cut_not_deletion",
                message: `Only delete: ${problems.slice(0, 4).join("; ")}.`.slice(0, 2000),
              },
            ]),
        ...own,
      ];
    },
  });
}
