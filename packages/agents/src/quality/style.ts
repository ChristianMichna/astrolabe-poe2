import { z } from "zod";
import type { Finding, RichText } from "@astrolabe/contracts/build";
import { taskKeyMatches } from "../guide-spec.js";

/*
 * Style check of guide prose (gate G7, voice). A blind test of the product owner (3.12.2026) set
 * the bar: a guide reads like the best community guides when every statement is made once, a
 * reason is given only where a veteran would not see it, and the typical machine phrasing is
 * absent ("not X, Y" contrasts, colon reveals, semicolons, dashes, words such as "crucial").
 * Measuring sentence length or word frequencies did not get there; redundancy did.
 *
 * The rules live in config (`s9.style` in config/agents/stages.json), so they can be tuned without
 * a code release. Every rule names the tasks it applies to; a task's own answer is held against
 * them and sent back with the offending sentences quoted. Nothing here knows the game.
 */

const id = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/, { message: "lower case, digits and dashes" });
const AppliesTo = z.array(z.string().min(1)).min(1);

const compiles = (source: string): boolean => {
  try {
    new RegExp(source, "iu");
    return true;
  } catch {
    // A pattern that does not compile is rejected by the schema, with the refine's message.
    return false;
  }
};
const Pattern = z.string().min(1).refine(compiles, { message: "not a valid regular expression" });

export const StyleRule = z
  .object({
    id,
    /** What to do instead; quoted to the writer with the offending sentences. */
    description: z.string().min(1).max(300),
    /** Task keys the rule applies to; `*` matches any characters. */
    appliesTo: AppliesTo,
    /** A regular expression tested against each sentence, case-insensitively. */
    pattern: Pattern.optional(),
    /** Words or phrases, matched as whole words in each sentence, case-insensitively. */
    words: z.array(z.string().min(1)).min(1).optional(),
    /** One match is allowed per this many words of the answer; without it none is. */
    allowPerWords: z.int().positive().optional(),
    /** Texts whose JSON pointer matches this expression are not checked (e.g. FAQ questions). */
    exceptPath: Pattern.optional(),
  })
  .refine((r) => (r.pattern === undefined) !== (r.words === undefined), {
    message: "a style rule has either a pattern or words",
    path: ["pattern"],
  });
export type StyleRule = z.infer<typeof StyleRule>;

/** Codes of the redundancy findings; a rule id must not take one of them. */
const REDUNDANCY_IDS = ["duplicate", "reasons", "same-opener"];

export const GuideStyle = z
  .object({
    version: z.string().min(1),
    /** The writing tasks whose answers are checked; other tasks get neither the check nor the rules. */
    tasks: AppliesTo,
    rules: z.array(StyleRule),
    redundancy: z.object({
      appliesTo: AppliesTo,
      /** Texts left out of the comparison (e.g. FAQ questions, checklists that sum up an answer). */
      exceptPath: Pattern.optional(),
      /** Words that carry no content; the rest are compared between sentences. */
      stopWords: z.array(z.string().min(1)).min(1),
      /** Shorter words carry no content either. */
      minWordLength: z.int().positive(),
      /** Two sentences say the same when they share most of their content words. */
      duplicate: z.object({
        description: z.string().min(1).max(300),
        minContentWords: z.int().positive(),
        minShared: z.int().positive(),
        /** Shared content words over those of the shorter sentence. */
        overlap: z.number().gt(0).max(1),
        /**
         * Shared content words needed against another part's text (sections written before,
         * statements of the content plan another part owns), where a coincidence is likelier
         * because there are many more sentences to meet. Defaults to `minShared`.
         */
        minSharedAcrossParts: z.int().positive().optional(),
      }),
      /** At most this share of an answer's sentences may carry a reason clause. */
      reasons: z.object({
        description: z.string().min(1).max(300),
        appliesTo: AppliesTo,
        pattern: Pattern,
        /** Texts that are reasons by their place (e.g. a `reason` field) are not counted. */
        exceptPath: Pattern.optional(),
        maxShare: z.number().gt(0).max(1),
        /** The allowance is rounded up; answers with fewer sentences are not measured. */
        minSentences: z.int().positive(),
      }),
      /** Two sentences in a row must not open with the same words. */
      sameOpener: z.object({
        description: z.string().min(1).max(300),
        words: z.int().positive(),
      }),
    }),
  })
  .refine((s) => new Set(s.rules.map((r) => r.id)).size === s.rules.length, {
    message: "style rule ids must be unique",
    path: ["rules"],
  })
  .refine((s) => s.rules.every((r) => !REDUNDANCY_IDS.includes(r.id)), {
    message: `style rule ids must not be one of ${REDUNDANCY_IDS.join(", ")}`,
    path: ["rules"],
  });
