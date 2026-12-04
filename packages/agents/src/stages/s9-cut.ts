import { z } from "zod";
import type { Finding } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import { taskKeyMatches } from "../guide-spec.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S9_CUT } from "../prompts.js";
import { plannedFacts } from "./s9-outline.js";

/*
 * S9 cut round (product owner's blind test, 3.12.2026): after a part of the guide is written, a
 * second task shortens it by deleting only. The app checks that the answer is the original with
 * words, segments or list entries removed (nothing added, reordered or reworded) and holds it to
 * every check of the writing task again, so depth minimums, the content plan and the style rules
 * still hold. The guide then uses the shortened part.
 *
 * A cut is stored with the fingerprint of the part it shortened. When the part is written again
 * (after a return or a comment) the fingerprint no longer fits: the guide falls back to the part
 * and the cut is asked again; a comment on the part also drops its cut. Only runs with a content plan get cuts, so a guide written before
 * the cut round never gets them all at once on its first comment.
 */

export const CUT_KEY_PREFIX = "S9.cut-";

/** The key of the cut task of a writing task (`S9.summary` -> `S9.cut-summary`). */
export const cutKey = (writingKey: string): string => {
  if (!writingKey.startsWith("S9.")) throw new Error(`${writingKey} is not a guide part`);
  return `${CUT_KEY_PREFIX}${writingKey.slice("S9.".length)}`;
};

type Json = JsonValue;

/** Rules of the deletion check (config `s9.cut`). */
export interface CutRules {
  /** Words that only go together with their whole sentence (negations, limits). Lower case. */
  readonly keepWords: readonly string[];
}

const NO_RULES: CutRules = { keepWords: [] };

const isSegment = (v: unknown): v is Record<string, Json> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  ["text", "calc", "entity", "source"].includes((v as { type?: unknown }).type as string);

const isRichText = (v: unknown): v is Record<string, Json>[] =>
  Array.isArray(v) && v.length > 0 && v.every(isSegment);

const WORD = "[\\p{L}\\p{N}'+#%-]";
const TOKEN = new RegExp(`${WORD}+|[^\\s\\p{L}\\p{N}'+#%-]`, "gu");
/** Marks a deletion may need where it joins what is left; any other mark must be the original's. */
const FREE_MARKS = new Set([".", ","]);
const SENTENCE_END = new Set([".", "!", "?"]);

interface Token {
  readonly t: string;
  /** Index of the original sentence the token belongs to. */
  readonly sentence: number;
}

/** Words and marks without case, plus one token per non-text segment; free marks left out. */
function tokens(text: readonly Record<string, Json>[]): Token[] {
  const out: Token[] = [];
  let sentence = 0;
  for (const seg of text) {
    if (seg.type !== "text" || typeof seg.text !== "string") {
      out.push({ t: JSON.stringify(seg), sentence });
      continue;
    }
    const words =
      seg.text
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .match(TOKEN) ?? [];
    for (const t of words) {
      if (!FREE_MARKS.has(t)) out.push({ t, sentence });
      if (SENTENCE_END.has(t)) sentence += 1;
    }
  }
  return out;
}

/**
 * Whether `cut` is `original` with tokens left out, order kept, and every sentence that keeps a
 * token also keeping its keep words. A search over all alignments (not the first greedy one), so a
 * sentence deleted whole never counts as kept because one of its words also occurs later.
 */
