import { MechanicNamespace, MechanicsEntityKind, SynergyRelation } from "@astrolabe/contracts";
import { z } from "zod";

const weight = z.number().finite().nonnegative();

/** config/synergy/candidates.json: ranking weights, limits and namespace grouping, no game values. */
export const SynergyConfig = z
  .strictObject({
    $comment: z.string().optional(),
    version: z.string().min(1),
    /** Weight per relation; every relation must be listed (a missing one is an error, not 0). */
    relationWeights: z.record(SynergyRelation, weight),
    confidenceWeights: z.strictObject({ high: weight, low: weight }),
    /** `unknown`: a research candidate whose support is not known before measuring. */
    supportWeights: z.strictObject({
      full: weight,
      partial: weight,
      none: weight,
      unknown: weight,
    }),
    /** Key rarity used for a candidate without keys (`noted`). */
    keylessRarity: weight,
    /** Factor for a candidate with a member the build already has. */
    inBuildBonus: z.number().finite().positive(),
    /** Candidates scoring below are dropped. */
    minScore: weight,
    /**
     * A key with more providers (or consumers) for one relation is common, not a niche: its links
     * are skipped and reported, never silently cut.
     */
    maxProvidersPerKey: z.int().positive(),
    maxConsumersPerKey: z.int().positive(),
    /** At most this many candidates per derivation; more are reported as truncated. */
    maxCandidates: z.int().positive(),
    /** Namespaces whose `grants` → `requires`/`scalesWith` links are `enables` candidates. */
    enablesNamespaces: z.array(MechanicNamespace).min(1),
    /** `requires` facets in these namespaces restrict a line to builds that satisfy the key. */
    buildRestrictionNamespaces: z.array(MechanicNamespace),
    /**
     * Pairs of namespaces whose keys with the same name are linked (low confidence), e.g. a
     * modifier name and an output stat of the same name.
     */
    equivalentNamespaces: z.array(z.tuple([MechanicNamespace, MechanicNamespace])),
    /**
     * Order in which one pair of entities keeps a relation when several link it through the same
     * keys (strongest first); every pair relation must be listed.
     */
    relationPriority: z.array(SynergyRelation).min(1),
    /** Entity kinds that may provide a `scales` candidate (affix mods are too common to). */
    scalesProviderKinds: z.array(MechanicsEntityKind).min(1),
  })
  .superRefine((c, ctx) => {
    for (const relation of SynergyRelation.options) {
      if (relation === "noted") continue;
      if (!c.relationPriority.includes(relation)) {
        ctx.addIssue({
          code: "custom",
          path: ["relationPriority"],
          message: `missing ${relation}`,
        });
      }
    }
    if (new Set(c.relationPriority).size !== c.relationPriority.length) {
      ctx.addIssue({ code: "custom", path: ["relationPriority"], message: "duplicate relation" });
    }
    c.equivalentNamespaces.forEach(([a, b], i) => {
      if (a === b) {
        ctx.addIssue({
          code: "custom",
          path: ["equivalentNamespaces", i],
          message: "a namespace is not equivalent to itself",
        });
      }
    });
  });
export type SynergyConfig = z.infer<typeof SynergyConfig>;

export function parseSynergyConfig(raw: unknown): SynergyConfig {
  return SynergyConfig.parse(raw);
}