export type GuideStyle = z.infer<typeof GuideStyle>;

/** A rich text located in a task's answer. */
export interface LocatedText {
  readonly path: string;
  readonly text: RichText;
}

/** Earlier output the answer must not repeat, e.g. a section written before. */
export interface EarlierTexts {
  readonly label: string;
  readonly texts: readonly LocatedText[];
}

/**
 * The prose of a rich text; calculations become `{value}`. Entities become `{kind:id}` words, so
 * redundancy can tell them apart, or `{entity}` with `masked`, so phrasing rules never see an id
 * (ids come from the game data and may hold any word or character).
 */
export function plainText(text: RichText, masked = false): string {
  return text
    .map((seg) => {
      switch (seg.type) {
        case "text":
          return seg.text;
        case "entity":
          return masked ? "{entity}" : `{${seg.ref.kind}:${seg.ref.id}}`;
        case "calc":
          return "{value}";
        case "source":
          return "";
      }
    })
    .join("")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

interface Sentence {
  readonly path: string;
  readonly text: string;
}

/** Where one sentence ends and the next begins. */
export const SENTENCE_END = /(?<=[.!?]["')\u201d]?)\s+(?=[\p{Lu}{"(\u201c])/u;
/** Sentences shorter than this are labels or fragments; redundancy ignores them. */
const MIN_SENTENCE_WORDS = 3;
/** How many offending sentences a finding quotes. */
const QUOTED_SENTENCES = 4;
const QUOTE_CHARS = 220;

const sentencesOf = (texts: readonly LocatedText[], except?: RegExp, masked = false): Sentence[] =>
  texts
    .filter((t) => except === undefined || !except.test(t.path))
    .flatMap((t) =>
      plainText(t.text, masked)
        .split(SENTENCE_END)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => ({ path: t.path, text: s })),
    );

/** Words of a plain text. */
export const wordCount = (s: string): number =>
  s.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

const quote = (s: string): string =>
  `"${s.length > QUOTE_CHARS ? `${s.slice(0, QUOTE_CHARS - 1)}…` : s}"`;

const finding = (ruleId: string, message: string, path: string): Finding => ({
  gate: "G7",
  severity: "error",
  code: `style-${ruleId}`.slice(0, 64),
  message: message.slice(0, 2000),
  path,
});

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function ruleRegex(rule: StyleRule): RegExp {
  if (rule.pattern !== undefined) return new RegExp(rule.pattern, "iu");
  const alternatives = (rule.words ?? []).map((w) => escape(w).replace(/\s+/g, "\\s+"));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "iu");
}

function ruleFindings(rule: StyleRule, texts: readonly LocatedText[]): Finding[] {
  const sentences = sentencesOf(
    texts,
    rule.exceptPath === undefined ? undefined : new RegExp(rule.exceptPath, "u"),
    true,
  );
  const re = ruleRegex(rule);
  const hits = sentences.filter((s) => re.test(s.text));
  const words = sentences.reduce((n, s) => n + wordCount(s.text), 0);
  const allowed = rule.allowPerWords === undefined ? 0 : Math.floor(words / rule.allowPerWords);
  const first = hits[0];
  if (first === undefined || hits.length <= allowed) return [];
  return [
    finding(
      rule.id,
      `${rule.description} Sentences: ${hits
        .slice(0, QUOTED_SENTENCES)
        .map((h) => quote(h.text))
        .join(" | ")}`,
      first.path,
    ),
  ];
}

type Redundancy = GuideStyle["redundancy"];

