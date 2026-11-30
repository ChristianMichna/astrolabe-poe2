import { NodeAttribute, type BuildState, type CalcOutcome } from "@astrolabe/contracts/build";
import type { CalcProfileId, PassiveNodeId } from "@astrolabe/contracts/common";
import type { PassiveNode } from "@astrolabe/contracts/catalog";
import type { StageConfig } from "./config.js";
import type { PipelineContext } from "./pipeline.js";

/*
 * Attribute choice of the "+N to any Attribute" passives (F-08). Path of Building counts such a
 * node as Strength unless the build says otherwise, so a build that needs Intelligence is short of
 * it for good. The choice is deterministic: PoB measures the unchanged state, the nodes without a
 * choice go to the attribute that is furthest below its requirement, and the state is measured
 * again with the choices. No AI, no constants: the attributes and PoB's stat names come from
 * `config/agents/stages.json`, how much a node grants from its catalog entry.
 */

type Stats = Readonly<Record<string, number>>;

export type AttributeConfig = StageConfig["attributes"];
export type AttributeNodeConfig = NonNullable<StageConfig["attributeNodes"]>;
/** What the choice needs from the stage config. */
export interface AttributeChoiceConfig {
  attributes: AttributeConfig;
  attributeNodes?: AttributeNodeConfig | undefined;
}

export interface AssignInput {
  state: BuildState;
  /** PoB's stats of `state` (the choices it already carries are part of them). */
  stats: Stats;
  /** The release's attributes with PoB's output names; ids that are no `NodeAttribute` are ignored. */
  attributes: AttributeConfig;
  /** Allocated attribute passives with the points each grants (from the catalog). */
  grants: ReadonlyMap<PassiveNodeId, number>;
}

/**
 * Sets `attribute` on every allocated attribute passive that has none. Nodes with a choice keep
 * it. Strength counts the unchosen nodes (PoB's default) in its total, so they are taken out
 * first. Each node, biggest grant first, goes to the attribute with the largest remaining deficit
 * (requirement minus total); once no deficit is left, the node goes to the attribute with the
 * highest requirement. With no requirement at all a node is left without a choice. Pure: same
 * input, same output; the input state is not changed.
 */
export function assignAttributes(input: AssignInput): BuildState {
  const known = new Set<string>(NodeAttribute.options);
  const slots = input.attributes.filter((a) => known.has(a.id));
  const open = input.state.tree.allocated.filter(
    (n) => n.attribute === undefined && input.grants.has(n.nodeId),
  );
  if (open.length === 0 || slots.length === 0) return input.state;

  const total = new Map<string, number>();
  const need = new Map<string, number>();
  for (const a of slots) {
    total.set(a.id, input.stats[a.have] ?? 0);
    need.set(a.id, input.stats[a.need] ?? 0);
  }
  // PoB counted every node without a choice as Strength (the first option of the node).
  const byDefault = total.has("str") ? "str" : undefined;
  const grantOf = (id: PassiveNodeId): number => input.grants.get(id) ?? 0;
  if (byDefault !== undefined) {
    const withheld = open.reduce((sum, n) => sum + grantOf(n.nodeId), 0);
    total.set(byDefault, (total.get(byDefault) ?? 0) - withheld);
  }

  const chosen = new Map<PassiveNodeId, NodeAttribute>();
  const ordered = open
    .map((n, i) => ({ n, i }))
    .sort((a, b) => grantOf(b.n.nodeId) - grantOf(a.n.nodeId) || a.i - b.i);
  for (const { n } of ordered) {
    // the first of equals wins, in the order of the config
    let pick: { id: string; deficit: number } | undefined;
    for (const a of slots) {
      const deficit = (need.get(a.id) ?? 0) - (total.get(a.id) ?? 0);
      if (deficit > 0 && (pick === undefined || deficit > pick.deficit)) {
        pick = { id: a.id, deficit };
      }
    }
    if (pick === undefined) {
      let highest: { id: string; need: number } | undefined;
      for (const a of slots) {
        const wanted = need.get(a.id) ?? 0;
        if (wanted > 0 && (highest === undefined || wanted > highest.need)) {
          highest = { id: a.id, need: wanted };
        }
      }
      if (highest === undefined) continue;
      pick = { id: highest.id, deficit: 0 };
    }
    total.set(pick.id, (total.get(pick.id) ?? 0) + grantOf(n.nodeId));
    chosen.set(n.nodeId, NodeAttribute.parse(pick.id));
  }
  if (chosen.size === 0) return input.state;
  return {
    ...input.state,
    tree: {
      ...input.state.tree,
      allocated: input.state.tree.allocated.map((n) => {
        const attribute = chosen.get(n.nodeId);
        return attribute === undefined ? n : { ...n, attribute };
      }),
    },
  };
}

