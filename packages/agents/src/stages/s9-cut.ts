import { z } from "zod";
import type { Finding } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import { taskKeyMatches } from "../guide-spec.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S9_CUT, S9_VOICE } from "../prompts.js";
import { plannedFacts } from "./s9-outline.js";

/*
 * S9 cut round (product owner's blind test, 3.12.2026): after a part of the guide is written, a
 * second task shortens it by deleting only. The app checks that the answer is the original with
 * words, segments or list entries removed (nothing added, reordered or reworded) and holds it to
 * every check of the writing task again, so depth minimums, the content plan and the style rules
 * still hold. The guide then uses the shortened part.
 *
 * Then the voice round (S9.voice-*): a third task rewrites the shortened part so it reads like an
 * experienced guide writer. Rewording is free there, but the app holds the shape: the same fields
 * and list entries, the same entities, calc and source segments, no more words, most content words
 * kept, no negation lost, and every check of the writing task again.
 *
 * Each round is stored with the fingerprint of the text it worked on. When the part is written
 * again (after a return or a comment) the fingerprints no longer fit: the guide falls back to the
 * part and the rounds are asked again; a comment on the part also drops its rounds. Only runs with
 * a content plan get rounds, so a guide written before them never gets them all at once on its
 * first comment.
 */

/** Finding codes of a writing check for a citation or a link in the text. */
export const CITATION_IN_TEXT = "citation_in_text";
export const LINK_IN_TEXT = "link_in_text";
/**
 * A round may keep a citation or link that its text already had (parts written before
 * guide-spec-10): it cannot add one, the cut only deletes and the voice round keeps every segment
 * and nearly every word, so these findings of the writing check are not the round's to fix.
 */
const CARRIED_FROM_TEXT: ReadonlySet<string> = new Set([CITATION_IN_TEXT, LINK_IN_TEXT]);

export const CUT_KEY_PREFIX = "S9.cut-";

export const VOICE_KEY_PREFIX = "S9.voice-";

const roundKey = (prefix: string, writingKey: string): string => {
  if (!writingKey.startsWith("S9.")) throw new Error(`${writingKey} is not a guide part`);
  return `${prefix}${writingKey.slice("S9.".length)}`;
};

/** The key of the cut task of a writing task (`S9.summary` -> `S9.cut-summary`). */
export const cutKey = (writingKey: string): string => roundKey(CUT_KEY_PREFIX, writingKey);

/** The key of the voice task of a writing task (`S9.summary` -> `S9.voice-summary`). */
export const voiceKey = (writingKey: string): string => roundKey(VOICE_KEY_PREFIX, writingKey);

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

/** What the round lookups need of a pipeline context (the server reads stored results this way). */
export type ResultReader = Pick<PipelineContext, "result">;

/** A stored round: its version of the part and the fingerprint of the text it worked on. */
const StoredRound = z.object({ of: z.string(), part: z.unknown() });

/** The stored answer under `key`, if it was made from `source` as it is now. */
function currentRound(ctx: ResultReader, key: string, source: unknown): JsonValue | undefined {
  if (source === undefined) return undefined;
  const stored = StoredRound.safeParse(ctx.result(key));
  // The answer was held to its round's check when it was submitted against exactly this text.
  return stored.success && stored.data.of === fingerprint(source)
    ? (stored.data.part as JsonValue)
    : undefined;
}

/** The part after the cut round: the cut when it fits the part as stored, else the part. */
function cutResult(ctx: ResultReader, writingKey: string): JsonValue | undefined {
  const part = ctx.result(writingKey);
  return currentRound(ctx, cutKey(writingKey), part) ?? part;
}

/**
 * The text of a written part as the guide uses it: the voiced version of the cut when both are
 * current, else the cut, else the part as written (also when the rounds are off).
 */
export function writtenResult(ctx: ResultReader, writingKey: string): JsonValue | undefined {
  const cut = cutResult(ctx, writingKey);
  return currentRound(ctx, voiceKey(writingKey), cut) ?? cut;
}

/** Whether a written part still needs its cut: none stored, or one for an older version. */
export function needsCut(ctx: PipelineContext, writingKey: string): boolean {
  const part = ctx.result(writingKey);
  return part !== undefined && currentRound(ctx, cutKey(writingKey), part) === undefined;
}

/** Whether a written part still needs its voice round: none stored, or one for an older text. */
export function needsVoice(ctx: PipelineContext, writingKey: string): boolean {
  const cut = cutResult(ctx, writingKey);
  return cut !== undefined && currentRound(ctx, voiceKey(writingKey), cut) === undefined;
}

/** Which writing tasks get which round (config `s9.cut.tasks`, `s9.voice.tasks`). */
export interface RoundTasks {
  readonly cut: readonly string[];
  readonly voice: readonly string[];
}

