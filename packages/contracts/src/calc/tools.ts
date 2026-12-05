import { z } from "zod";
import { CalcId, CalcProfileId, DataReleaseId, PobVersion } from "../common/version.js";
import { BuildState } from "../build/state.js";
import { Finding } from "../build/findings.js";
import { RunId } from "../forge/tools.js";
import { StatMap, UnsupportedMod } from "./result.js";

/*
 * MCP tool calc.evaluate (exposed to Claude as calc_evaluate): Claude asks the local engine to
 * calculate a build state. The answer carries the engine's numbers only together with their
 * calcId, PoB version and data release, so Claude references them (calcRef) and never types them.
 */

/**
 * Engine that produced a calculated result: the PoB worker pool or calc-fake (fantasy values,
 * tests and PoC only). Catalog-only mode never yields a result; calc_evaluate fails there.
 */
export const CalcEvaluateEngine = z.enum(["pob", "fake"]);
export type CalcEvaluateEngine = z.infer<typeof CalcEvaluateEngine>;

/** One line the engine does not calculate, its sources as one readable phrase with catalog names. */
export const UnsupportedModFrom = z.object({
  line: z.string().min(1),
  /** E.g. "the item in Helmet and the passive <name>", worded like the G2 finding. */
  from: z.string().min(1),
});
export type UnsupportedModFrom = z.infer<typeof UnsupportedModFrom>;

/** Calculated profile: the fields of the stored `CalcResult` Claude may reference. */
export const CalcEvaluateOk = z
  .object({
    profile: CalcProfileId,
    status: z.literal("ok"),
    /** Id of the stored `CalcResult`; the value of every calcRef to these stats. */
    calcId: CalcId,
    engine: CalcEvaluateEngine,
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    /** `CalcResult.stats` of `calcId`: engine numbers, referenced by stat name, never retyped. */
    stats: StatMap,
    warnings: z.array(z.string()),
    unsupportedMods: z.array(z.string()),
    /** `CalcResult.unsupportedModSources`; absent when the engine recorded no sources. */
    unsupportedModSources: z.array(UnsupportedMod).optional(),
    /** Same lines and order as `unsupportedModSources`; present exactly when it is. */
    unsupportedModsFrom: z.array(UnsupportedModFrom).optional(),
  })
  .superRefine((r, ctx) => {
    const sources = r.unsupportedModSources;
    const from = r.unsupportedModsFrom;
    if ((sources === undefined) !== (from === undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "unsupportedModsFrom is present exactly when unsupportedModSources is",
        path: ["unsupportedModsFrom"],
      });
      return;
    }
    if (sources === undefined || from === undefined) return;
    const lines = sources.map((m) => m.line);
    const listed = new Set(r.unsupportedMods);
    if (
      new Set(lines).size !== lines.length ||
      lines.length !== listed.size ||
      !lines.every((l) => listed.has(l))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "unsupportedModSources must hold each line of unsupportedMods exactly once",
        path: ["unsupportedModSources"],
      });
    }
    if (from.length !== lines.length || from.some((f, i) => f.line !== lines[i])) {
      ctx.addIssue({
        code: "custom",
        message: "unsupportedModsFrom must name the lines of unsupportedModSources in their order",
        path: ["unsupportedModsFrom"],
      });
    }
  });
export type CalcEvaluateOk = z.infer<typeof CalcEvaluateOk>;

/** Profile the engine could not calculate: an explicit error, never zeros or an empty result. */
export const CalcEvaluateFailed = z.object({
  profile: CalcProfileId,
  status: z.literal("failed"),
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});
export type CalcEvaluateFailed = z.infer<typeof CalcEvaluateFailed>;

export const CalcEvaluateProfileResult = z.discriminatedUnion("status", [
  CalcEvaluateOk,
  CalcEvaluateFailed,
]);
export type CalcEvaluateProfileResult = z.infer<typeof CalcEvaluateProfileResult>;

/**
 * Answer of calc.evaluate: `rejected` when the state names entities missing from the catalog
 * (G1 findings, nothing calculated), otherwise `calculated` with one entry per calc profile.
 */
export const CalcEvaluateOutput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("rejected"), findings: z.array(Finding).min(1) }),
  z.object({
    status: z.literal("calculated"),
    results: z
      .array(CalcEvaluateProfileResult)
      .min(1)
      .refine((rs) => new Set(rs.map((r) => r.profile)).size === rs.length, {
        message: "each calc profile appears once",
      }),
  }),
]);
export type CalcEvaluateOutput = z.infer<typeof CalcEvaluateOutput>;

export const CalcTools = {
  "calc.evaluate": {
    description:
      "Calculate a build state with the engine and return stats per calc profile. Use the returned calcId and stat names as calc references. Pass the runId so the calculation uses the player's calc settings of that run; results without it cannot be referenced in a run's text. Lines in unsupportedMods are not calculated by the engine; unsupportedModSources names the item slot or passive node carrying each, and unsupportedModsFrom says the same per line with catalog names (a jewel in the passive tree by its socket). Do not rely on them, do not give them numbers, and prefer choices that avoid them. Pass mainSkill (a skill setup key) to measure that setup as the main skill, e.g. a boss or secondary damage skill; without it the stats describe the build's main skill. Costs engine time; compare a few variants, not dozens.",
    input: z.object({
      state: BuildState,
      runId: RunId.optional(),
      /**
       * Key of the skill setup to measure as the main skill (`SkillSetup.key`). Absent: the
       * build's main skill. Measures a secondary setup such as a boss skill, whose damage the main
       * skill's stats never show.
       */
      mainSkill: z.string().min(1).max(64).optional(),
    }),
    output: CalcEvaluateOutput,
  },
} as const;

export type CalcToolName = keyof typeof CalcTools;