const ENTITY_WORD = /^\{[^}]+\}$/;

function contentWords(sentence: string, r: Redundancy, stop: ReadonlySet<string>): Set<string> {
  const words = sentence.toLowerCase().match(/\{[^}]+\}|[\p{L}\p{N}][\p{L}\p{N}'+-]*/gu) ?? [];
  return new Set(
    words.filter((w) =>
      ENTITY_WORD.test(w)
        ? w !== "{value}"
        : !stop.has(w) && w.length >= r.minWordLength && !/^\p{N}+$/u.test(w),
    ),
  );
}

/** Whether two sentences say the same: most content words shared and no entity told apart. */
function sameStatement(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
  r: Redundancy,
  acrossParts = false,
): boolean {
  const d = r.duplicate;
  if (a.size < d.minContentWords || b.size < d.minContentWords) return false;
  const entitiesA = [...a].filter((w) => ENTITY_WORD.test(w));
  const entitiesB = [...b].filter((w) => ENTITY_WORD.test(w));
  // Two sentences about different entities are different statements, however alike the wording.
  if (entitiesA.length > 0 && entitiesB.length > 0 && !entitiesA.some((e) => b.has(e))) {
    return false;
  }
  const shared = [...a].filter((w) => b.has(w)).length;
  const minShared = acrossParts ? (d.minSharedAcrossParts ?? d.minShared) : d.minShared;
  return shared >= minShared && shared / Math.min(a.size, b.size) >= d.overlap;
}

/** A statement made twice: within `texts`, or in `texts` and once more in `earlier`. */
function duplicateFindings(
  r: Redundancy,
  texts: readonly LocatedText[],
  earlier: readonly EarlierTexts[],
): Finding[] {
  const except = r.exceptPath === undefined ? undefined : new RegExp(r.exceptPath, "u");
  const stop = new Set(r.stopWords.map((w) => w.toLowerCase()));
  const own = sentencesOf(texts, except).filter((s) => wordCount(s.text) >= MIN_SENTENCE_WORDS);
  const words = own.map((s) => contentWords(s.text, r, stop));
  const before = earlier.map((e) => ({
    label: e.label,
    sentences: sentencesOf(e.texts, except)
      .filter((x) => wordCount(x.text) >= MIN_SENTENCE_WORDS)
      .map((x) => ({ text: x.text, words: contentWords(x.text, r, stop) })),
  }));
  const repeats: string[] = [];
  let repeatPath: string | undefined;
  own.forEach((s, j) => {
    const i = own.findIndex(
      (_, k) => k < j && sameStatement(words[k] ?? new Set(), words[j] ?? new Set(), r),
    );
    const first = own[i];
    if (first !== undefined) {
      repeats.push(`${quote(s.text)} repeats ${quote(first.text)}`);
      repeatPath ??= s.path;
      return;
    }
    for (const e of before) {
      const match = e.sentences.find((x) => sameStatement(x.words, words[j] ?? new Set(), r, true));
      if (match !== undefined) {
        repeats.push(`${quote(s.text)} repeats ${e.label}: ${quote(match.text)}`);
        repeatPath ??= s.path;
        return;
      }
    }
  });
  return repeatPath === undefined
    ? []
    : [
        finding(
          "duplicate",
          `${r.duplicate.description} ${repeats.slice(0, QUOTED_SENTENCES).join(" | ")}`,
          repeatPath,
        ),
      ];
}

/**
 * Statements of `texts` made twice, or already made in `earlier`; for answers that are lists of
 * statements rather than prose, such as the content plan. Without a style the check is off.
 */
export function repeatedStatements(
  style: GuideStyle | undefined,
  texts: readonly LocatedText[],
  earlier: readonly EarlierTexts[] = [],
): Finding[] {
  return style === undefined ? [] : duplicateFindings(style.redundancy, texts, earlier);
}

function redundancyFindings(
  r: Redundancy,
  taskKey: string,
  texts: readonly LocatedText[],
  earlier: readonly EarlierTexts[],
): Finding[] {
  const except = r.exceptPath === undefined ? undefined : new RegExp(r.exceptPath, "u");
  const own = sentencesOf(texts, except).filter((s) => wordCount(s.text) >= MIN_SENTENCE_WORDS);
  const out: Finding[] = [...duplicateFindings(r, texts, earlier)];

  const reasons = r.reasons;
  if (
    reasons.appliesTo.some((p) => taskKeyMatches(p, taskKey)) &&
    own.length >= reasons.minSentences
  ) {
    const re = new RegExp(reasons.pattern, "iu");
    const exempt =
      reasons.exceptPath === undefined ? undefined : new RegExp(reasons.exceptPath, "u");
    const withReason = own.filter(
      (s) => (exempt === undefined || !exempt.test(s.path)) && re.test(s.text),
    );
    const allowed = Math.max(1, Math.ceil(own.length * reasons.maxShare));
    const first = withReason[0];
    if (first !== undefined && withReason.length > allowed) {
      out.push(
        finding(
          "reasons",
          `${String(withReason.length)} of ${String(own.length)} sentences carry a reason; keep at most ${String(allowed)}. ${reasons.description} Sentences: ${withReason
            .slice(0, QUOTED_SENTENCES + 2)
            .map((s) => quote(s.text))
            .join(" | ")}`,
          first.path,
        ),
      );
    }
  }

  const n = r.sameOpener.words;
  const opening = (s: string): string =>
    s
      .toLowerCase()
      .split(" ")
      .slice(0, n)
      .join(" ")
      .replace(/[^\p{L}\p{N}{}: ]/gu, "");
  const pair = own.findIndex(
    // Within one text only: parallel openings of list entries are normal in a list.
    (s, k) =>
      k > 0 &&
      own[k - 1]?.path === s.path &&
      opening(s.text) === opening(own[k - 1]?.text ?? "") &&
      wordCount(s.text) >= n,
  );
  const second = own[pair];
  if (second !== undefined) {
    out.push(
      finding(
        "same-opener",
        `${r.sameOpener.description} Two sentences in a row open with "${opening(second.text)}": ${quote(own[pair - 1]?.text ?? "")} | ${quote(second.text)}`,
        second.path,
      ),
    );
  }
  return out;
}

/**
 * The style rules that apply to a task, held against the task's own answer (`texts`, as
 * `walkSection` lists them) and against `earlier` output it must not repeat. Findings are gate G7
 * and quote the sentences to change. Without a style the check is off.
 */
export function styleFindings(
  style: GuideStyle | undefined,
  taskKey: string,
  texts: readonly LocatedText[],
  earlier: readonly EarlierTexts[] = [],
): Finding[] {
  if (style === undefined || !style.tasks.some((p) => taskKeyMatches(p, taskKey))) return [];
  const applies = (patterns: readonly string[]): boolean =>
    patterns.some((p) => taskKeyMatches(p, taskKey));
  return [
    ...style.rules.filter((r) => applies(r.appliesTo)).flatMap((r) => ruleFindings(r, texts)),
    ...(applies(style.redundancy.appliesTo)
      ? redundancyFindings(style.redundancy, taskKey, texts, earlier)
      : []),
  ];
}

/** The instruction text for a task with the style rules that apply to it appended. */
export function withGuideStyle(
  instructions: string,
  taskKey: string,
  style: GuideStyle | undefined,
): string {
  if (style === undefined || !style.tasks.some((p) => taskKeyMatches(p, taskKey))) {
    return instructions;
  }
  const applies = (patterns: readonly string[]): boolean =>
    patterns.some((p) => taskKeyMatches(p, taskKey));
  const r = style.redundancy;
  const lines = [
    ...style.rules.filter((x) => applies(x.appliesTo)).map((x) => x.description),
    ...(applies(r.appliesTo)
      ? [
          r.duplicate.description,
          ...(applies(r.reasons.appliesTo) ? [r.reasons.description] : []),
          r.sameOpener.description,
        ]
      : []),
  ];
  if (lines.length === 0) return instructions;
  return `${instructions}\n\nStyle (${style.version}), checked by the app on your answer:\n${lines
    .map((l) => `- ${l}`)
    .join("\n")}`;
}