/**
 * The next round to ask among `keys` (in writing order), if any: for the first written part with
 * a round missing or stale, its cut first, then its voice round. Parts after the first unwritten
 * one wait, so a round task (which holds the writing task's checks) never needs a part that is not
 * there. Runs without a content plan (written before the rounds existed) get none.
 */
export function nextRound(
  ctx: PipelineContext,
  tasks: RoundTasks,
  keys: readonly string[],
): { key: string; round: "cut" | "voice" } | undefined {
  if (tasks.cut.length + tasks.voice.length === 0 || plannedFacts(ctx).length === 0) {
    return undefined;
  }
  const named = (patterns: readonly string[], key: string) =>
    patterns.some((p) => taskKeyMatches(p, key));
  for (const key of keys) {
    if (ctx.result(key) === undefined) return undefined;
    if (named(tasks.cut, key) && needsCut(ctx, key)) return { key, round: "cut" };
    if (named(tasks.voice, key) && needsVoice(ctx, key)) return { key, round: "voice" };
  }
  return undefined;
}

/** The part to cut next among `keys`, if any (see `nextRound`). */
export function nextCut(
  ctx: PipelineContext,
  patterns: readonly string[],
  keys: readonly string[],
): string | undefined {
  const next = nextRound(ctx, { cut: patterns, voice: [] }, keys);
  return next?.key;
}

interface RoundSpec {
  readonly key: string;
  readonly instructions: string;
  readonly source: JsonValue;
  readonly code: string;
  readonly lead: string;
  readonly problems: (answer: unknown) => string[];
}

/**
 * A round task over a written part: the writing task's schema and checks, plus the round's own
 * check against the text it works on. The answer is stored with that text's fingerprint; Claude
 * sees and sends only the part.
 */
function roundTask(
  ctx: PipelineContext,
  writing: AnyTaskSpec,
  promptVersion: string,
  round: RoundSpec,
): AnyTaskSpec {
  const of = fingerprint(round.source);
  const context = writing.context as Record<string, Json>;
  const comments = ctx.commentsOn?.(writing.key) ?? [];
  type Stored = { of: string; part: unknown };
  return defineTask<Stored>({
    key: round.key,
    type: round.key,
    promptVersion,
    instructions: round.instructions,
    context: {
      part: writing.key,
      draft: round.source,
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
      const problems = round.problems(a.part);
      const own = ((await writing.check?.(a.part, pctx)) ?? []).filter(
        (f) => !CARRIED_FROM_TEXT.has(f.code),
      );
      return [
        ...(problems.length === 0
          ? []
          : [
              {
                gate: "G7" as const,
                severity: "error" as const,
                code: round.code,
                message: `${round.lead}: ${problems.slice(0, 4).join("; ")}.`.slice(0, 2000),
              },
            ]),
        ...own,
      ];
    },
  });
}

/**
 * The cut task of a written part: the writing task's schema and checks, plus the deletion check
 * against the stored part. `writing` is the writing task as it would be asked now.
 */
export function cutTask(
  ctx: PipelineContext,
  writing: AnyTaskSpec,
  promptVersion: string,
  rules: CutRules,
): AnyTaskSpec {
  const original = ctx.result(writing.key);
  if (original === undefined) throw new Error(`${writing.key} is not written yet; nothing to cut`);
  return roundTask(ctx, writing, promptVersion, {
    key: cutKey(writing.key),
    instructions: S9_CUT,
    source: original,
    code: "cut_not_deletion",
    lead: "Only delete",
    problems: (answer) => deletionProblems(original, answer, "", rules),
  });
}

/** Rules of the voice round check (config `s9.voice`, with the cut's keep words). */
export interface VoiceRules {
  /** At most this many words in all, as a share of the text worked on (1 = not longer). */
  readonly maxGrowth: number;
  /** A text keeps at least this share of its content words; below `minContentWords`, all of them. */
  readonly minOverlap: number;
  readonly minContentWords: number;
  /** At most this share of a text's content words may be new (not in the text worked on). */
  readonly maxNewContent: number;
  readonly keepWords: readonly string[];
  /** Words that carry no content (the style config's stop words), lower case. */
  readonly stopWords: readonly string[];
  readonly minWordLength: number;
}

const words = (text: readonly Record<string, Json>[]): string[] =>
  text.flatMap((seg) =>
    seg.type === "text" && typeof seg.text === "string"
      ? (seg.text
          .toLowerCase()
          .replace(/[\u2018\u2019]/g, "'")
          .match(new RegExp(`${WORD}+`, "gu")) ?? [])
      : [],
  );

/**
 * A rough English stem, so a reworded form still counts as the same word (swapping, swap; lanterns,
 * lantern). Language, not game knowledge.
 */
