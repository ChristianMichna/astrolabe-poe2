import { z } from "zod";
import type { TargetBuild } from "@astrolabe/contracts/build";
import {
  CalcProfileId,
  DataReleaseId,
  EntityRef,
  type JsonValue,
} from "@astrolabe/contracts/common";
import {
  SynergyCandidateId,
  SynergyRelation,
  type SynergyCandidate,
  type SynergyMeasurement,
} from "@astrolabe/contracts/synergy";
import type { PipelineContext, PlanStep } from "../pipeline.js";
import { createMemberPlacer, discoverSynergies } from "../synergy-discovery.js";
import { gearKey, type S7Config } from "./s7-gear.js";

export const S7_SYNERGY_KEY = "S7.synergy";

/** The verdicts of the contract; the check below fails the build when the contract gains one. */
const VERDICTS = ["synergy", "additive", "noGain", "uncalibrated", "failed"] as const;
type MissingVerdict = Exclude<SynergyMeasurement["verdict"], (typeof VERDICTS)[number]>;
const allVerdicts: [MissingVerdict] extends [never] ? true : never = true;
void allVerdicts;

/** Where a scan broke off; named in the error so a port failure is told apart from a bug. */
type ScanStage = "candidates" | "discovery" | "record";

/** A candidate PoB measured as stronger together than apart, in the profiles named. */
export const MeasuredSynergy = z
  .object({
    candidateId: SynergyCandidateId,
    relation: SynergyRelation,
    members: z.array(EntityRef).min(1),
    profiles: z.array(CalcProfileId).min(1),
  })
  .strict();
export type MeasuredSynergy = z.infer<typeof MeasuredSynergy>;

/**
 * What S7 learned from the synergy library for the target build. Every state is visible: no
 * library or no index (`unavailable`), a broken library or calc (`failed`), or the measurements
 * with the candidates left out by `maxCandidates` (`notMeasured`). The measurements themselves
 * are kept by the synergy port (synergy.lookup shows them); here only their verdicts.
 */
export const SynergyScan = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("measured"),
      dataReleaseId: DataReleaseId,
      synergies: z.array(MeasuredSynergy),
      verdicts: z.array(
        z
          .object({
            candidateId: SynergyCandidateId,
            calcProfile: CalcProfileId,
            verdict: z.enum(VERDICTS),
          })
          .strict(),
      ),
      notMeasured: z.array(SynergyCandidateId),
    })
    .strict(),
  z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }).strict(),
  z
    .object({
      status: z.literal("failed"),
      error: z
        .object({
          code: z.string().min(1),
          stage: z.enum(["candidates", "discovery", "record"]),
          message: z.string().min(1),
        })
        .strict(),
    })
    .strict(),
]);
export type SynergyScan = z.infer<typeof SynergyScan>;

const NO_LIBRARY = "No synergy library is loaded in this app, so no synergies were measured.";
const NO_ENGINE =
  "Path of Building does not calculate in this app (catalog-only mode), so no synergies were measured.";
const NO_POB_VERSION =
  "The data release names no Path of Building version, so measurements could not be attributed.";

/**
 * S7 part 0: measures the synergy candidates of the target build with PoB before the gear is
 * chosen, so every gear task sees what is proven to work together. A failure of the library or
 * of the calc is recorded as `failed` and does not stop the run: synergies are an addition to the
 * guide, and the gear task is told that nothing was measured.
 */
