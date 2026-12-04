import { readFile } from "node:fs/promises";
import { z } from "zod";
import { CalcProfileId } from "@astrolabe/contracts/common";
import { ReviewGuard } from "@astrolabe/contracts/calc";

/** config/review/upgrades.json: the settings of the build review's upgrade paths (F-18). */
export const UpgradeReviewConfig = z
  .object({
    calcProfile: CalcProfileId,
    weights: z
      .record(z.string().min(1), z.number().positive())
      .refine((w) => Object.keys(w).length > 0, "at least one weight"),
    guards: z.array(ReviewGuard),
    /** PoB's label of the variant that drops in the current game version; absent = no variant is measured. */
    currentVariantName: z.string().min(1).optional(),
    maxCandidates: z.int().positive(),
    /** Candidates per calc.itemPower request: the step of the progress and of a cancel. */
    screenChunk: z.int().positive(),
    maxMeasured: z.int().positive(),
    maxPathSteps: z.int().positive(),
    /** The respec plan stops after this many steps (F-18). */
    respecMaxSteps: z.int().positive(),
    minPriceAmount: z.number().nonnegative().optional(),
    minConfidence: z.enum(["low", "medium", "high"]).optional(),
  })
  .strip();
export type UpgradeReviewConfig = z.infer<typeof UpgradeReviewConfig>;

/** Reads config/review/upgrades.json; throws with the path as context. */
export async function loadUpgradeReviewConfig(path: string): Promise<UpgradeReviewConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read upgrade review config ${path}`, { cause: error });
  }
  const parsed = UpgradeReviewConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid upgrade review config ${path}: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