function stem(word: string): string {
  let w = word.replace(/'s$/, "");
  for (const suffix of ["ingly", "edly", "ing", "ed", "ly", "es", "s"]) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  if (w.endsWith("e") && w.length > 3) w = w.slice(0, -1);
  return /([b-df-hj-np-tv-z])\1$/.test(w) ? w.slice(0, -1) : w;
}

const segmentsOf = (text: readonly Record<string, Json>[]): string[] =>
  text
    .filter((seg) => seg.type !== "text")
    .map((seg) => JSON.stringify(seg))
    .sort();

/** All texts of a part, in order. */
function textsOf(v: unknown): Record<string, Json>[][] {
  if (isRichText(v)) return [v];
  if (Array.isArray(v)) return v.flatMap(textsOf);
  if (typeof v === "object" && v !== null) return Object.values(v).flatMap(textsOf);
  return [];
}

/** Where `voiced` is not `source` reworded: shape, segments, content words or negations changed. */
export function voiceProblems(
  source: unknown,
  voiced: unknown,
  rules: VoiceRules,
  path = "",
): string[] {
  const here = path || "/";
  if (isRichText(source) && isRichText(voiced)) {
    const out: string[] = [];
    if (JSON.stringify(segmentsOf(source)) !== JSON.stringify(segmentsOf(voiced))) {
      out.push(`${here}: keep every entity, calc and source segment, none added`);
    }
    const keep = new Set(rules.keepWords);
    const isNegation = (w: string) => keep.has(w) || w.endsWith("n't");
    const stop = new Set(rules.stopWords);
    const contentOf = (t: readonly Record<string, Json>[]) => [
      ...new Set(
        words(t)
          .filter((w) => w.length >= rules.minWordLength && !stop.has(w) && !isNegation(w))
          .map(stem),
      ),
    ];
    const before = contentOf(source);
    const after = contentOf(voiced);
    const kept = before.filter((w) => after.includes(w)).length;
    const needed =
      before.length < rules.minContentWords
        ? before.length
        : Math.ceil(before.length * rules.minOverlap);
    if (kept < needed) {
      out.push(`${here}: reword less; keep the words that carry the statement`);
    }
    const added = after.filter((w) => !before.includes(w)).length;
    if (after.length > 0 && added / after.length > rules.maxNewContent) {
      out.push(`${here}: say nothing new; reword what is there`);
    }
    const negations = (t: readonly Record<string, Json>[]) => words(t).filter(isNegation).length;
    if (negations(voiced) !== negations(source)) {
      out.push(`${here}: keep each negation or limit such as not, never or only, and add none`);
    }
    return out;
  }
  if (Array.isArray(source) && Array.isArray(voiced)) {
    if (source.length !== voiced.length) {
      return [`${here}: keep every list entry, in its order`];
    }
    return source.flatMap((x, i) => voiceProblems(x, voiced[i], rules, `${path}/${String(i)}`));
  }
  if (
    typeof source === "object" &&
    source !== null &&
    !Array.isArray(source) &&
    typeof voiced === "object" &&
    voiced !== null &&
    !Array.isArray(voiced)
  ) {
    const o = source as Record<string, unknown>;
    const c = voiced as Record<string, unknown>;
    const keys = new Set([...Object.keys(o), ...Object.keys(c)]);
    return [...keys].flatMap((k) => {
      if (o[k] === undefined && c[k] === undefined) return [];
      if (!Object.hasOwn(c, k) || c[k] === undefined) return [`${path}/${k}: keep this field`];
      if (!Object.hasOwn(o, k) || o[k] === undefined) {
        return [`${path}/${k}: the text worked on has no such field`];
      }
      return voiceProblems(o[k], c[k], rules, `${path}/${k}`);
    });
  }
  return JSON.stringify(source) === JSON.stringify(voiced)
    ? []
    : [`${here}: a value changed; only the wording may change`];
}

/** Where a voiced part is longer than allowed, in words over all its texts. */
function growthProblems(source: unknown, voiced: unknown, maxGrowth: number): string[] {
  const count = (v: unknown) => textsOf(v).reduce((n, t) => n + words(t).length, 0);
  const before = count(source);
  const after = count(voiced);
  return after > Math.ceil(before * maxGrowth)
    ? [
        `/: ${String(after)} words where the text worked on has ${String(before)}; do not make it longer`,
      ]
    : [];
}

/**
 * The voice task of a written part: rewords the part as the cut left it, with the writing task's
 * schema and checks plus the voice check against that text.
 */
export function voiceTask(
  ctx: PipelineContext,
  writing: AnyTaskSpec,
  promptVersion: string,
  rules: VoiceRules,
): AnyTaskSpec {
  const source = cutResult(ctx, writing.key);
  if (source === undefined) throw new Error(`${writing.key} is not written yet; nothing to voice`);
  return roundTask(ctx, writing, promptVersion, {
    key: voiceKey(writing.key),
    instructions: S9_VOICE,
    source,
    code: "voice_changed_content",
    lead: "Only reword",
    problems: (answer) => [
      ...voiceProblems(source, answer, rules),
      ...growthProblems(source, answer, rules.maxGrowth),
    ],
  });
}
