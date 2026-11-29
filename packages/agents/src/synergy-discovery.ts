import { z } from "zod";
import type { BuildState } from "@astrolabe/contracts/build";
import { BaseItem, Mod, PassiveNode, UniqueItem } from "@astrolabe/contracts/catalog";
import {
  BaseItemId,
  CalcProfileId,
  ModId,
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
    /**
     * Candidates calculated at a time. The PoB worker pool runs them in parallel; more than its
     * workers only queue there.
     */
    concurrency: z.int().positive(),
    /**
     * How affix mod members are measured: on a crafted item of this rarity id (from the data
     * release), rolled at this fraction of the mod's range (the value itself comes from PoB's
     * data); only mods of this mod domain id go onto items. Absent = mod members stay hints.
     */
    craftedMods: z
      .object({
        rarity: z.string().min(1),
        domain: z.string().min(1),
        rollFraction: z.number().min(0).max(1),
      })
      .strict()
      .optional(),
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
  /**
   * `avoidSlots`: slots other members of the same candidate already use. `onlySlot`: the slot the
   * member must go to (a single member is measured where it sits in the joint measurement).
   */
  place(
    state: BuildState,
    ref: EntityRef,
    avoidSlots?: ReadonlySet<string>,
    onlySlot?: string,
  ): Placed;
  /** Whether the member is already part of the state. */
  contains(state: BuildState, ref: EntityRef): boolean;
  /** The state without the member (it is then measured as if added). */
  remove(state: BuildState, ref: EntityRef): BuildState;
}

const UniqueBase = UniqueItem.pick({ baseItemId: true });
const BaseClass = BaseItem.pick({ itemClass: true });
const NodeFacts = PassiveNode.pick({ ascendancyId: true, unlockedBy: true });
const ModFacts = Mod.pick({
  spawnWeights: true,
  generationType: true,
  domains: true,
  requiredLevel: true,
});
const HostBase = BaseItem.pick({ id: true, itemClass: true, tags: true, requirements: true });
type HostBase = z.infer<typeof HostBase>;

/** Rarity and roll of the crafted items affix mods are measured on (`craftedMods`). */
export type CraftedHost = NonNullable<DiscoveryConfig["craftedMods"]>;

const hasMod = (state: BuildState, id: string) =>
  state.items.some((i) => i.item.kind === "crafted" && i.item.mods.some((m) => m.modId === id));

