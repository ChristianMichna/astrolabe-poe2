import { z } from "zod";
import type { BuildState } from "@astrolabe/contracts/build";
import {
  PassiveNodeId,
  UniqueItemId,
  type CalcProfileId,
  type CalcRef,
  type EntityRef,
} from "@astrolabe/contracts/common";
import {
  SynergyMeasurement,
  type SynergyCandidate,
  type SynergyPlacement,
} from "@astrolabe/contracts/synergy";
import type { CalcPort, CatalogPort } from "./ports.js";
import type { SlotRule } from "./stages/s7-gear.js";

/**
 * Discovery (ADR-0008, stage 2): every candidate is measured with PoB as baseline, baseline with
 * each member, and baseline with all members. Only the verdict and calc references come out; the
 * numbers stay in the calc results. Thresholds live in config/synergy/discovery.json.
 */
export const DiscoveryConfig = z
  .object({
    $comment: z.string().optional(),
    /** Revision of this file; goes into every verdict (`decidedBy`). */
    revision: z.string().min(1).max(64),
    /** Calc profiles a candidate is measured in, each with the PoB stat it compares. */
    objectives: z
      .array(z.object({ profile: z.string().min(1), stat: z.string().min(1) }).strict())
      .min(1),
    /**
     * Share of the baseline value a difference must exceed to count: together must beat the best
     * member alone by more than this (else `noGain`), and the sum of the single gains (else
     * `additive`).
     */
    minShare: z.number().positive().max(1),
    /** Most candidates measured per call; the rest is returned as not measured, never dropped. */
    maxCandidates: z.int().positive(),
  })
  .strict();
export type DiscoveryConfig = z.infer<typeof DiscoveryConfig>;

/** A member put into the build, or why it cannot be. */
export type Placed =
  { ok: true; state: BuildState; placement: SynergyPlacement } | { ok: false; reason: string };

/** Puts one candidate member into a build state; never touches the input state. */
export interface MemberPlacer {
  place(state: BuildState, ref: EntityRef): Placed;
}

/**
 * Places uniques in the first slot of the release that accepts their base's item class (replacing
 * what is there), and allocates passive nodes. Affix mods need a crafted item to sit on and are not
 * placed by this version; they come back as a reason, so the candidate stays a hint.
 */
export function createMemberPlacer(catalog: CatalogPort, slots: readonly SlotRule[]): MemberPlacer {
  return {
    place(state, ref) {
      if (ref.kind === "uniqueItem") {
        const unique = catalog.get(ref)?.entity as { baseItemId?: string } | undefined;
        if (unique === undefined)
          return { ok: false, reason: `unique ${ref.id} is not in the catalog` };
        const baseId = unique.baseItemId;
        const itemClass =
          baseId === undefined
            ? undefined
            : (
                catalog.get({ kind: "baseItem", id: baseId })?.entity as
                  { itemClass?: string } | undefined
              )?.itemClass;
        if (itemClass === undefined) {
          return { ok: false, reason: `unique ${ref.id} has no base item class in the catalog` };
        }
        const slot = slots.find(
          (s) =>
            s.dependsOnSlot === undefined && s.weaponSet !== 2 && s.classes?.includes(itemClass),
        );
        if (slot === undefined) {
          return { ok: false, reason: `no item slot of the release accepts ${itemClass}` };
        }
        if (state.items.some((i) => i.item.kind === "unique" && i.item.uniqueId === ref.id)) {
          return { ok: false, reason: `unique ${ref.id} is already in the build` };
        }
        return {
          ok: true,
          state: {
            ...state,
            items: [
              ...state.items.filter((i) => i.slot !== slot.id),
              { slot: slot.id, item: { kind: "unique", uniqueId: UniqueItemId.parse(ref.id) } },
            ],
          },
          placement: { ref, slot: slot.id },
        };
      }
      if (ref.kind === "passiveNode") {
        if (catalog.get(ref) === undefined) {
          return { ok: false, reason: `passive ${ref.id} is not in the catalog` };
        }
        if (
          state.tree.allocated.some((n) => n.nodeId === ref.id) ||
          state.tree.ascendancy.some((id) => id === ref.id)
        ) {
          return { ok: false, reason: `passive ${ref.id} is already allocated` };
        }
        return {
          ok: true,
          state: {
            ...state,
            tree: {
              ...state.tree,
              allocated: [
                ...state.tree.allocated,
                { nodeId: PassiveNodeId.parse(ref.id), weaponSet: 0 },
              ],
            },
          },
          placement: { ref },
        };
      }
      return {
        ok: false,
        reason: `${ref.kind} members are not placed by this version of discovery`,
      };
    },
  };
}

export interface DiscoveryInput {
  base: BuildState;
  candidates: readonly SynergyCandidate[];
  calc: CalcPort;
  placer: MemberPlacer;
  config: DiscoveryConfig;
  /** Path of the config file as named in `decidedBy`. */
  configPath: string;
  dataReleaseId: string;
  pobVersion: string;
  /** The build's own name for a configured stat (e.g. a minion build's DPS); identity if absent. */
  statOf?: (configured: string) => string;
}

export interface DiscoveryResult {
  measurements: SynergyMeasurement[];
  /** Candidates beyond `maxCandidates`, in input order: not measured in this call. */
  notMeasured: string[];
}

interface Calculated {
  ref: CalcRef;
  value: number;
}

interface CalcError {
  code: string;
  message: string;
}
const isError = (r: Calculated | CalcError): r is CalcError => "code" in r;