/** The attribute passives among the allocated nodes with the points each grants, read from the catalog. */
export function attributeGrants(
  ctx: Pick<PipelineContext, "catalog">,
  config: AttributeNodeConfig,
  state: BuildState,
): Map<PassiveNodeId, number> {
  const pattern = new RegExp(config.grantPattern);
  const grants = new Map<PassiveNodeId, number>();
  for (const { nodeId } of state.tree.allocated) {
    const entry = ctx.catalog.get({ kind: "passiveNode", id: nodeId });
    const node = entry?.entity as PassiveNode | undefined;
    if (node === undefined || node.kind !== config.kind) continue;
    for (const stat of node.stats) {
      const points = Number(pattern.exec(stat.text)?.[1]);
      if (Number.isFinite(points) && points > 0) {
        grants.set(nodeId, points);
        break;
      }
    }
  }
  return grants;
}

export interface Measured {
  state: BuildState;
  calcs: Record<CalcProfileId, CalcOutcome>;
}

/**
 * Chooses the attributes of a measured state: one calculation result of the unchanged state gives
 * the stats, and when a node gets a choice the state is calculated again in every profile it was
 * measured in. `carried` are choices of an earlier stage that stay (a nested stage does not flip
 * a node its predecessor set). Without the config block, without attribute passives, or when the
 * state has no usable measurement, the input comes back as it is: a missing measurement is
 * already visible as a failed calc of the stage, and nothing is guessed here.
 */
export async function chooseAttributes(
  ctx: Pick<PipelineContext, "calc" | "catalog" | "run">,
  config: AttributeChoiceConfig,
  measured: Measured,
  carried: ReadonlyMap<PassiveNodeId, NodeAttribute> = new Map(),
): Promise<Measured> {
  if (config.attributeNodes === undefined) return measured;
  let state = measured.state;
  let calcs = measured.calcs;
  const profiles = Object.keys(calcs) as CalcProfileId[];
  const recalc = async (next: BuildState): Promise<Measured> => ({
    state: next,
    calcs: await ctx.calc.calculate({
      state: next,
      profiles,
      overrides: ctx.run.request.calcOverrides,
    }),
  });

  const grants = attributeGrants(ctx, config.attributeNodes, state);
  if (grants.size === 0) return measured;
  const withCarried = withChoices(state, carried);
  if (withCarried !== state) {
    state = withCarried;
    ({ calcs } = await recalc(state));
  }
  const stats = await firstStats(ctx, calcs);
  if (stats === undefined) return state === measured.state ? measured : { state, calcs };
  const assigned = assignAttributes({ state, stats, attributes: config.attributes, grants });
  if (assigned === state) return state === measured.state ? measured : { state, calcs };
  return recalc(assigned);
}

/** The state with the carried choices on nodes that have none; the same object when none applies. */
function withChoices(
  state: BuildState,
  carried: ReadonlyMap<PassiveNodeId, NodeAttribute>,
): BuildState {
  if (!state.tree.allocated.some((n) => n.attribute === undefined && carried.has(n.nodeId))) {
    return state;
  }
  return {
    ...state,
    tree: {
      ...state.tree,
      allocated: state.tree.allocated.map((n) => {
        const attribute = n.attribute === undefined ? carried.get(n.nodeId) : undefined;
        return attribute === undefined ? n : { ...n, attribute };
      }),
    },
  };
}

/** Choices of a state by node id, to carry them into the next stage. */
export function choicesOf(state: BuildState): Map<PassiveNodeId, NodeAttribute> {
  const out = new Map<PassiveNodeId, NodeAttribute>();
  for (const n of state.tree.allocated) {
    if (n.attribute !== undefined) out.set(n.nodeId, n.attribute);
  }
  return out;
}

/** Stats of the first profile that was calculated; undefined when none was or the result is gone. */
async function firstStats(
  ctx: Pick<PipelineContext, "calc">,
  calcs: Record<CalcProfileId, CalcOutcome>,
): Promise<Stats | undefined> {
  for (const outcome of Object.values(calcs)) {
    if (outcome.status !== "ok") continue;
    const result = await ctx.calc.getResult(outcome.calcId);
    if (result !== undefined) return result.stats;
  }
  return undefined;
}
