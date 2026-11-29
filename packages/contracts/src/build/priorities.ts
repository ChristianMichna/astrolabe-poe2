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

/** config/agents/priorities.json: the sliders of the target build, versioned. */
export const PriorityConfig = z
  .object({
    version: z.string().min(1),
    sliders: z.array(PrioritySlider).min(1),
  })
  .refine((c) => new Set(c.sliders.map((s) => s.id)).size === c.sliders.length, {
    message: "Slider ids must be unique",
    path: ["sliders"],
  })
  .refine((c) => c.sliders.some((s) => s.default > PRIORITY_MIN), {
    message: "At least one slider must start above zero",
    path: ["sliders"],
  });
export type PriorityConfig = z.infer<typeof PriorityConfig>;
