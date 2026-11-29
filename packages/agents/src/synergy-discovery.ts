import { z } from "zod";
import type { BuildState } from "@astrolabe/contracts/build";
import { BaseItem, PassiveNode, UniqueItem } from "@astrolabe/contracts/catalog";
import {
  CalcProfileId,
  PassiveNodeId,
  UniqueItemId,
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
      .array(z.object({ profile: CalcProfileId, stat: z.string().min(1) }).strict())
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

/**
 * A member put into the build, or why not: `unplaceable` stays a hint (`uncalibrated`), `catalog`
 * is a data error (`failed`), never a silent skip.
 */
export type Placed =
  | { ok: true; state: BuildState; placement: SynergyPlacement }
  | { ok: false; problem: "unplaceable" | "catalog"; reason: string };

/** Puts candidate members into a build state and takes them out; never touches the input state. */
export interface MemberPlacer {
  /** `avoidSlots`: slots other members of the same candidate already use. */
  place(state: BuildState, ref: EntityRef, avoidSlots?: ReadonlySet<string>): Placed;
  /** Whether the member is already part of the state. */
  contains(state: BuildState, ref: EntityRef): boolean;
  /** The state without the member (it is then measured as if added). */
  remove(state: BuildState, ref: EntityRef): BuildState;
}

const UniqueBase = UniqueItem.pick({ baseItemId: true });
const BaseClass = BaseItem.pick({ itemClass: true });
const NodeFacts = PassiveNode.pick({ ascendancyId: true, unlockedBy: true });

const hasUnique = (state: BuildState, id: string) =>
  state.items.some((i) => i.item.kind === "unique" && i.item.uniqueId === id);
const hasNode = (state: BuildState, id: string) =>
  state.tree.allocated.some((n) => n.nodeId === id) || state.tree.ascendancy.some((n) => n === id);

/**
 * Uniques go into a slot of the release that accepts their base (item class or partial base),
 * preferring an empty one; weapon set 2 and slots that depend on another slot are never targets,
 * and a slot another occupied slot depends on is not replaced. Passive nodes are allocated (an
 * ascendancy node only for the build's own ascendancy, a locked node only when its unlocking nodes
 * are allocated); path and point budget are not checked, so the measurement is what the node itself
 * adds. Affix mods need a crafted item to sit on and are not placed by this version.
 */
export function createMemberPlacer(catalog: CatalogPort, slots: readonly SlotRule[]): MemberPlacer {
  const unplaceable = (reason: string): Placed => ({ ok: false, problem: "unplaceable", reason });
  const gap = (reason: string): Placed => ({ ok: false, problem: "catalog", reason });
  return {
    contains(state, ref) {
      if (ref.kind === "uniqueItem") return hasUnique(state, ref.id);
      if (ref.kind === "passiveNode") return hasNode(state, ref.id);
      return false;
    },
    remove(state, ref) {
      if (ref.kind === "uniqueItem") {
        return {
          ...state,
          items: state.items.filter(
            (i) => !(i.item.kind === "unique" && i.item.uniqueId === ref.id),
          ),
        };
      }
      if (ref.kind === "passiveNode") {
        return {
          ...state,
          tree: {
            ...state.tree,
            allocated: state.tree.allocated.filter((n) => n.nodeId !== ref.id),
            ascendancy: state.tree.ascendancy.filter((n) => n !== ref.id),
          },
        };
      }
      return state;
    },
    place(state, ref, avoidSlots = new Set()) {
      if (ref.kind === "uniqueItem") {
        const unique = UniqueBase.safeParse(catalog.get(ref)?.entity);
        if (!unique.success) return gap(`unique ${ref.id} is not in the catalog or has no base`);
        const baseId = unique.data.baseItemId;
        const base = BaseClass.safeParse(catalog.get({ kind: "baseItem", id: baseId })?.entity);
        if (!base.success) return gap(`base ${baseId} of unique ${ref.id} is not in the catalog`);
        const itemClass = base.data.itemClass;
        if (hasUnique(state, ref.id))
          return unplaceable(`unique ${ref.id} is already in the build`);
        const accepting = slots.filter(
          (s) =>
            s.dependsOnSlot === undefined &&
            s.weaponSet !== 2 &&
            !avoidSlots.has(s.id) &&
            (s.classes?.includes(itemClass) === true || s.partialBases?.includes(baseId) === true),
        );
        const occupied = new Set(state.items.map((i) => i.slot));
        const slot = accepting.find((s) => !occupied.has(s.id)) ?? accepting[0];
        if (slot === undefined) {
          return unplaceable(
            avoidSlots.size > 0
              ? `no free item slot for ${itemClass} next to the other members`
              : `no item slot of the release accepts ${itemClass}`,
          );
        }
        const dependent = slots.find((s) => s.dependsOnSlot === slot.id && occupied.has(s.id));
        if (occupied.has(slot.id) && dependent !== undefined) {
          return unplaceable(
            `replacing ${slot.id} would leave ${dependent.id}, which depends on it, unchecked`,
          );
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
        const node = NodeFacts.safeParse(catalog.get(ref)?.entity);
        if (!node.success) return gap(`passive ${ref.id} is not in the catalog`);
        if (hasNode(state, ref.id)) return unplaceable(`passive ${ref.id} is already allocated`);
        const { ascendancyId, unlockedBy } = node.data;
        if (ascendancyId !== undefined && ascendancyId !== state.ascendancyId) {
          return unplaceable(`passive ${ref.id} belongs to another ascendancy`);
        }
        const locked = unlockedBy?.nodeIds.filter((id) => !hasNode(state, id)) ?? [];
        if (locked.length > 0) {
          return unplaceable(
            `passive ${ref.id} is locked until ${locked.join(", ")} are allocated`,
          );
        }
        const nodeId = PassiveNodeId.parse(ref.id);
        const tree =
          ascendancyId === undefined
            ? { ...state.tree, allocated: [...state.tree.allocated, { nodeId, weaponSet: 0 }] }
            : { ...state.tree, ascendancy: [...state.tree.ascendancy, nodeId] };
        return { ok: true, state: { ...state, tree }, placement: { ref } };
      }
      return unplaceable(`${ref.kind} members are not placed by this version of discovery`);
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
  const { config, placer } = input;
  const selected = input.candidates.slice(0, config.maxCandidates);
  const measurements: SynergyMeasurement[] = [];
  const baselines = new Map<string, Calculated | CalcError>();
  for (const candidate of selected) {
    // members already in the build are taken out: the baseline is the build without them
    const present = candidate.members.filter((m) => placer.contains(input.base, m.ref));
    const base = present.reduce((s, m) => placer.remove(s, m.ref), input.base);
    const baseId = present
      .map((m) => `${m.ref.kind}\u0000${m.ref.id}`)
      .sort()
      .join("\u0001");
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
      const hint = (reason: string) => push({ ...head, verdict: "uncalibrated", reason });
      const fail = (code: string, message: string) =>
        push({ ...head, verdict: "failed", error: { code, message } });
      if (candidate.pobSupport === "none") {
        hint("PoB does not calculate a member's line");
        continue;
      }
      if (candidate.pobSupport === undefined) {
        hint("PoB support of the members is not known yet");
        continue;
      }
      if (candidate.members.length < 2) {
        // an item condition names one member and a slot requirement; placing the requirement
        // needs a crafted item, which this version does not build
        hint("single-member candidates (item conditions) are not measured by this version");
        continue;
      }
      // each member alone, then all together on distinct slots
      const singles = candidate.members.map((m) => ({
        ref: m.ref,
        placed: placer.place(base, m.ref),
      }));
      let together: BuildState = base;
      const placements: SynergyPlacement[] = [];
      let problem: Extract<Placed, { ok: false }> | undefined = singles
        .map((s) => s.placed)
        .find((p): p is Extract<Placed, { ok: false }> => !p.ok);
      if (problem === undefined) {
        const taken = new Set<string>();
        for (const m of candidate.members) {
          const placed = placer.place(together, m.ref, taken);
          if (!placed.ok) {
            problem = placed;
            break;
          }
          together = placed.state;
          placements.push(placed.placement);
          if (placed.placement.slot !== undefined) taken.add(placed.placement.slot);
        }
      }
      if (problem !== undefined) {
        if (problem.problem === "catalog") fail("catalog_gap", problem.reason);
        else hint(problem.reason);
        continue;
      }

      const baseKey = `${profile}\u0000${stat}\u0000${baseId}`;
      let baseline = baselines.get(baseKey);
      if (baseline === undefined) {
        baseline = await calculate(input.calc, base, profile, stat);
        baselines.set(baseKey, baseline);
      }
      if (isError(baseline)) {
        fail(baseline.code, `baseline: ${baseline.message}`);
        continue;
      }
      if (baseline.value <= 0) {
        // shares of a zero baseline mean nothing (e.g. no minion damage without the members)
        hint(`the baseline has no positive ${stat}; gains cannot be compared`);
        continue;
      }
      const singleCalcs: { members: EntityRef[]; calc: Calculated }[] = [];
      let error: CalcError | undefined;
      for (const s of singles) {
        if (!s.placed.ok) throw new Error("unreachable: a single member was not placed");
        const r = await calculate(input.calc, s.placed.state, profile, stat);
        if (isError(r)) {
          error = { code: r.code, message: `with ${s.ref.kind} ${s.ref.id}: ${r.message}` };
          break;
        }
        singleCalcs.push({ members: [s.ref], calc: r });
      }
      if (error !== undefined) {
        fail(error.code, error.message);
        continue;
      }
      const all = await calculate(input.calc, together, profile, stat);
      if (isError(all)) {
        fail(all.code, `with all members: ${all.message}`);
        continue;
      }
      const verdict = verdictOf(
        baseline.value,
        singleCalcs.map((v) => v.calc.value),
        all.value,
        config.minShare,
      );
      if (verdict === "noGain" && candidate.pobSupport === "partial") {
        // PoB may simply not count the part it does not understand
        hint("PoB calculates only part of a member's line and measured no gain");
        continue;
      }
      push({
        ...head,
        verdict,
        placements,
        baseline: baseline.ref,
        variants: [
          ...singleCalcs.map((v) => ({ members: v.members, calc: v.calc.ref })),
          { members: candidate.members.map((m) => m.ref), calc: all.ref },
        ],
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
