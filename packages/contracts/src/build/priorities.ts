import { z } from "zod";

/** Id of a priority slider from config (e.g. damage, survivability); sliders are not hard-coded. */
export const PriorityId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type PriorityId = z.infer<typeof PriorityId>;

/** Lowest and highest slider position. */
export const PRIORITY_MIN = 0;
export const PRIORITY_MAX = 100;

/**
 * Slider position: how much the player cares about this priority relative to the others.
 * Only the ratios between sliders count; all at the same position weigh them equally.
 */
export const PriorityValue = z.int().min(PRIORITY_MIN).max(PRIORITY_MAX);
export type PriorityValue = z.infer<typeof PriorityValue>;

/**
 * The player's slider positions by slider id. Empty = the configured default objective.
 * When given, at least one slider is above zero (an objective weighing nothing chooses nothing).
 */
export const Priorities = z
  .record(PriorityId, PriorityValue)
  .refine((p) => Object.keys(p).length === 0 || Object.values(p).some((v) => v > PRIORITY_MIN), {
    message: "At least one priority must be above zero",
  });
export type Priorities = z.infer<typeof Priorities>;

/**
 * One slider of the intake form. It weighs Path of Building outputs only: what PoB cannot
 * measure cannot be a slider. `metrics` maps a PoB output name to its weight at the slider's
 * highest position; the planner scales it by the position.
 */
export const PrioritySlider = z.object({
  id: PriorityId,
  /** UI label (English). */
  label: z.string().min(1).max(60),
  /** One sentence on what the slider steers, shown under it (English, no numbers). */
  description: z.string().min(1).max(300),
  metrics: z
    .record(z.string().min(1), z.number().positive())
    .refine((m) => Object.keys(m).length > 0, { message: "A slider weighs at least one metric" }),
  /** Position the form starts at. */
  default: PriorityValue,
});
export type PrioritySlider = z.infer<typeof PrioritySlider>;

/** Most playstyle goals one request picks (the form offers them as toggles, contracts 0.53.0). */
export const MAX_PLAYSTYLE_GOALS = 3;

/**
 * A playstyle goal of the guide configurator (e.g. bossing, map clearing, few buttons): one click
 * that sets the sliders, the focus and the complexity of the form and gives the planning tasks a
 * short brief. The brief is English, names no game entity and carries no number: entities come from
 * the catalog, numbers from Path of Building.
 */
export const PlaystyleGoal = z.object({
  id: PriorityId,
  /** Toggle label (English). */
  label: z.string().min(1).max(40),
  /** One sentence under the toggle (English, no numbers). */
  description: z.string().min(1).max(200),
  /** What the planning tasks weigh for this goal, incl. the order of the stat priorities per slot. */
  brief: z.string().min(1).max(600),
  /** Slider positions this goal stands for; goals picked together are averaged. Empty = none. */
  priorities: z.record(PriorityId, PriorityValue).default({}),
  focus: z.enum(["mapping", "bossing", "allround"]).optional(),
  complexityTolerance: z.enum(["low", "medium", "high"]).optional(),
});
export type PlaystyleGoal = z.infer<typeof PlaystyleGoal>;

/**
 * A goal as the request records it: id, label and brief as the player saw them, so a stored run
 * keeps its meaning when config/agents/priorities.json changes later (runs are not rewritten).
 */
export const PlaystyleGoalChoice = PlaystyleGoal.pick({ id: true, label: true, brief: true });
export type PlaystyleGoalChoice = z.infer<typeof PlaystyleGoalChoice>;

/** config/agents/priorities.json: the sliders of the target build, versioned. */
export const PriorityConfig = z
  .object({
    version: z.string().min(1),
    sliders: z.array(PrioritySlider).min(1),
    /** Playstyle goals of the guide configurator (since 0.53.0); empty = the form shows none. */
    goals: z.array(PlaystyleGoal).default([]),
  })
  .refine((c) => new Set(c.sliders.map((s) => s.id)).size === c.sliders.length, {
    message: "Slider ids must be unique",
    path: ["sliders"],
  })
  .refine((c) => c.sliders.some((s) => s.default > PRIORITY_MIN), {
    message: "At least one slider must start above zero",
    path: ["sliders"],
  })
  .refine((c) => new Set(c.goals.map((g) => g.id)).size === c.goals.length, {
    message: "Goal ids must be unique",
    path: ["goals"],
  })
  .refine(
    (c) =>
      c.goals.every((g) =>
        Object.keys(g.priorities).every((id) => c.sliders.some((s) => s.id === id)),
      ),
    { message: "A goal sets a slider the config does not have", path: ["goals"] },
  );
export type PriorityConfig = z.infer<typeof PriorityConfig>;
