import { z } from "zod";
import { EntityRef } from "../common/ids.js";
import {
  CalcId,
  CalcProfileId,
  DataReleaseId,
  IsoDateTime,
  PobVersion,
} from "../common/version.js";
import { FieldChange } from "../catalog/release.js";

/** Version of the PatchStatus layout; bump with a migration. */
export const PATCH_STATUS_SCHEMA_VERSION = 1;

/**
 * What a new data release did to one entity a guide refers to. An entity the diff
 * does not mention is unaffected and is not listed.
 */
export const PatchImpact = z.enum([
  /** The id is gone in the new release (gate G1 would fail): the guide cannot be kept as is. */
  "removed",
  /** The entity still exists, but fields changed: numbers and choices must be checked again. */
  "changed",
]);
export type PatchImpact = z.infer<typeof PatchImpact>;

export const PatchFinding = z
  .object({
    ref: EntityRef,
    impact: PatchImpact,
    /** JSON pointers into the GuideDocument where the entity is used (at least one). */
    locations: z.array(z.string().startsWith("/")).min(1),
    /**
     * Stages (`ProgressionStage.id`) that use the entity, so the guide can show which stages
     * are affected. Empty where the entity is not tied to a stage.
     */
    stageIds: z.array(z.string().min(1)).default([]),
    /**
     * The changed fields of the entity; only for `changed`. Over a chain of releases `before`
     * is the value in the guide's release and `after` the value in the checked release;
     * fields that end up unchanged are left out.
     */
    fields: z.array(FieldChange).min(1).optional(),
    /**
     * Entities of the new release that may replace a removed one, taken from the catalog and
     * never guessed; only for `removed`, and only if the catalog offers any.
     */
    candidates: z.array(EntityRef).optional(),
  })
  .superRefine((f, ctx) => {
    if (f.impact === "changed" && f.fields === undefined)
      ctx.addIssue({ code: "custom", path: ["fields"], message: "needed for impact changed" });
    if (f.impact === "removed" && f.fields !== undefined)
      ctx.addIssue({ code: "custom", path: ["fields"], message: "not allowed for impact removed" });
    if (f.impact === "changed" && f.candidates !== undefined)
      ctx.addIssue({ code: "custom", path: ["candidates"], message: "only for impact removed" });
  });
export type PatchFinding = z.infer<typeof PatchFinding>;

/**
 * Verdict of the revalidation of one stored guide revision against a newer data
 * release (F-19). Derived from the findings, never set by hand:
 * `broken` if any reference was removed, `needs-recalc` if any changed or any release fact
 * changed, else `unaffected`. If a diff of the chain is missing, there is no PatchStatus: the
 * check fails with an error instead (no silent `unaffected`).
 */
/**
 * Release facts a guide depends on that the CatalogDiff does not cover. A change in one of them
 * means the guide must be recalculated even if no entity changed.
 */
export const ReleaseFactChange = z.enum([
  "pobVersion",
  "maxCharacterLevel",
  "passivePoints",
  "itemSlots",
  "rarities",
  "classifications",
]);
export type ReleaseFactChange = z.infer<typeof ReleaseFactChange>;

export const PatchVerdict = z.enum(["unaffected", "needs-recalc", "broken"]);
export type PatchVerdict = z.infer<typeof PatchVerdict>;

