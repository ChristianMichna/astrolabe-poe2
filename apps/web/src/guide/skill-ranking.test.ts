import { describe, expect, it } from "vitest";
import type { SkillRankingEntry } from "@astrolabe/contracts/calc";
import {
  SKILL_RANKING,
  SkillRankingConfig,
  rankSkills,
  shownColumns,
  type RankingColumn,
} from "./skill-ranking";

// Made-up skills and numbers: only the order and the choice of the shown stat are checked.
const source = {
  kind: "pob",
  pobVersion: "0.0.1",
  dataReleaseId: "poe2-0.1.0+r1",
  calcProfile: "mapping",
  calcId: "calc-1",
} as const;
const ok = (gemId: string, stats: Record<string, number>) =>
  ({
    gemId,
    name: `Skill ${gemId}`,
    kind: "Spell",
    outcome: { status: "ok", gemLevel: 5, stats, source },
  }) as unknown as SkillRankingEntry;

const columns: RankingColumn[] = [
  { label: "Damage", stats: ["MinionDPS", "DPS"], minionStat: "MinionDPS", format: "integer" },
  { label: "Life", stats: ["Life"], format: "integer" },
];

describe("skill ranking", () => {
  it("reads the shipped config", () => {
    expect(SKILL_RANKING.columns.length).toBeGreaterThan(0);
    expect(() =>
      SkillRankingConfig.parse({ pollIntervalMs: 1, sortBy: "Nope", columns: [columns[1]] }),
    ).toThrow(/sortBy/);
  });

  it("orders by a column, takes the minions' value first and lists failures apart", () => {
    const { ranked, failed } = rankSkills(
      [
        ok("a", { DPS: 10, Life: 50 }),
        ok("b", { DPS: 1, MinionDPS: 30, Life: 40 }),
        ok("c", { Life: 60 }),
        {
          gemId: "d",
          name: "Skill d",
          kind: "Attack",
          outcome: { status: "failed", message: "Fixture: refused" },
        } as unknown as SkillRankingEntry,
      ],
      columns,
      0,
    );
    expect(ranked.map((r) => r.gemId)).toEqual(["b", "a", "c"]);
    expect(ranked[0]?.cells[0]).toEqual({ value: 30, stat: "MinionDPS", minion: true });
    expect(ranked[2]?.cells[0]).toBeUndefined();
    expect(failed).toEqual([{ gemId: "d", name: "Skill d", message: "Fixture: refused" }]);
    expect(
      rankSkills([ok("a", { Life: 1 }), ok("c", { Life: 2 })], columns, 1).ranked.map(
        (r) => r.gemId,
      ),
    ).toEqual(["c", "a"]);
  });

  it("shows only columns the ranking measured", () => {
    expect(shownColumns({ stats: ["Life"] }, columns).map((c) => c.label)).toEqual(["Life"]);
  });
});