/** Whether a base can roll the mod: the first of its tags the mod weighs, weighted above zero. */
function rolls(base: HostBase, weights: z.infer<typeof ModFacts>["spawnWeights"]): boolean {
  const match = weights.find((w) => base.tags.includes(w.tag));
  return match !== undefined && match.weight > 0;
}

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
 * adds. An affix mod goes onto a crafted item: first one the build already wears whose base rolls
 * the mod (by spawn weights; its rarity is raised to the configured one, never lowered), else a new
 * crafted item in a free slot on the base of the slot's classes with the lowest required level that
 * rolls it (that base's own stats are then part of the member). Only mods of the configured domain
 * whose generation type the rarity carries are placed, and only up to the build's level (and a worn
 * item's item level). Affix counts, mod groups and two mods on one item are not checked: members of
 * one candidate go onto distinct slots. Without `crafted`, mods are not placed.
 */
export function createMemberPlacer(
  catalog: CatalogPort,
  slots: readonly SlotRule[],
  crafted?: CraftedHost,
): MemberPlacer {
  const unplaceable = (reason: string): Placed => ({ ok: false, problem: "unplaceable", reason });
  const gap = (reason: string): Placed => ({ ok: false, problem: "catalog", reason });
  let bases: HostBase[] | undefined;
  /** Bases of the release, lowest requirement first (then by id), read once. */
  const allBases = (): HostBase[] => {
    bases ??= catalog
      .list("baseItem")
      .flatMap((e) => {
        const b = HostBase.safeParse(e.entity);
        return b.success ? [b.data] : [];
      })
      .sort(
        (a, b) =>
          (a.requirements.level ?? 0) - (b.requirements.level ?? 0) || a.id.localeCompare(b.id),
      );
    return bases;
  };
  const allowedSlot = (id: string, avoid: ReadonlySet<string>, only: string | undefined) =>
    !avoid.has(id) && (only === undefined || id === only);
  const targetSlots = (avoid: ReadonlySet<string>, only: string | undefined) =>
    slots.filter(
      (s) => s.dependsOnSlot === undefined && s.weaponSet !== 2 && allowedSlot(s.id, avoid, only),
    );
  const placeMod = (
    state: BuildState,
    ref: EntityRef,
    avoid: ReadonlySet<string>,
    only: string | undefined,
  ): Placed => {
    const mod = ModFacts.safeParse(catalog.get(ref)?.entity);
    if (!mod.success) return gap(`mod ${ref.id} is not in the catalog`);
    if (crafted === undefined) {
      return unplaceable("affix mods are measured only with craftedMods in the discovery config");
    }
    if (!mod.data.domains.includes(crafted.domain)) {
      return unplaceable(`mod ${ref.id} is not a mod of the ${crafted.domain} domain`);
    }
    const order = catalog.release?.rarities?.rarities;
    if (order === undefined) {
      return unplaceable("the data release names no item rarities, so no crafted item is built");
    }
    const rank = order.findIndex((r) => r.id === crafted.rarity);
    const rarity = order[rank];
    if (rarity === undefined) {
      return unplaceable(`rarity ${crafted.rarity} of craftedMods is not a rarity of the release`);
    }
    const generation = mod.data.generationType;
    /** Whether an item of the class carries the mod's generation type at the rarity. */
    const carries = (itemClass: string) =>
      ((rarity.maxAffixesByItemClass?.[itemClass] ?? rarity.maxAffixes)?.[generation] ?? 0) > 0;
    let notCarried = false;
    if (mod.data.requiredLevel > state.level) {
      return unplaceable(`mod ${ref.id} needs a higher item level than the build's level`);
    }
    if (hasMod(state, ref.id))
      return unplaceable(`mod ${ref.id} is already on an item of the build`);
    const weights = mod.data.spawnWeights;
    /** The worn item's rarity when it ranks above the configured one (never lowered). */
    const raised = (current: string) =>
      order.findIndex((r) => r.id === current) > rank ? current : crafted.rarity;
    const modSpec = {
      modId: ModId.parse(ref.id),
      rollFraction: crafted.rollFraction,
      required: true,
    };
    const candidates = targetSlots(avoid, only);
    // an item the build already wears
    for (const slot of candidates) {
      const worn = state.items.find((i) => i.slot === slot.id);
      if (worn?.item.kind !== "crafted") continue;
      const base = HostBase.safeParse(
        catalog.get({ kind: "baseItem", id: worn.item.baseItemId })?.entity,
      );
      if (!base.success)
        return gap(`base ${worn.item.baseItemId} in ${slot.id} is not in the catalog`);
      if (!rolls(base.data, weights)) continue;
      if (!carries(base.data.itemClass)) {
        notCarried = true;
        continue;
      }
      if (worn.item.itemLevel !== undefined && mod.data.requiredLevel > worn.item.itemLevel)
        continue;
      const item = {
        ...worn.item,
        rarity: raised(worn.item.rarity),
        mods: [...worn.item.mods, modSpec],
      };
      return {
        ok: true,
        state: {
          ...state,
          items: state.items.map((i) => (i.slot === slot.id ? { slot: slot.id, item } : i)),
        },
        placement: { ref, slot: slot.id },
      };
    }
    // a new crafted item in a free slot
    const occupied = new Set(state.items.map((i) => i.slot));
    for (const slot of candidates) {
      if (occupied.has(slot.id) || slot.classes === undefined) continue;
      const classes = slot.classes;
      const rolling = allBases().filter((b) => classes.includes(b.itemClass) && rolls(b, weights));
      const base = rolling.find((b) => carries(b.itemClass));
      if (base === undefined) {
        notCarried ||= rolling.length > 0;
        continue;
      }
      return {
        ok: true,
        state: {
          ...state,
          items: [
            ...state.items,
            {
              slot: slot.id,
              item: {
                kind: "crafted",
                baseItemId: BaseItemId.parse(base.id),
                rarity: crafted.rarity,
                mods: [modSpec],
                socketables: [],
              },
            },
          ],
        },
        placement: { ref, slot: slot.id },
      };
    }
    if (notCarried) {
      return unplaceable(
        `a ${crafted.rarity} item that rolls mod ${ref.id} carries no ${generation} mods`,
      );
    }
    return unplaceable(
      avoid.size > 0 || only !== undefined
        ? `no item next to the other members can roll mod ${ref.id}`
        : `no worn crafted item or free slot of the build can roll mod ${ref.id}`,
    );
  };
  return {
    contains(state, ref) {
      if (ref.kind === "uniqueItem") return hasUnique(state, ref.id);
      if (ref.kind === "passiveNode") return hasNode(state, ref.id);
      if (ref.kind === "mod") return hasMod(state, ref.id);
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
      if (ref.kind === "mod") {
        return {
          ...state,
          items: state.items.map((i) =>
            i.item.kind === "crafted"
              ? { ...i, item: { ...i.item, mods: i.item.mods.filter((m) => m.modId !== ref.id) } }
              : i,
          ),
        };
      }
      return state;
    },
    place(state, ref, avoidSlots = new Set(), onlySlot) {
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
            allowedSlot(s.id, avoidSlots, onlySlot) &&
            (s.classes?.includes(itemClass) === true || s.partialBases?.includes(baseId) === true),
        );
        const occupied = new Set(state.items.map((i) => i.slot));
        const slot = accepting.find((s) => !occupied.has(s.id)) ?? accepting[0];
        if (slot === undefined) {
          return unplaceable(
            avoidSlots.size > 0 || onlySlot !== undefined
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
      if (ref.kind === "mod") return placeMod(state, ref, avoidSlots, onlySlot);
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

type Calculate = (
  state: BuildState,
  profile: CalcProfileId,
  stat: string,
) => Promise<Calculated | CalcError>;

/**
 * One PoB calculation per build state for all objective profiles at once (a state is calculated
 * once, however many profiles and candidates ask for it); the stat is read per profile. Keyed by
 * the state object: shared baselines are the same object, and states are never mutated. A state
 * is calculated in every profile even when only one still needs it (e.g. a profile whose baseline
 * has no positive value): still fewer calls than one per profile.
 */
function batchedCalculator(calc: CalcPort, profiles: readonly CalcProfileId[]): Calculate {
  const outcomes = new WeakMap<BuildState, ReturnType<CalcPort["calculate"]>>();
  const results = new Map<string, ReturnType<CalcPort["getResult"]>>();
  return async (state, profile, stat) => {
    let pending = outcomes.get(state);
    if (pending === undefined) {
      pending = calc.calculate({ state, profiles });
      outcomes.set(state, pending);
    }
    const outcome = (await pending)[profile];
    if (outcome === undefined) {
      return {
        code: "no_outcome",
        message: `the calc service returned nothing for profile ${profile}`,
      };
    }
    if (outcome.status === "failed") return outcome.error;
    let stored = results.get(outcome.calcId);
    if (stored === undefined) {
      stored = calc.getResult(outcome.calcId);
      results.set(outcome.calcId, stored);
    }
    const result = await stored;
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
  };
}

/**
 * Runs `work` on every item with at most `limit` at a time; results keep the input order. After a
 * rejection no further item starts, so nothing keeps calculating against a closed engine.
 */
async function inOrder<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let stopped = false;
  const lane = async (): Promise<void> => {
    while (!stopped && next < items.length) {
      const i = next++;
      try {
        out[i] = await work(items[i] as T);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

/** Placed members of a candidate, or why it cannot be measured (same for every profile). */
type Prepared =
  | { kind: "hint"; reason: string }
  | { kind: "fail"; code: string; message: string }
  | {
      kind: "ready";
      base: BuildState;
      baseId: string;
      singles: { ref: EntityRef; state: BuildState }[];
      together: BuildState;
      placements: SynergyPlacement[];
    };

/**
 * Measures the candidates (up to `maxCandidates`) in every configured profile. Each build state is
 * calculated once for all profiles, and up to `concurrency` candidates are calculated at a time
 * (the PoB worker pool runs them in parallel); the measurements keep candidate and profile order.
 */
export async function discoverSynergies(input: DiscoveryInput): Promise<DiscoveryResult> {
  const { config, placer } = input;
  const selected = input.candidates.slice(0, config.maxCandidates);
  const profiles = [...new Set(config.objectives.map((o) => o.profile))];
  const calculate = batchedCalculator(input.calc, profiles);
  // the same baseline state object for every candidate that removes the same members
  const bases = new Map<string, BuildState>();

  const prepare = (candidate: SynergyCandidate): Prepared => {
    if (candidate.pobSupport === "none") {
      return { kind: "hint", reason: "PoB does not calculate a member's line" };
    }
    if (candidate.pobSupport === undefined) {
      return { kind: "hint", reason: "PoB support of the members is not known yet" };
    }
    if (candidate.members.length < 2) {
      // an item condition names one member and a slot requirement; placing the requirement
      // needs a crafted item, which this version does not build
      return {
        kind: "hint",
        reason: "single-member candidates (item conditions) are not measured by this version",
      };
    }
    // members already in the build are taken out: the baseline is the build without them
    const present = candidate.members.filter((m) => placer.contains(input.base, m.ref));
    const baseId = present
      .map((m) => `${m.ref.kind}\u0000${m.ref.id}`)
      .sort()
      .join("\u0001");
    let base = bases.get(baseId);
    if (base === undefined) {
      base = present.reduce((s, m) => placer.remove(s, m.ref), input.base);
      bases.set(baseId, base);
    }
    // all together on distinct slots
    let together: BuildState = base;
    const placements: SynergyPlacement[] = [];
    const taken = new Set<string>();
    for (const m of candidate.members) {
      const placed = placer.place(together, m.ref, taken);
      if (!placed.ok) return problemOf(placed);
      together = placed.state;
      placements.push(placed.placement);
      if (placed.placement.slot !== undefined) taken.add(placed.placement.slot);
    }
    // each member alone where it sits together, so the states differ only by the other members
    const singles: { ref: EntityRef; state: BuildState }[] = [];
    for (const p of placements) {
      const placed = placer.place(base, p.ref, new Set(), p.slot);
      if (!placed.ok) return problemOf(placed);
      singles.push({ ref: p.ref, state: placed.state });
    }
    return { kind: "ready", base, baseId, singles, together, placements };
  };

  const measure = async (candidate: SynergyCandidate): Promise<SynergyMeasurement[]> => {
    const prepared = prepare(candidate);
    const out: SynergyMeasurement[] = [];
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
      const push = (m: unknown) => out.push(SynergyMeasurement.parse(m));
      const hint = (reason: string) => push({ ...head, verdict: "uncalibrated", reason });
      const fail = (code: string, message: string) =>
        push({ ...head, verdict: "failed", error: { code, message } });
      if (prepared.kind === "hint") {
        hint(prepared.reason);
        continue;
      }
      if (prepared.kind === "fail") {
        fail(prepared.code, prepared.message);
        continue;
      }
      const baseline = await calculate(prepared.base, profile, stat);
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
      for (const single of prepared.singles) {
        const r = await calculate(single.state, profile, stat);
        if (isError(r)) {
          error = {
            code: r.code,
            message: `with ${single.ref.kind} ${single.ref.id}: ${r.message}`,
          };
          break;
        }
        singleCalcs.push({ members: [single.ref], calc: r });
      }
      if (error !== undefined) {
        fail(error.code, error.message);
        continue;
      }
      const all = await calculate(prepared.together, profile, stat);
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
        placements: prepared.placements,
        baseline: baseline.ref,
        variants: [
          ...singleCalcs.map((v) => ({ members: v.members, calc: v.calc.ref })),
          { members: candidate.members.map((m) => m.ref), calc: all.ref },
        ],
        decidedBy: { config: input.configPath, revision: config.revision },
      });
    }
    return out;
  };

  const perCandidate = await inOrder(selected, config.concurrency, measure);
  return {
    measurements: perCandidate.flat(),
    notMeasured: input.candidates.slice(config.maxCandidates).map((c) => c.id),
  };
}

function problemOf(placed: Extract<Placed, { ok: false }>): Prepared {
  return placed.problem === "catalog"
    ? { kind: "fail", code: "catalog_gap", message: placed.reason }
    : { kind: "hint", reason: placed.reason };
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