export const PatchStatus = z
  .object({
    schemaVersion: z.literal(PATCH_STATUS_SCHEMA_VERSION),
    guideId: z.uuid(),
    guideRevision: z.int().nonnegative(),
    /** The release the guide was built with (`GuideMetadata.dataReleaseId`). */
    fromReleaseId: DataReleaseId,
    /** The newer release it was checked against. */
    toReleaseId: DataReleaseId,
    /**
     * The releases whose diffs were applied, in order, from `fromReleaseId` to `toReleaseId`
     * (each diff leads from one entry to the next). A removed and re-added entity counts as
     * changed or unchanged by comparing the first and the last release, not as removed.
     */
    chain: z.array(DataReleaseId).min(2),
    /** Release facts that differ between the first and the last release of the chain. */
    factChanges: z.array(ReleaseFactChange).default([]),
    checkedAt: IsoDateTime,
    /** How many distinct entities the guide refers to; shows the check looked at something. */
    checkedReferences: z.int().nonnegative(),
    verdict: PatchVerdict,
    findings: z.array(PatchFinding),
  })
  .superRefine((s, ctx) => {
    if (s.fromReleaseId === s.toReleaseId)
      ctx.addIssue({
        code: "custom",
        path: ["toReleaseId"],
        message: "must differ from fromReleaseId",
      });
    if (s.chain[0] !== s.fromReleaseId || s.chain[s.chain.length - 1] !== s.toReleaseId)
      ctx.addIssue({
        code: "custom",
        path: ["chain"],
        message: "must start at fromReleaseId and end at toReleaseId",
      });
    if (new Set(s.chain).size !== s.chain.length)
      ctx.addIssue({ code: "custom", path: ["chain"], message: "lists a release twice" });
    if (new Set(s.factChanges).size !== s.factChanges.length)
      ctx.addIssue({ code: "custom", path: ["factChanges"], message: "lists a fact twice" });
    const expected: PatchVerdict = s.findings.some((f) => f.impact === "removed")
      ? "broken"
      : s.findings.length > 0 || s.factChanges.length > 0
        ? "needs-recalc"
        : "unaffected";
    if (s.verdict !== expected)
      ctx.addIssue({
        code: "custom",
        path: ["verdict"],
        message: `must be ${expected} for these findings`,
      });
    if (s.findings.length > s.checkedReferences)
      ctx.addIssue({
        code: "custom",
        path: ["findings"],
        message: "more findings than checked references",
      });
    const seen = new Set<string>();
    s.findings.forEach((f, i) => {
      const key = `${f.ref.kind}:${f.ref.id}`;
      if (seen.has(key))
        ctx.addIssue({
          code: "custom",
          path: ["findings", i, "ref"],
          message: "duplicate reference",
        });
      seen.add(key);
    });
  });
export type PatchStatus = z.infer<typeof PatchStatus>;

/**
 * Error codes of `guide.revalidate`. The tool answers with exactly one of these as a tool error
 * (never with a PatchStatus) when the check cannot be made.
 */
export const GuideRevalidateErrorCode = z.enum([
  /** No stored guide with this id. */
  "guide_not_found",
  /** The release is not in the server's data directory. */
  "release_unknown",
  /** The release is the guide's own or older than it. */
  "release_not_newer",
  /** A release of the chain has no diff against its predecessor, or the chain has a gap. */
  "diff_missing",
  /** The stored guide does not match the contract of this version. */
  "guide_invalid",
]);
export type GuideRevalidateErrorCode = z.infer<typeof GuideRevalidateErrorCode>;

/**
 * Result of the automatic check of one stored guide against the data release the app runs with:
 * the verdict, or the error that stopped the check (never a silent "unaffected"). `internal`
 * is an unexpected failure whose details are only in the app log.
 */
export const PatchCheckOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), status: PatchStatus }),
  z.object({
    kind: z.literal("error"),
    code: z.union([GuideRevalidateErrorCode, z.literal("internal")]),
    message: z.string().min(1),
  }),
]);
export type PatchCheckOutcome = z.infer<typeof PatchCheckOutcome>;

/** Version of the GuideRemeasure layout; bump with a migration. */
export const GUIDE_REMEASURE_SCHEMA_VERSION = 1;

/** PoB release tags compare without the leading `v` (`v0.4.0` and `0.4.0` are the same release). */
export function samePobVersion(a: string, b: string): boolean {
  return a.replace(/^v/, "") === b.replace(/^v/, "");
}

/**
 * How one compared stat differs between the stored and the new result. Only the stat name is
 * named: both values stay in the two results, which the measurement references by calc id.
 */
