import { readFile } from "node:fs/promises";
import { z } from "zod";
import { CalcProfileId } from "@astrolabe/contracts/common";

/**
 * Claude Desktop cancels MCP calls after about 60 s; a long-poll must end well
 * before that (see apps/server/README.md, "Lange Schleifen").
 */
export const MAX_LONG_POLL_SECONDS = 45;

/** Settings of the proof-of-concept pipeline (config/forge/forge.json → pipelines.poc). */
export const PocPipelineConfig = z.object({
  candidateCount: z.int().positive(),
  skeletonLevel: z.int().positive(),
  skeletonGemLevel: z.int().positive(),
  calcProfiles: z.array(CalcProfileId).min(1),
  promptVersion: z.string().min(1),
});
export type PocPipelineConfig = z.infer<typeof PocPipelineConfig>;

/** Versioned settings of the forge loop; lives in config/forge/forge.json. */
export const ForgeConfig = z
  .object({
    version: z.string().min(1),
    sessionCodeTtlMinutes: z.int().positive(),
    maxAttemptsPerTask: z.int().positive(),
    /** How long forge.next blocks while the run waits for the user. */
    waitLongPollSeconds: z.int().nonnegative().max(MAX_LONG_POLL_SECONDS),
    waitRetryAfterSeconds: z.int().positive(),
    /** A background job (tree search, gear pricing) that runs longer than this fails the run; its late answer is dropped. */
    jobTimeoutMinutes: z.int().positive(),
    /** A job that reports progress (tree searches) fails after this long without a report. */
    jobIdleTimeoutMinutes: z.int().positive(),
    /** Hard cap for a job that reports progress; slow searches on a shared pool may take hours. */
    jobMaxMinutes: z.int().positive(),
    /**
     * How often a background job may be started again after an interruption (restart, update,
     * crash) before the run fails visibly; a job that brings the app down itself must not loop.
     */
    jobMaxResumes: z.int().nonnegative(),
    /** Failed forge.attach calls allowed per minute before attach is refused (guessing guard). */
    attachFailuresPerMinute: z.int().positive(),
    /**
     * How many earlier revisions of a guide keep the run's results so they can be put back; older
     * revisions stay readable but cannot be restored (each snapshot is about the size of the run).
     */
    restorableRevisions: z.int().positive(),
    pipelines: z.object({ poc: PocPipelineConfig }),
  })
  .refine(
    (c) => c.jobMaxMinutes >= c.jobTimeoutMinutes && c.jobIdleTimeoutMinutes <= c.jobMaxMinutes,
    { message: "jobMaxMinutes must be >= jobTimeoutMinutes and >= jobIdleTimeoutMinutes" },
  );
export type ForgeConfig = z.infer<typeof ForgeConfig>;

/** Reads and validates the forge config file. Throws with the file path as context. */
export async function loadForgeConfig(path: string): Promise<ForgeConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read forge config ${path}`, { cause: error });
  }
  const parsed = ForgeConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid forge config ${path}: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
