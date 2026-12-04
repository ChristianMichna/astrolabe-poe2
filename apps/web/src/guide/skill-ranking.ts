import { z } from "zod";
import type { SkillRankingEntry, SkillRankingView } from "@astrolabe/contracts/calc";
import raw from "../../../../config/web/skill-ranking.json";

/*
 * What the Skill Ranking page shows (config/web/skill-ranking.json) and how it orders the skills.
 * The page computes no number: each cell is one stat PoB reported, the order is by that value.
 */

const Column = z.object({
  label: z.string().min(1),
  /** PoB outputs; the first one PoB reported for a skill is shown. */
  stats: z.array(z.string().min(1).max(100)).min(1).max(8),
  /** The stat among `stats` that is the minions' own value. */
  minionStat: z.string().min(1).optional(),
  format: z.enum(["integer", "decimal1", "percent", "multiplier", "ratio"]),
});

export const SkillRankingConfig = z
  .object({
    pollIntervalMs: z.int().positive().max(60_000),
    sortBy: z.string().min(1),
    columns: z
      .array(Column)
      .min(1)
      .max(16)
      .refine((c) => new Set(c.map((x) => x.label)).size === c.length, {
        message: "each column label is used once",
      })
      .refine((c) => c.every((x) => x.minionStat === undefined || x.stats.includes(x.minionStat)), {
        message: "minionStat is one of the column's stats",
      }),
  })
  .refine((c) => c.columns.some((x) => x.label === c.sortBy), {
    message: "sortBy names a column",
  });
export type SkillRankingConfig = z.infer<typeof SkillRankingConfig>;
export type RankingColumn = SkillRankingConfig["columns"][number];

export const SKILL_RANKING = SkillRankingConfig.parse(raw);

/** The value of one column for one skill, as PoB reported it. */
export interface RankedCell {
  readonly value: number;
  readonly stat: string;
  /** The value is the minions' own (e.g. minion damage). */
  readonly minion: boolean;
}

export interface RankedRow {
  readonly gemId: string;
  readonly name: string;
  readonly kind: string;
  readonly gemLevel: number;
  /** One per shown column; undefined = PoB reported none of the column's stats. */
  readonly cells: readonly (RankedCell | undefined)[];
}

export interface FailedSkill {
  readonly gemId: string;
  readonly name: string;
  readonly message: string;
}

/** The configured columns the ranking measured at least one stat of. */
export function shownColumns(
  view: Pick<SkillRankingView, "stats">,
  columns: readonly RankingColumn[] = SKILL_RANKING.columns,
): RankingColumn[] {
  const measured = new Set(view.stats);
  return columns.filter((c) => c.stats.some((s) => measured.has(s)));
}

function cellOf(stats: Readonly<Record<string, number>>, column: RankingColumn) {
  const stat = column.stats.find((s) => stats[s] !== undefined);
  const value = stat === undefined ? undefined : stats[stat];
  if (stat === undefined || value === undefined) return undefined;
  return { value, stat, minion: stat === column.minionStat };
}

/**
 * The measured skills ordered by one column (highest first; a skill without a value last, then by
 * name), and the skills PoB could not measure.
 */
export function rankSkills(
  entries: readonly SkillRankingEntry[],
  columns: readonly RankingColumn[],
  sortIndex: number,
): { ranked: RankedRow[]; failed: FailedSkill[] } {
  const ranked: RankedRow[] = [];
  const failed: FailedSkill[] = [];
  for (const e of entries) {
    if (e.outcome.status === "failed") {
      failed.push({ gemId: e.gemId, name: e.name, message: e.outcome.message });
      continue;
    }
    const { stats, gemLevel } = e.outcome;
    ranked.push({
      gemId: e.gemId,
      name: e.name,
      kind: e.kind,
      gemLevel,
      cells: columns.map((c) => cellOf(stats, c)),
    });
  }
  const valueOf = (r: RankedRow) => r.cells[sortIndex]?.value;
  ranked.sort((a, b) => {
    const x = valueOf(a);
    const y = valueOf(b);
    if (x !== y) {
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      return y - x;
    }
    return a.name.localeCompare(b.name, "en");
  });
  failed.sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { ranked, failed };
}