export const StatDrift = z.object({
  /** Path of Building output name; which stats are compared comes from config/calc/remeasure.json. */
  stat: z.string().min(1),
  /**
   * `moved`: both results have the stat and it differs beyond the tolerance. `onlyBefore` /
   * `onlyAfter`: only one of the two results reports the stat.
   */
  kind: z.enum(["moved", "onlyBefore", "onlyAfter"]),
});
export type StatDrift = z.infer<typeof StatDrift>;

const measured = {
  /** `ProgressionStage.key` of the measured stage. */
  stageKey: z.string().min(1),
  calcProfile: CalcProfileId,
};

/**
 * One stored measurement of a stage (one calc profile) calculated again with the current Path of
 * Building. `failed` when the stored result is missing or the new calculation failed: never a
 * silent `unchanged`.
 */
export const StageRemeasure = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("unchanged"),
    ...measured,
    beforeCalcId: CalcId,
    afterCalcId: CalcId,
  }),
  z.object({
    status: z.literal("moved"),
    ...measured,
    beforeCalcId: CalcId,
    afterCalcId: CalcId,
    drifts: z.array(StatDrift).min(1),
  }),
  z.object({
    status: z.literal("failed"),
    ...measured,
    /** The stored result, if the stage had one. */
    beforeCalcId: CalcId.optional(),
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);
export type StageRemeasure = z.infer<typeof StageRemeasure>;

/**
 * Verdict of a re-measurement, derived from the stages: `failed` if any measurement failed (the
 * guide cannot be confirmed), else `outdated` if any moved, else `current`.
 */
export const RemeasureVerdict = z.enum(["current", "outdated", "failed"]);
export type RemeasureVerdict = z.infer<typeof RemeasureVerdict>;

/** What counted as "moved": the settings of config/calc/remeasure.json the check ran with. */
export const RemeasureSettings = z.object({
  version: z.string().min(1),
  compareStats: z.array(z.string().min(1)).min(1),
  /** A stat moved when `|after - before| > max(absolute, relative * |before|)`. */
  tolerance: z.object({
    relative: z.number().nonnegative(),
    absolute: z.number().nonnegative(),
  }),
});
export type RemeasureSettings = z.infer<typeof RemeasureSettings>;

/**
 * The stored measurements of a guide calculated again after the Path of Building version changed
 * (F-19). The old results stay as they are; the new ones are stored and referenced by calc id.
 */
export const GuideRemeasure = z
  .object({
    schemaVersion: z.literal(GUIDE_REMEASURE_SCHEMA_VERSION),
    guideId: z.uuid(),
    guideRevision: z.int().nonnegative(),
    /** The version the guide was measured with (`GuideMetadata.pobVersion`). */
    fromPobVersion: PobVersion,
    /** The version the app measures with now. */
    toPobVersion: PobVersion,
    checkedAt: IsoDateTime,
    settings: RemeasureSettings,
    verdict: RemeasureVerdict,
    stages: z.array(StageRemeasure).min(1),
  })
  .superRefine((r, ctx) => {
    if (samePobVersion(r.fromPobVersion, r.toPobVersion))
      ctx.addIssue({
        code: "custom",
        path: ["toPobVersion"],
        message: "must differ from fromPobVersion",
      });
    const expected: RemeasureVerdict = r.stages.some((s) => s.status === "failed")
      ? "failed"
      : r.stages.some((s) => s.status === "moved")
        ? "outdated"
        : "current";
    if (r.verdict !== expected)
      ctx.addIssue({
        code: "custom",
        path: ["verdict"],
        message: `must be ${expected} for these stages`,
      });
    const seen = new Set<string>();
    r.stages.forEach((s, i) => {
      const key = `${s.stageKey}\u0000${s.calcProfile}`;
      if (seen.has(key))
        ctx.addIssue({
          code: "custom",
          path: ["stages", i],
          message: "stage and calc profile listed twice",
        });
      seen.add(key);
    });
  });
export type GuideRemeasure = z.infer<typeof GuideRemeasure>;

/** Why a guide could not be re-measured at all. */
export const GuideRemeasureErrorCode = z.enum([
  /** No stored guide with this id. */
  "guide_not_found",
  /** The stored guide does not match the contract of this version. */
  "guide_invalid",
  /** The app has no Path of Building that fits its data release (catalog-only mode). */
  "calc_unavailable",
  /** No stage of the guide has a stored measurement to compare with. */
  "no_measurements",
]);
export type GuideRemeasureErrorCode = z.infer<typeof GuideRemeasureErrorCode>;

/**
 * Result of the re-measurement of one guide, or the error that stopped it (`internal`: details
 * only in the app log). An error names what was attempted (PoB version, settings version and,
 * if the guide could be read, its revision), so the app tries again only when one of them changes
 * or the player asks for a new check; a result names the same in `status`. Only an `internal`
 * error for a damaged stored row lacks the attempt; it is tried again on the next check.
 */
export const RemeasureOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), status: GuideRemeasure }),
  z
    .object({
      kind: z.literal("error"),
      code: z.union([GuideRemeasureErrorCode, z.literal("internal")]),
      message: z.string().min(1),
      /** The version the app tried to measure with. */
      pobVersion: PobVersion.optional(),
      /** `RemeasureSettings.version` of the attempt. */
      settingsVersion: z.string().min(1).optional(),
      /** The revision of the stored guide; absent when the guide could not be read. */
      guideRevision: z.int().nonnegative().optional(),
    })
    .refine(
      (e) =>
        e.code === "internal" || (e.pobVersion !== undefined && e.settingsVersion !== undefined),
      { message: "an error names the attempted PoB and settings version", path: ["pobVersion"] },
    ),
]);
export type RemeasureOutcome = z.infer<typeof RemeasureOutcome>;

