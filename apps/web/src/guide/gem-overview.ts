import type { ProgressionStage } from "@astrolabe/contracts/build";

type Skill = ProgressionStage["state"]["skills"][number];

/** The setup of one skill on one stage, with what is new against the stage before. */
export interface GemOverviewCell {
  readonly stageKey: string;
  readonly gemId: string;
  /** The skill joins the bar or its gem is swapped on this stage (never on the first stage). */
  readonly newGem: boolean;
  /**
   * Supports in socket order. A support is new only on a skill that was on the bar the stage before:
   * a skill that joins or comes back is marked as a whole (`newGem`), not support by support.
   */
  readonly supports: readonly { readonly gemId: string; readonly isNew: boolean }[];
}

/** One skill of the build (by its stable key) across every stage, `undefined` where it is not on the bar. */
export interface GemOverviewRow {
  readonly key: string;
  readonly role: Skill["role"];
  /** The skill gem of the last stage that has the skill: the one the row is named after. */
  readonly gemId: string;
  readonly cells: readonly (GemOverviewCell | undefined)[];
}

/** How the guide names a skill's role on stage cards and in the gem overview. */
export const ROLE_LABEL: Record<Skill["role"], string> = {
  main: "Main skill",
  secondary: "Secondary skill",
  buff: "Buff",
  movement: "Movement",
  utility: "Utility",
  minion: "Minion",
};

/** Main skill first, then damage, buffs, utility and movement; stage cards use the same order. */
export const ROLE_ORDER: Record<Skill["role"], number> = {
  main: 0,
  minion: 1,
  secondary: 2,
  buff: 3,
  utility: 4,
  movement: 5,
};

/**
 * Every skill of the guide across its stages, for the gem overview: one row per skill key, one
 * cell per stage in the given order. Rows of skills the endgame keeps come before campaign-only
 * ones of the same role; within that, the order in which the skills first appear.
 */
export function gemOverview(stages: readonly ProgressionStage[]): GemOverviewRow[] {
  const keys: string[] = [];
  for (const stage of stages) {
    for (const s of stage.state.skills) if (!keys.includes(s.key)) keys.push(s.key);
  }
  const last = stages[stages.length - 1];
  const rows = keys.map((key): GemOverviewRow => {
    let before: Skill | undefined;
    let role: Skill["role"] = "utility";
    let gemId = "";
    const cells = stages.map((stage, i): GemOverviewCell | undefined => {
      const skill = stage.state.skills.find((s) => s.key === key);
      const prev = before;
      before = skill;
      if (skill === undefined) return undefined;
      role = skill.role;
      gemId = skill.gem.gemId;
      const oldSupports = new Set(prev?.supports.map((g) => g.gemId) ?? []);
      return {
        stageKey: stage.key,
        gemId: skill.gem.gemId,
        // Everything is new on the first stage, so nothing is marked there.
        newGem: i > 0 && (prev === undefined || prev.gem.gemId !== skill.gem.gemId),
        supports: skill.supports.map((g) => ({
          gemId: g.gemId,
          isNew: prev !== undefined && !oldSupports.has(g.gemId),
        })),
      };
    });
    return { key, role, gemId, cells };
  });
  const kept = (row: GemOverviewRow) =>
    last?.state.skills.some((s) => s.key === row.key) === true ? 0 : 1;
  return rows
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        ROLE_ORDER[a.row.role] - ROLE_ORDER[b.row.role] || kept(a.row) - kept(b.row) || a.i - b.i,
    )
    .map((x) => x.row);
}
