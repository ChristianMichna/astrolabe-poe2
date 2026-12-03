import { z } from "zod";
import type { Json } from "../json.ts";
import type { MatchResult, StatMatcher, StatValue } from "./stat-matcher.ts";

/** The parts of a raw PoB mod this step reads. */
const rawModSchema = z
  .object({
    tradeHashes: z
      .record(z.string().regex(/^\d+$/), z.union([z.array(z.string()), z.object({}).strict()]))
      .optional(),
  })
  .loose();

export interface ModStatResult {
  modId: string;
  stats: StatValue[];
  /** lines whose stats could not be determined; kept visible, never dropped */
  unresolved: {
    lines: string[];
    reason: "unmatched" | "ambiguous" | "lossy" | "hidden" | "no-trade-hash";
  }[];
  /** trade hashes whose description renders no text: stats exist but are not shown */
  emptyGroupHashes: string[];
  /** resolved trade-hash groups for the trade-site search (`min` only for one displayed range) */
  tradeFilters: { hash: string; min?: number }[];
}

/**
 * The lowest value the trade site can filter a group by: the start of the displayed range of a
 * group that is one line with exactly one positive range ("+(30-39) to maximum Life" -> 30).
 * Read from the displayed text, since a stat's raw value can differ from what the site filters by.
 */
export function tradeFilterMin(lines: readonly string[]): number | undefined {
  const [line] = lines;
  if (lines.length !== 1 || line === undefined) return undefined;
  const ranges = [...line.matchAll(/\((\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\)/g)];
  if (ranges.length !== 1) return undefined;
  const min = Number(ranges[0]?.[1]);
  return min > 0 ? min : undefined;
}

export interface ModStatSummary {
  mods: number;
  modsFullyResolved: number;
  lineGroups: number;
  lineGroupsResolved: number;
  /** trade-hash groups whose description renders no text */
  emptyGroups: number;
}

/** Numbered display lines of a raw mod ("1", "2", …) in order. */
export function modLines(mod: Readonly<Record<string, Json>>): string[] {
  const lines: string[] = [];
  for (let i = 1; typeof mod[String(i)] === "string"; i++) lines.push(mod[String(i)] as string);
  return lines;
}

/**
 * Resolves the stats of every mod via its trade hashes (PoB's hash over the
 * stat ids of a description). Line groups without a usable hash fall back to
 * text matching; whatever stays open is listed per mod in `unresolved`.
 */
export function resolveModStats(
  mods: Readonly<Record<string, Json>>,
  matcher: StatMatcher,
  scope: string,
): { results: ModStatResult[]; summary: ModStatSummary } {
  const results: ModStatResult[] = [];
  const summary: ModStatSummary = {
    mods: 0,
    modsFullyResolved: 0,
    lineGroups: 0,
    lineGroupsResolved: 0,
    emptyGroups: 0,
  };
  for (const modId of Object.keys(mods).sort()) {
    const raw = mods[modId];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`mod ${modId} is not an object`);
    }
    const parsed = rawModSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`mod ${modId}: ${z.prettifyError(parsed.error)}`);
    const result: ModStatResult = {
      modId,
      stats: [],
      unresolved: [],
      emptyGroupHashes: [],
      tradeFilters: [],
    };
    const covered = new Set<string>();
    const record = (res: MatchResult, lines: string[], fallbackReason?: "no-trade-hash") => {
      summary.lineGroups++;
      if (res.status === "matched") {
        summary.lineGroupsResolved++;
        result.stats.push(...res.stats);
      } else {
        result.unresolved.push({
          lines,
          reason: fallbackReason && res.status === "unmatched" ? fallbackReason : res.status,
        });
      }
    };
    for (const hash of Object.keys(parsed.data.tradeHashes ?? {}).sort()) {
      const value = parsed.data.tradeHashes?.[hash];
      if (!Array.isArray(value) || value.length === 0) {
        throw new Error(`mod ${modId}: trade hash ${hash} lists no lines`);
      }
      const lines = value;
      // PoB lists stats whose description renders no text with a single "";
      // there is nothing shown to resolve, so the group is skipped and listed
      if (lines.every((l) => l === "")) {
        summary.emptyGroups++;
        result.emptyGroupHashes.push(hash);
        continue;
      }
      lines.forEach((l) => covered.add(l));
      const matched = matcher.matchByHash(Number(hash), lines, scope);
      record(matched, lines);
      if (matched.status === "matched") {
        const min = tradeFilterMin(lines);
        result.tradeFilters.push({ hash, ...(min !== undefined ? { min } : {}) });
      }
    }
    // lines not listed under any trade hash: text matching
    const rest = modLines(raw).filter((l) => !covered.has(l));
    if (rest.length > 0) {
      const matched = matcher.matchLines(rest, scope);
      for (const res of matched) {
        const lines = res.status === "matched" ? [] : [res.line];
        record(res, lines, "no-trade-hash");
      }
    }
    summary.mods++;
    if (result.unresolved.length === 0) summary.modsFullyResolved++;
    results.push(result);
  }
  return { results, summary };
}
