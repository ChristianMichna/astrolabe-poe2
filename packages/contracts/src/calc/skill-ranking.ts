import { z } from "zod";
import { BaseItemId, CharacterClassId, GemId } from "../common/ids.js";
import { PobSource } from "../common/sourced.js";
import { CalcProfileId, DataReleaseId, IsoDateTime, PobVersion } from "../common/version.js";
import { StatMap } from "./result.js";

/*
 * Skill ranking of a class (contracts 0.62.0): every main skill of the data release measured by
 * Path of Building on the S3 skeleton without passives (the class at the skeleton's level, the
 * skill alone at its highest usable gem level, the placeholder weapon the skeleton would wear).
 * A start for players without a skill idea; nothing is estimated, and no AI runs. The page sorts
 * the entries by a stat; a skill PoB could not measure is listed with its reason, never as 0.
 */

/** Body of POST /api/skill-ranking. The answer is a `SkillRankingJob`. */
export const SkillRankingRequest = z.object({
  /**
   * The class. No ascendancy: the skeleton has no passives, so an ascendancy would change no
   * number (a ranking with tree and ascendancy is a later contract).
   */
  classId: CharacterClassId,
  /** Measure again although a stored ranking of the same PoB, data release and settings exists. */
  remeasure: z.boolean().optional(),
});
export type SkillRankingRequest = z.infer<typeof SkillRankingRequest>;

/** Answer of GET /api/skill-ranking/classes: the classes a ranking can be started for. */
export const SkillRankingClasses = z.object({
  dataReleaseId: DataReleaseId,
  classes: z.array(z.object({ id: CharacterClassId, name: z.string().min(1) })),
});
export type SkillRankingClasses = z.infer<typeof SkillRankingClasses>;

/** One skill as Path of Building measured it on the skeleton. */
export const SkillRankingEntry = z.object({
  gemId: GemId,
  /** The gem's name in the data release. */
  name: z.string().min(1),
  /** The gem's kind in the data release (one of the ranked kinds). */
  kind: z.string().min(1),
  outcome: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ok"),
      /**
       * The gem level the skeleton used: the highest the character level allows, lowered while
       * PoB measured unmet attribute requirements (a gap that stays is left as PoB reports it).
       */
      gemLevel: z.int().positive(),
      /** The placeholder weapon the skeleton wore; absent = none (it measured best without). */
      weaponBaseId: BaseItemId.optional(),
      /** The ranked stats PoB reported; a stat PoB did not report is left out. */
      stats: StatMap,
      source: PobSource,
    }),
    z.object({ status: z.literal("failed"), message: z.string().min(1).max(2000) }),
  ]),
});
export type SkillRankingEntry = z.infer<typeof SkillRankingEntry>;

/** The finished ranking (`SkillRankingJob` when `done`). */
export const SkillRankingView = z
  .object({
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    classId: CharacterClassId,
    calcProfile: CalcProfileId,
    /** When PoB measured it (a stored ranking is answered again until PoB, data or settings change). */
    measuredAt: IsoDateTime,
    /** Character level of the skeleton. */
    level: z.int().positive(),
    /** The stats measured per skill (config), in the order the page offers them for sorting. */
    stats: z.array(z.string().min(1)).min(1),
    entries: z.array(SkillRankingEntry),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.entries.forEach((e, i) => {
      if (seen.has(e.gemId)) {
        ctx.addIssue({ code: "custom", path: ["entries", i], message: "skill listed twice" });
      }
      seen.add(e.gemId);
      if (e.outcome.status !== "ok") return;
      const { source } = e.outcome;
      if (
        source.pobVersion !== v.pobVersion ||
        source.dataReleaseId !== v.dataReleaseId ||
        source.calcProfile !== v.calcProfile
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "outcome", "source"],
          message: "measured with the ranking's PoB version, data release and calc profile",
        });
      }
    });
  });
export type SkillRankingView = z.infer<typeof SkillRankingView>;

export const SkillRankingJobId = z
  .string()
  .regex(/^ranking-[A-Za-z0-9-]{1,80}$/, "expected a skill ranking job id");

/** The state of a ranking job (POST answers it, GET /api/skill-ranking/:jobId polls it). */
export const SkillRankingJob = z.discriminatedUnion("status", [
  z
    .object({
      jobId: SkillRankingJobId,
      status: z.literal("running"),
      done: z.int().nonnegative(),
      total: z.int().nonnegative(),
    })
    .refine((j) => j.done <= j.total, "done ≤ total"),
  z.object({ jobId: SkillRankingJobId, status: z.literal("done"), view: SkillRankingView }),
  z.object({
    jobId: SkillRankingJobId,
    status: z.literal("failed"),
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);
export type SkillRankingJob = z.infer<typeof SkillRankingJob>;