function textIsDeletion(original: Token[], cut: Token[], keep: ReadonlySet<string>): boolean {
  // States: (matched tokens of cut, current sentence keeps a token, current sentence lost a keep word).
  let states = new Set<number>([0]);
  for (const [i, a] of original.entries()) {
    const next = new Set<number>();
    for (const s of states) {
      const j = s >> 2;
      const used = (s & 2) !== 0;
      const dropped = (s & 1) !== 0 || keep.has(a.t);
      next.add((j << 2) | (used ? 2 : 0) | (dropped ? 1 : 0));
      if (j < cut.length && cut[j]?.t === a.t)
        next.add(((j + 1) << 2) | 2 | ((s & 1) !== 0 ? 1 : 0));
    }
    const boundary = i + 1 === original.length || original[i + 1]?.sentence !== a.sentence;
    states = boundary
      ? new Set([...next].filter((s) => (s & 3) !== 3).map((s) => (s >> 2) << 2))
      : next;
    if (states.size === 0) return false;
  }
  return [...states].some((s) => s >> 2 === cut.length);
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
export function deletionProblems(
  original: unknown,
  cut: unknown,
  path = "",
  rules: CutRules = NO_RULES,
): string[] {
  if (isRichText(original) && isRichText(cut)) {
    const a = tokens(original);
    const b = tokens(cut);
    if (textIsDeletion(a, b, new Set(rules.keepWords))) return [];
    if (!textIsDeletion(a, b, new Set())) {
      return [`${path || "/"}: the text adds, reorders or rewords words or marks`];
    }
    const dropped = rules.keepWords.filter((w) => !textIsDeletion(a, b, new Set([w])));
    return [
      `${path || "/"}: the text drops ${dropped.map((w) => `"${w}"`).join(", ")} from a sentence it keeps, which turns the meaning; keep the word or delete the whole sentence`,
    ];
  }
  if (Array.isArray(original) && Array.isArray(cut)) {
    // An empty list can mean something else than a short one (a correction list replaces a plan).
    if (original.length > 0 && cut.length === 0) {
      return [`${path || "/"}: keep at least one entry of this list`];
    }
    const fits = (x: unknown, y: unknown) => deletionProblems(x, y, "", rules).length === 0;
    if (subsequence(original, cut, fits)) return [];
    // Name the first entry that has no match, for a finding the writer can act on.
    let i = 0;
    for (const [j, y] of cut.entries()) {
      while (i < original.length && !fits(original[i], y)) i += 1;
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
    const c = cut as Record<string, unknown>;
    // A field left out can turn the meaning (an override falls back to the plan): shorten, keep it.
    const missing = Object.keys(o)
      .filter((k) => o[k] !== undefined && !Object.hasOwn(c, k))
      .map((k) => `${path}/${k}: keep this field; shorten it instead`);
    return [
      ...missing,
      ...Object.entries(c).flatMap(([k, v]) =>
        Object.hasOwn(o, k)
          ? deletionProblems(o[k], v, `${path}/${k}`, rules)
          : [`${path}/${k}: the original has no such field`],
      ),
    ];
  }
  return JSON.stringify(original) === JSON.stringify(cut)
    ? []
    : [`${path || "/"}: a value changed; only deleting is allowed`];
}

/** A short fingerprint of a stored part (FNV-1a, two seeds), to tie its cut to this version. */
export function fingerprint(value: unknown): string {
  const s = JSON.stringify(value);
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  return `${hash(0x811c9dc5)}${hash(0x9747b28c)}`;
}

/** A stored cut: the shortened part and the fingerprint of the part it shortened. */
const StoredCut = z.object({ of: z.string(), part: z.unknown() });

/** The stored cut of a part, if it was made from the part as it is stored now. */
function currentCut(ctx: PipelineContext, writingKey: string): JsonValue | undefined {
  const original = ctx.result(writingKey);
  const stored = StoredCut.safeParse(ctx.result(cutKey(writingKey)));
  if (original === undefined || !stored.success) return undefined;
  // The cut was held to the deletion check when it was submitted against exactly this part.
  return stored.data.of === fingerprint(original) ? (stored.data.part as JsonValue) : undefined;
}

/**
 * The text of a written part as the guide uses it: the cut version when it is current, else the
 * part as written (also when the cut round is off).
 */
export function writtenResult(ctx: PipelineContext, writingKey: string): JsonValue | undefined {
  return currentCut(ctx, writingKey) ?? ctx.result(writingKey);
}

/** Whether a written part still needs its cut: none stored, or one for an older version. */
export function needsCut(ctx: PipelineContext, writingKey: string): boolean {
  return ctx.result(writingKey) !== undefined && currentCut(ctx, writingKey) === undefined;
}

/**
 * The part to cut next among `keys` (in writing order), if any: the first written part the cut
 * round names whose cut is missing or stale. Parts after the first unwritten one wait, so the cut
 * task (which holds the writing task's checks) never needs a part that is not there. Runs without a
 * content plan (written before the cut round existed) get no cuts.
 */
export function nextCut(
  ctx: PipelineContext,
  patterns: readonly string[],
  keys: readonly string[],
): string | undefined {
  if (patterns.length === 0 || plannedFacts(ctx).length === 0) return undefined;
  for (const key of keys) {
    if (ctx.result(key) === undefined) return undefined;
    if (patterns.some((p) => taskKeyMatches(p, key)) && needsCut(ctx, key)) return key;
  }
  return undefined;
}

/**
 * The cut task of a written part: the writing task's schema and checks, plus the deletion check
 * against the stored part. `writing` is the writing task as it would be asked now. The answer is
 * stored with the fingerprint of the part; Claude sees and sends only the part.
 */
export function cutTask(
  ctx: PipelineContext,
  writing: AnyTaskSpec,
  promptVersion: string,
  rules: CutRules,
): AnyTaskSpec {
  const original = ctx.result(writing.key);
  if (original === undefined) throw new Error(`${writing.key} is not written yet; nothing to cut`);
  const of = fingerprint(original);
  const context = writing.context as Record<string, Json>;
  const comments = ctx.commentsOn?.(writing.key) ?? [];
  type Stored = { of: string; part: unknown };
  return defineTask<Stored>({
    key: cutKey(writing.key),
    type: cutKey(writing.key),
    promptVersion,
    instructions: S9_CUT,
    context: {
      part: writing.key,
      draft: original,
      // What the part must keep: its statements of the content plan and what the player asked for.
      ...(context.outline === undefined ? {} : { outline: context.outline }),
      ...(comments.length === 0 ? {} : { comments: [...comments] }),
    },
    schema: writing.schema.transform((part): Stored => ({ of, part })),
    allowedTools: [],
    ...(writing.entities === undefined
      ? {}
      : { entities: (a: Stored) => writing.entities?.(a.part) ?? [] }),
    ...(writing.richText === undefined
      ? {}
      : { richText: (a: Stored) => writing.richText?.(a.part) ?? [] }),
    check: async (a, pctx): Promise<Finding[]> => {
      const problems = deletionProblems(original, a.part, "", rules);
      const own = (await writing.check?.(a.part, pctx)) ?? [];
      return [
        ...(problems.length === 0
          ? []
          : [
              {
                gate: "G7" as const,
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