export const GuidePatchCheck = z
  .object({
    guideId: z.uuid(),
    /**
     * The check of the catalog references against the release. Since 0.33.0 absent when the
     * guide was built with this release and only the Path of Building version changed.
     */
    outcome: PatchCheckOutcome.optional(),
    /**
     * Since 0.33.0: the stored numbers measured again, present when the guide was measured with
     * another Path of Building version than the app runs with. Absent: same version (or a check
     * stored before 0.33.0).
     */
    remeasure: RemeasureOutcome.optional(),
    checkedAt: IsoDateTime,
  })
  .refine((c) => c.outcome !== undefined || c.remeasure !== undefined, {
    message: "a check holds the catalog check, the re-measurement or both",
    path: ["outcome"],
  });
export type GuidePatchCheck = z.infer<typeof GuidePatchCheck>;

/**
 * Answer of the local server's `GET /api/guides/patch-status`: the state of the automatic
 * check after a new data release. `enabled: false` means the server cannot check at all (no
 * releases directory), so an empty `guides` list then says "not checked", not "all fine".
 */
export const GuidePatchStatusView = z.object({
  enabled: z.boolean(),
  /** The release the guides are checked against (the one the server runs with). */
  releaseId: DataReleaseId,
  running: z.boolean(),
  /** Set when the last sweep itself stopped early (not a single guide). */
  error: z.string().min(1).optional(),
  guides: z.array(GuidePatchCheck),
});
export type GuidePatchStatusView = z.infer<typeof GuidePatchStatusView>;

/**
 * MCP tool of F-19. Only ids go in: the server looks the guide up in its own store and the
 * releases in its own data directory, so no path ever comes from a client.
 */
export const GuideTools = {
  "guide.revalidate": {
    description:
      "Checks a stored guide against a newer data release: which catalog references were removed or changed, which stages they affect, and whether the guide needs a recalculation. The newest stored revision of the guide is checked (`PatchStatus.guideRevision` says which). Never answers 'unaffected' when the check cannot be made; it fails with one of GuideRevalidateErrorCode instead.",
    input: z.object({
      guideId: z.uuid(),
      /** A release newer than the one the guide was built with; the server rejects any other with `release_not_newer`. */
      toReleaseId: DataReleaseId,
    }),
    output: PatchStatus,
  },
} as const;
export type GuideToolName = keyof typeof GuideTools;
