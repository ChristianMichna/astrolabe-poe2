import { z } from "zod";
import { CharacterClassId, AscendancyId, PassiveNodeId } from "../common/ids.js";
import { CalcProfileId, DataReleaseId, PobVersion } from "../common/version.js";
import { POB_IMPORT_MAX_CODE_CHARS } from "./pob-import.js";
import { CalcResult } from "./result.js";

/*
 * The respec plan (contracts 0.63.0): a character the player pasted as Path of Building code,
 * moved step by step to the passive tree of a guide stage (the stage's own PoB code). Each step
 * gives up some passives and takes others; Path of Building calculates the tree after every step,
 * so the gain of a step is measured, never estimated. Only the main tree is planned: class and
 * ascendancy stay the character's, and gear, gems and the level stay as pasted.
 */

/** Most unspent passive points the request may state. */
export const RESPEC_PLAN_MAX_UNSPENT = 200;

/** Body of POST /api/respec-plan. The answer is a `RespecPlanJob`. */
export const RespecPlanRequest = z.object({
  /** The character as Path of Building code. */
  code: z.string().trim().min(1).max(POB_IMPORT_MAX_CODE_CHARS),
  /** The build whose tree is the goal: the PoB code of a guide stage. */
  targetCode: z.string().trim().min(1).max(POB_IMPORT_MAX_CODE_CHARS),
  /** Passive points the character has not spent; they pay for steps before any refund does. */
  unspentPoints: z.int().min(0).max(RESPEC_PLAN_MAX_UNSPENT).default(0),
});
export type RespecPlanRequest = z.infer<typeof RespecPlanRequest>;

/** One step: the passives given up and the ones taken, and the build with the tree after it. */
export const RespecPlanStep = z
  .object({
    /** Passives of the main tree to unallocate, the leaves of the tree first. */
    remove: z.array(PassiveNodeId),
    /** Passives of the main tree to allocate, in the order that connects them. */
    add: z.array(PassiveNodeId),
    /** Points the player has left after the step (unspent plus refunded, minus spent). */
    pointsLeft: z.int().nonnegative(),
    /** Path of Building's calculation of the character with the tree after this step. */
    result: CalcResult,
    /**
     * Change of the weighted outputs by this step, in shares of the character as pasted (each
     * output divided by the pasted build's own, times the plan's weight, summed): 0.05 is 5 % of
     * the pasted build. Derived from the calculations; negative when the step costs.
     */
    gain: z.number(),
  })
  .refine((s) => s.remove.length + s.add.length > 0, "a step changes the tree");
export type RespecPlanStep = z.infer<typeof RespecPlanStep>;

/** What the plan could not reach, with why. Nothing is dropped silently. */
export const RespecPlanRemaining = z.object({
  remove: z.array(PassiveNodeId),
  add: z.array(PassiveNodeId),
  /** In the player's words: not enough points, no order that keeps the tree connected, step limit. */
  reason: z.string().min(1),
});
export type RespecPlanRemaining = z.infer<typeof RespecPlanRemaining>;

/** The finished plan (`RespecPlanJob` when `done`). */
export const RespecPlanView = z
  .object({
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    calcProfile: CalcProfileId,
    /** PoB outputs the steps are weighed by, with their weights (config/review/upgrades.json). */
    weights: z.record(z.string().min(1), z.number().positive()),
    character: z.object({
      classId: CharacterClassId,
      ascendancyId: AscendancyId.optional(),
      level: z.int().positive(),
    }),
    unspentPoints: z.int().nonnegative(),
    /** Notices PoB gave while loading the two builds (unknown items, removed passives …). */
    loadWarnings: z.array(z.string()),
    /** The character as pasted. */
    start: CalcResult,
    /** The character with the guide stage's tree: where the plan leads, and what is measured there. */
    goal: CalcResult,
    /** The passives the goal tree has and the character lacks, and the other way round. */
    differs: z.object({ add: z.array(PassiveNodeId), remove: z.array(PassiveNodeId) }),
    steps: z.array(RespecPlanStep),
    /** Set when the steps do not reach the goal. */
    remaining: RespecPlanRemaining.optional(),
    /** Things the plan leaves as they are (e.g. the guide's ascendancy points). */
    notes: z.array(z.string().min(1)),
  })
  .superRefine((view, ctx) => {
    const reached = view.remaining === undefined;
    const moved = new Set<string>();
    for (const [i, step] of view.steps.entries()) {
      for (const id of [...step.remove, ...step.add]) {
        if (moved.has(`${String(i)}:${id}`)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", i],
            message: `passive ${id} is in the step twice`,
          });
        }
        moved.add(`${String(i)}:${id}`);
      }
    }
    if (
      reached &&
      view.differs.add.length + view.differs.remove.length > 0 &&
      view.steps.length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "a plan that reaches the goal has steps when the trees differ",
      });
    }
  });
export type RespecPlanView = z.infer<typeof RespecPlanView>;

/** Id of a respec plan job of the local server. */
export const RespecPlanJobId = z.string().regex(/^respec-[A-Za-z0-9-]{1,80}$/);
export type RespecPlanJobId = z.infer<typeof RespecPlanJobId>;

/** Error code of a job that a newer plan replaced. */
export const RESPEC_PLAN_CANCELLED = "cancelled";

/** The state of a plan job (POST answers it, GET /api/respec-plan/:jobId polls it). */
export const RespecPlanJob = z.discriminatedUnion("status", [
  z
    .object({
      jobId: RespecPlanJobId,
      status: z.literal("running"),
      /**
       * `load` the two builds, `plan` the candidate steps measured so far (the count only grows,
       * so `done` equals `total`), `measure` the full calculation of each kept step.
       */
      phase: z.enum(["load", "plan", "measure"]),
      done: z.int().nonnegative(),
      total: z.int().nonnegative(),
    })
    .refine((j) => j.done <= j.total, "done ≤ total"),
  z.object({ jobId: RespecPlanJobId, status: z.literal("done"), view: RespecPlanView }),
  z.object({
    jobId: RespecPlanJobId,
    status: z.literal("failed"),
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);
export type RespecPlanJob = z.infer<typeof RespecPlanJob>;