/** Calculates a state in one profile and reads the objective stat; a failure is an error. */
async function calculate(
  calc: CalcPort,
  state: BuildState,
  profile: CalcProfileId,
  stat: string,
): Promise<Calculated | CalcError> {
  const outcome = (await calc.calculate({ state, profiles: [profile] }))[profile];
  if (outcome === undefined) {
    return {
      code: "no_outcome",
      message: `the calc service returned nothing for profile ${profile}`,
    };
  }
  if (outcome.status === "failed") return outcome.error;
  const result = await calc.getResult(outcome.calcId);
  if (result === undefined) {
    return { code: "result_missing", message: `calc result ${outcome.calcId} is not stored` };
  }
  const value = result.stats[stat];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return {
      code: "stat_missing",
      message: `PoB result ${outcome.calcId} has no number for ${stat}`,
    };
  }
  return { ref: { calcId: outcome.calcId, stat }, value };
}

/** Measures the candidates (up to `maxCandidates`) in every configured profile. */
export async function discoverSynergies(input: DiscoveryInput): Promise<DiscoveryResult> {
  const { config } = input;
  const selected = input.candidates.slice(0, config.maxCandidates);
  const measurements: SynergyMeasurement[] = [];
  const baselines = new Map<string, Calculated | CalcError>();
  for (const candidate of selected) {
    for (const objective of config.objectives) {
      const profile = objective.profile;
      const stat = input.statOf?.(objective.stat) ?? objective.stat;
      const head = {
        candidateId: candidate.id,
        dataReleaseId: input.dataReleaseId,
        pobVersion: input.pobVersion,
        calcProfile: profile,
        objective: stat,
      };
      const push = (m: unknown) => measurements.push(SynergyMeasurement.parse(m));
      if (candidate.pobSupport === "none") {
        push({
          ...head,
          verdict: "uncalibrated",
          reason: "PoB does not calculate a member's line",
        });
        continue;
      }
      if (candidate.members.length < 2) {
        // an item condition names one member and a slot requirement; placing the requirement
        // needs a crafted item, which this version does not build
        push({
          ...head,
          verdict: "uncalibrated",
          reason: "single-member candidates (item conditions) are not measured by this version",
        });
        continue;
      }
      // place each member alone, then all together
      const singles: { ref: EntityRef; placed: Placed }[] = candidate.members.map((m) => ({
        ref: m.ref,
        placed: input.placer.place(input.base, m.ref),
      }));
      const blocked = singles.find((s) => !s.placed.ok);
      if (blocked !== undefined && !blocked.placed.ok) {
        push({ ...head, verdict: "uncalibrated", reason: blocked.placed.reason });
        continue;
      }
      let together: BuildState = input.base;
      const placements: SynergyPlacement[] = [];
      let clash: string | undefined;
      for (const m of candidate.members) {
        const placed = input.placer.place(together, m.ref);
        if (!placed.ok) {
          clash = placed.reason;
          break;
        }
        together = placed.state;
        placements.push(placed.placement);
      }
      const slotsUsed = placements.flatMap((p) => (p.slot === undefined ? [] : [p.slot]));
      if (clash === undefined && new Set(slotsUsed).size !== slotsUsed.length) {
        clash = "members need the same item slot";
      }
      if (clash !== undefined) {
        push({ ...head, verdict: "uncalibrated", reason: clash });
        continue;
      }

      const baseKey = `${profile}\u0000${stat}`;
      let baseline = baselines.get(baseKey);
      if (baseline === undefined) {
        baseline = await calculate(input.calc, input.base, profile, stat);
        baselines.set(baseKey, baseline);
      }
      if (isError(baseline)) {
        push({
          ...head,
          verdict: "failed",
          error: { code: baseline.code, message: `baseline: ${baseline.message}` },
        });
        continue;
      }
      const variants: { members: EntityRef[]; calc: Calculated }[] = [];
      let error: CalcError | undefined;
      for (const s of singles) {
        if (!s.placed.ok) continue;
        const r = await calculate(input.calc, s.placed.state, profile, stat);
        if (isError(r)) {
          error = { code: r.code, message: `with ${s.ref.kind} ${s.ref.id}: ${r.message}` };
          break;
        }
        variants.push({ members: [s.ref], calc: r });
      }
      if (error === undefined) {
        const r = await calculate(input.calc, together, profile, stat);
        if (isError(r)) error = { code: r.code, message: `with all members: ${r.message}` };
        else variants.push({ members: candidate.members.map((m) => m.ref), calc: r });
      }
      if (error !== undefined) {
        push({ ...head, verdict: "failed", error });
        continue;
      }
      push({
        ...head,
        verdict: verdictOf(
          baseline.value,
          variants.slice(0, -1).map((v) => v.calc.value),
          variants[variants.length - 1]?.calc.value ?? baseline.value,
          config.minShare,
        ),
        placements,
        baseline: baseline.ref,
        variants: variants.map((v) => ({ members: v.members, calc: v.calc.ref })),
        decidedBy: { config: input.configPath, revision: config.revision },
      });
    }
  }
  return {
    measurements,
    notMeasured: input.candidates.slice(config.maxCandidates).map((c) => c.id),
  };
}

/**
 * `synergy` when all members together beat the best single member and the sum of the single
 * gains, each by more than `minShare` of the baseline; `additive` when they only beat the best
 * single member; `noGain` otherwise. Gains may be negative (a drawback alone).
 */
export function verdictOf(
  baseline: number,
  singles: readonly number[],
  together: number,
  minShare: number,
): "synergy" | "additive" | "noGain" {
  const margin = Math.abs(baseline) * minShare;
  const gains = singles.map((v) => v - baseline);
  const joint = together - baseline;
  const best = Math.max(0, ...gains);
  if (joint - best <= margin) return "noGain";
  const sum = gains.reduce((a, b) => a + b, 0);
  return joint - sum > margin ? "synergy" : "additive";
}
