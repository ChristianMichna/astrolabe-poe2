import { z } from "zod";

const weight = z.number().finite().nonnegative();

/**
 * Feature groups a similarity is made of. All are read from the release's own data:
 * - `base`: the unique sits on the same base item
 * - `kind`: the gem has the same kind (as the release classifies gems)
 * - `stat`: stat ids on the lines of a unique, the implicits of a base, the levels of a gem
 * - `tag`: tags of a base, of a unique's base, of a gem
 * - `mechanic`: mechanics keys of the release's index (uniques only)
 * - `property`: property ids of a base and its attribute requirements
 * - `level`: closeness of the required level
 */
export const FeatureGroup = z.enum([
  "base",
  "kind",
  "stat",
  "tag",
  "mechanic",
  "property",
  "level",
]);
export type FeatureGroup = z.infer<typeof FeatureGroup>;

const groupWeights = z.partialRecord(FeatureGroup, weight);

/** config/alternatives/similarity.json: weights and limits only, no game values. */
export const AlternativesConfig = z.strictObject({
  $comment: z.string().optional(),
  version: z.string().min(1),
  /** Weight per feature group and entity kind; a group not listed does not count for the kind. */
  groupWeights: z.strictObject({
    uniqueItem: groupWeights,
    baseItem: groupWeights,
    gem: groupWeights,
  }),
  /** Required-level difference at which the level closeness has fallen to one half. */
  levelHalfLife: z.int().positive(),
  /** Matches scoring below are dropped. */
  minScore: z.number().min(0).max(1),
  /**
   * The variant label Path of Building gives the version of a unique that drops in the current
   * game version (as config/review/upgrades.json): of such a unique only the lines of that variant
   * count. A unique without a variant of that name counts with all its lines.
   */
  currentVariantName: z.string().min(1).optional(),
  /**
   * Bases carrying one of these tags are not offered as alternatives (e.g. bases that exist only
   * for a unique item); they still serve as the base of a unique.
   */
  excludedBaseTags: z.array(z.string().min(1)),
  /** At most this many items per evidence reason (rarest first). */
  maxReasonItems: z.int().positive().max(8),
});
export type AlternativesConfig = z.infer<typeof AlternativesConfig>;

export function parseAlternativesConfig(raw: unknown): AlternativesConfig {
  const config = AlternativesConfig.parse(raw);
  for (const [kind, weights] of Object.entries(config.groupWeights)) {
    const total = Object.values(weights).reduce((sum, w) => sum + w, 0);
    if (total <= 0) throw new Error(`alternatives config: no group weight for ${kind}`);
  }
  return config;
}
