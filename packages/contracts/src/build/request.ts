import { z } from "zod";
import { ClassificationId, EntityRef, GemId } from "../common/ids.js";
import { DataReleaseId } from "../common/version.js";
import { ConfigOverrides } from "../calc/rpc.js";
import { MAX_PLAYSTYLE_GOALS, PlaystyleGoalChoice, Priorities } from "./priorities.js";

/** Budget tier id from config (e.g. league start, mid, endgame); tiers are not hard-coded. */
export const BudgetTierId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type BudgetTierId = z.infer<typeof BudgetTierId>;

export const Level3 = z.enum(["low", "medium", "high"]);
export type Level3 = z.infer<typeof Level3>;

/** S0 result: what the player wants. Normalised from the intake form. */
export const BuildRequest = z.object({
  dataReleaseId: DataReleaseId,
  /** Free-text idea as typed by the player; never parsed for numbers. */
  skillIdea: z.string().max(2000),
  /** Main skill if chosen or resolved from the idea (G1: must exist in the release). */
  mainSkillId: GemId.optional(),
  mode: z.object({
    hardcore: z.boolean(),
    ssf: z.boolean(),
  }),
  league: z.string().min(1).optional(),
  budget: z.object({ leveling: BudgetTierId, endgame: BudgetTierId }),
  preferences: z.object({
    /** Play pattern tags from the release (e.g. skill tags); open ids. */
    playstyleTags: z.array(ClassificationId).default([]),
    focus: z.enum(["mapping", "bossing", "allround"]),
    /**
     * Superseded by `priorities` (the intake form no longer asks for it); kept optional so
     * stored requests and eval suites still parse. Read by the planning texts only.
     */
    pace: z.enum(["tanky", "balanced", "fast"]).optional(),
    complexityTolerance: Level3,
    /** Defence layer ids from the release; empty = no preference. */
    defenceLayers: z.array(ClassificationId).default([]),
    /**
     * Slider positions of the target build (config/agents/priorities.json). They set the
     * weights of the tree and gear objectives, so they steer which Path of Building numbers
     * the search raises; they never stand for a number themselves. Empty = configured default.
     */
    priorities: Priorities.default({}),
    /**
     * Playstyle goals the player picked in the guide configurator (contracts 0.53.0), with the
     * brief the planning tasks follow, e.g. for the order of the stat priorities per slot. The
     * form already turned them into `priorities`, `focus` and `complexityTolerance`. Empty = none.
     */
    goals: z
      .array(PlaystyleGoalChoice)
      .max(MAX_PLAYSTYLE_GOALS)
      .refine((g) => new Set(g.map((x) => x.id)).size === g.length, {
        message: "Each goal at most once",
      })
      .default([]),
  }),
  /**
   * The player's changes to the standard calc profiles (enemy, conditions,
   * buffs) as PoB option names. They apply to every number of the run.
   */
  calcOverrides: ConfigOverrides.default({}),
  /** Entities the player does not want (classes, uniques, skills …). */
  exclusions: z.array(EntityRef).default([]),
  notes: z.string().max(2000).optional(),
});
export type BuildRequest = z.infer<typeof BuildRequest>;