export function synergyJob(
  s7: S7Config,
  target: TargetBuild,
  statOf: (configured: string) => string,
): PlanStep {
  return {
    kind: "job",
    key: S7_SYNERGY_KEY,
    type: "S7.synergy",
    label: "measuring synergy candidates of the build with Path of Building",
    run: async (ctx): Promise<JsonValue> => {
      let stage: ScanStage = "candidates";
      const scan = async (): Promise<SynergyScan> => {
        const port = ctx.synergy;
        if (port === undefined) return { status: "unavailable", reason: NO_LIBRARY };
        if (ctx.calc.engine === "none") return { status: "unavailable", reason: NO_ENGINE };
        const pobVersion = ctx.catalog.release?.pobVersion;
        if (pobVersion === undefined) return { status: "unavailable", reason: NO_POB_VERSION };
        const found = await port.candidates(target.state);
        if (found.status === "unavailable") return found;
        stage = "discovery";
        const result = await discoverSynergies({
          base: target.state,
          candidates: found.candidates,
          calc: ctx.calc,
          placer: createMemberPlacer(ctx.catalog, s7.slots, port.discovery.config.craftedMods),
          config: port.discovery.config,
          configPath: port.discovery.configPath,
          dataReleaseId: ctx.catalog.dataReleaseId,
          pobVersion,
          statOf,
        });
        stage = "record";
        await port.record(ctx.run.runId, result.measurements);
        return {
          status: "measured",
          dataReleaseId: ctx.catalog.dataReleaseId,
          synergies: synergiesOf(found.candidates, result.measurements),
          verdicts: result.measurements.map((m) => ({
            candidateId: m.candidateId,
            calcProfile: m.calcProfile,
            verdict: m.verdict,
          })),
          notMeasured: result.notMeasured.map((id) => SynergyCandidateId.parse(id)),
        };
      };
      let outcome: SynergyScan;
      try {
        outcome = await scan();
      } catch (error) {
        // Calc failures of single candidates are verdicts already; this is the port or a bug.
        // Recorded, not thrown: the gear tasks are told; redoing S7 scans again.
        outcome = {
          status: "failed",
          error: {
            code: `synergy_${stage}_failed`,
            stage,
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
      return SynergyScan.parse(outcome) as unknown as JsonValue;
    },
  };
}

/** Candidates with at least one `synergy` verdict, in candidate order, with those profiles. */
function synergiesOf(
  candidates: readonly SynergyCandidate[],
  measurements: readonly SynergyMeasurement[],
): MeasuredSynergy[] {
  const profiles = new Map<string, CalcProfileId[]>();
  for (const m of measurements) {
    if (m.verdict !== "synergy") continue;
    profiles.set(m.candidateId, [...(profiles.get(m.candidateId) ?? []), m.calcProfile]);
  }
  return candidates.flatMap((c) => {
    const found = profiles.get(c.id);
    return found === undefined
      ? []
      : [
          {
            candidateId: SynergyCandidateId.parse(c.id),
            relation: c.relation,
            members: c.members.map((m) => m.ref),
            profiles: found,
          },
        ];
  });
}

/**
 * What a gear task is told: the measured synergies, or why there are none. The stored scan is
 * read back through its schema; an unreadable one is an error, never "no synergies".
 */
export function synergyContext(stored: JsonValue | undefined): JsonValue {
  if (stored === undefined) {
    return { status: "notMeasured", note: "Synergies were not measured for this run." };
  }
  const scan = SynergyScan.safeParse(stored);
  if (!scan.success) {
    throw new Error("The stored S7 synergy scan is unreadable", { cause: scan.error });
  }
  const s = scan.data;
  if (s.status === "measured") {
    return {
      status: "measured",
      synergies: s.synergies,
      notMeasuredCount: s.notMeasured.length,
    } as unknown as JsonValue;
  }
  if (s.status === "unavailable") return { status: "unavailable", note: s.reason };
  return { status: "failed", note: s.error.message };
}

/**
 * The scan step of S7, when it is due: before the first gear task and only once. A run whose first
 * tier was chosen before this step existed goes on without it (its gear tasks are done).
 */
export function synergyStepOf(
  ctx: PipelineContext,
  s7: S7Config,
  tiers: readonly { id: string }[],
  target: TargetBuild,
  statOf: (configured: string) => string,
): PlanStep | undefined {
  const first = tiers[0];
  if (first === undefined) return undefined;
  if (ctx.result(gearKey(first.id)) !== undefined) return undefined;
  if (ctx.result(S7_SYNERGY_KEY) !== undefined) return undefined;
  return synergyJob(s7, target, statOf);
}
