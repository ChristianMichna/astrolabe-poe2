import { z } from "zod";
import { EntityRef } from "../common/ids.js";
import { IsoDateTime } from "../common/version.js";
import { ResearchFindingId, RichText, type TextSegment } from "../build/text.js";

/*
 * Research findings (ADR-0006): what Claude found out about the build from outside the game data
 * (patch notes, wikis, community guides), kept with its source. A finding is a short paraphrase,
 * never copied text, and it never carries a game number: numbers in a claim are `calc` segments
 * like everywhere else, and where a finding contradicts a measurement the measurement wins.
 * Since 0.61.0 the guide text cites nothing: the pages are listed once under Further reading
 * (`furtherReading`). Older guides still carry `source` segments; `withoutCitations` drops them.
 */

/** The part of the guide a finding is for. */
export const ResearchSection = z.enum([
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
export type ResearchSection = z.infer<typeof ResearchSection>;

/**
 * https, a plain host name (no credentials, port or brackets), then an optional path, query or
 * fragment without whitespace, control characters or backslashes. `URL` is not available to this
 * package; the desktop shell re-checks every link with it before opening, against the host list.
 */
const HTTPS_LINK = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:[/?#][^\s\\]*)?$/i;

/** No C0 or C1 control characters (whitespace is already excluded by the pattern). */
const hasNoControlCharacters = (value: string): boolean =>
  [...value].every((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code > 0x1f && (code < 0x7f || code > 0x9f);
  });

export const ResearchSource = z.object({
  /** https only; the hosts that are allowed are set in config/agents/research.json. */
  url: z
    .string()
    .max(2048)
    .regex(HTTPS_LINK, "sources must be https links without credentials, port or backslashes")
    .refine(hasNoControlCharacters, "sources must not contain control characters"),
  title: z.string().min(1).max(200),
  retrievedAt: IsoDateTime,
});
export type ResearchSource = z.infer<typeof ResearchSource>;

export const ResearchFinding = z.object({
  id: ResearchFindingId,
  section: ResearchSection,
  /** What the finding is about, in a few words. */
  topic: z.string().min(3).max(120),
  /** The finding in the researcher's own words. */
  claim: RichText,
  source: ResearchSource,
  /** Catalog entities the claim is about; every one must exist in the data release (G1). */
  entities: z.array(EntityRef).default([]),
});
export type ResearchFinding = z.infer<typeof ResearchFinding>;

/** The findings of one guide: ids are unique, so a citation always means one finding. */
export const ResearchFindings = z
  .array(ResearchFinding)
  .refine((list) => new Set(list.map((f) => f.id)).size === list.length, {
    message: "research finding ids are not unique",
  });

/** One researched page as the guide lists it under "Further reading". */
export interface FurtherReadingLink {
  url: string;
  title: string;
  /** What the page helps with: the topics of the findings taken from it, each once. */
  topics: string[];
}

/**
 * The pages behind a guide's research, each once (same link), for players who want more detail
 * than the guide gives. The findings are taken in guide section order (then in their own order), so
 * a page stands at the earliest section any of its findings is for, and its topics follow the same
 * order. The guide text does not cite them; this list is the only place the links appear.
 */
export function furtherReading(findings: readonly ResearchFinding[]): FurtherReadingLink[] {
  const rank = (s: ResearchSection): number => ResearchSection.options.indexOf(s);
  const ordered = findings
    .map((f, at) => ({ f, at }))
    .sort((a, b) => rank(a.f.section) - rank(b.f.section) || a.at - b.at)
    .map(({ f }) => f);
  const byUrl = new Map<string, FurtherReadingLink>();
  for (const f of ordered) {
    const link = byUrl.get(f.source.url);
    if (link === undefined) {
      byUrl.set(f.source.url, { url: f.source.url, title: f.source.title, topics: [f.topic] });
    } else if (!link.topics.some((t) => t.toLowerCase() === f.topic.toLowerCase())) {
      link.topics.push(f.topic);
    }
  }
  return [...byUrl.values()];
}

/** Punctuation or space that closes up to the text before a dropped citation. */
const CLOSES_UP = /^[\s.,;:!?)\]]/;

/**
 * The text without its `source` segments, as the guide shows it since 0.61.0. Where a citation
 * stood between a space and a punctuation mark ("the act " · citation · "."), the space before it
 * goes too, so no "act ." is left; a space before a citation at the end goes as well.
 */
export function withoutCitations(text: readonly TextSegment[]): TextSegment[] {
  const out: TextSegment[] = [];
  const trimLast = (): void => {
    const last = out.at(-1);
    if (last?.type !== "text") return;
    const trimmed = last.text.trimEnd();
    if (trimmed === "") out.pop();
    else out[out.length - 1] = { ...last, text: trimmed };
  };
  let dropped = false;
  for (const seg of text) {
    if (seg.type === "source") {
      dropped = true;
      continue;
    }
    if (dropped && seg.type === "text" && CLOSES_UP.test(seg.text)) trimLast();
    dropped = false;
    out.push(seg);
  }
  if (dropped) trimLast();
  return out;
}
