import { MechanicNamespace, MechanicsEntityKind, SynergyRelation } from "@astrolabe/contracts";
import { z } from "zod";

const weight = z.number().finite().nonnegative();

/** config/synergy/candidates.json: ranking weights, limits and namespace grouping, no game values. */
export const SynergyConfig = z
  .object({
    $comment: z.string().optional(),
    version: z.string().min(1),
    /** Weight per relation; every relation must be listed (a missing one is an error, not 0). */
    relationWeights: z.record(SynergyRelation, weight),
    confidenceWeights: z.object({ high: weight, low: weight }),
    supportWeights: z.object({ full: weight, partial: weight, none: weight }),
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
    /** Entity kinds that may provide a `scales` candidate (affix mods are too common to). */
    scalesProviderKinds: z.array(MechanicsEntityKind).min(1),
  })
  .superRefine((c, ctx) => {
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
