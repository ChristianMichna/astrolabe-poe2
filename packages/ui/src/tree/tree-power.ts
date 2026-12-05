// Path of Building's heat map ("node power") on our tree. The numbers are PoB's power report
// (calc.treePower); the colouring follows PoB's PassiveTreeView.lua (v0.23.1, theme RED/BLUE):
// each channel is sqrt(power / max * 1.5), offence in the red channel, defence in the blue one and
// the part where both are strong in the green one, so a passive good at both shows bright. The
// three colours are design tokens; nothing here calculates game values.

import type { TreePowerNode } from "@astrolabe/contracts/calc";

/** What PoB measured for one passive (the contract's `TreePowerNode` without its id). */
export type NodePower = Readonly<Omit<TreePowerNode, "nodeId">>;

/** Combined: PoB's offence and defence power. Stat: the change of one PoB output (PoB's "single stat"). */
export type HeatMode =
  { readonly kind: "combined" } | { readonly kind: "stat"; readonly stat: string };

export interface HeatColors {
  /** Stronger: more damage. */
  readonly offence: number;
  /** Tankier: more defence. */
  readonly defence: number;
  /** Added where both are strong. */
  readonly both: number;
}

/** PoB's raw scale for one channel: sqrt(power / max * 1.5), up to about 1.22; 0 when nothing is measured. */
function rawChannel(power: number, max: number): number {
  if (!(max > 0) || !(power > 0)) return 0;
  return Math.sqrt((power / max) * 1.5);
}

/** One channel as drawn: PoB's scale cut to 0..1. */
export function channel(power: number, max: number): number {
  return Math.min(1, rawChannel(power, max));
}

/** Largest positive change of `stat` among the passives `include` counts (PoB's powerMax.singleStat). */
export function statMax(
  power: ReadonlyMap<string, NodePower>,
  stat: string,
  include: (id: string, p: NodePower) => boolean,
): number {
  let max = 0;
  for (const [id, p] of power) {
    if (!include(id, p)) continue;
    max = Math.max(max, p.deltas[stat] ?? 0);
  }
  return max;
}

function mixColor(parts: readonly [number, number][]): number {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const [color, weight] of parts) {
    r += ((color >> 16) & 0xff) * weight;
    g += ((color >> 8) & 0xff) * weight;
    b += (color & 0xff) * weight;
  }
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (c(r) << 16) | (c(g) << 8) | c(b);
}

/** The weights of one passive: offence, defence and both, each 0..1 (PoB's dpsCol, defCol, mixCol). */
export function heatWeights(
  p: NodePower,
  mode: HeatMode,
  max: { readonly offence: number; readonly defence: number; readonly stat?: number },
): { offence: number; defence: number; both: number } {
  if (mode.kind === "stat") {
    return { offence: channel(p.deltas[mode.stat] ?? 0, max.stat ?? 0), defence: 0, both: 0 };
  }
  // PoB mixes the uncut channels (PassiveTreeView.lua mixCol), then the colour is cut.
  const offence = rawChannel(p.offence ?? 0, max.offence);
  const defence = rawChannel(p.defence, max.defence);
  const both = (Math.max(offence - 0.5, 0) + Math.max(defence - 0.5, 0)) / 2;
  return { offence: Math.min(1, offence), defence: Math.min(1, defence), both: Math.min(1, both) };
}

/**
 * Heat colour per passive that could be allocated (PoB colours only those); passives without any
 * gain are left out and keep their plain look.
 */
export function heatColors(
  power: ReadonlyMap<string, NodePower>,
  mode: HeatMode,
  max: { readonly offence: number; readonly defence: number; readonly stat?: number },
  colors: HeatColors,
): Map<string, { color: number; strength: number }> {
  const out = new Map<string, { color: number; strength: number }>();
  for (const [id, p] of power) {
    if (p.change !== "allocate") continue;
    const w = heatWeights(p, mode, max);
    const strength = Math.max(w.offence, w.defence);
    if (strength <= 0) continue;
    out.set(id, {
      color: mixColor([
        [colors.offence, w.offence],
        [colors.defence, w.defence],
        [colors.both, w.both],
      ]),
      strength,
    });
  }
  return out;
}

/** How one heated passive glows: factors of the node's radius, and opacities 0..1. */
export interface HeatGlow {
  /** Radius of the glow behind the passive. */
  readonly radius: number;
  readonly alpha: number;
  /** Opacity of the ring around the passive. */
  readonly ringAlpha: number;
}

/** Glow of the weakest and the strongest heated passive; in between it follows strength squared. */
const GLOW_WEAK: HeatGlow = { radius: 1.9, alpha: 0.18, ringAlpha: 0.25 };
const GLOW_STRONG: HeatGlow = { radius: 3.5, alpha: 1, ringAlpha: 1 };

/**
 * How brightly a passive of the given heat strength (0..1) glows. PoB's colour channel is a square
 * root, which makes nearly every passive with any gain look bright; squaring the strength again
 * spreads the glow so that the passives which matter most stand clearly out from the weak ones.
 */
export function heatGlow(strength: number): HeatGlow {
  const s = Math.min(1, Math.max(0, strength));
  const t = s * s;
  const mix = (a: number, b: number) => a + (b - a) * t;
  return {
    radius: mix(GLOW_WEAK.radius, GLOW_STRONG.radius),
    alpha: mix(GLOW_WEAK.alpha, GLOW_STRONG.alpha),
    ringAlpha: mix(GLOW_WEAK.ringAlpha, GLOW_STRONG.ringAlpha),
  };
}

/**
 * The passive's value in a mode, for ranking: the larger of its offence and defence power, each as
 * a share of PoB's max (the two are different scales), or the change of the stat. `perPoint`
 * divides by the points it takes to reach (PoB's "per point").
 */
export function rankValue(
  p: NodePower,
  mode: HeatMode,
  max: { readonly offence: number; readonly defence: number },
  perPoint: boolean,
): number {
  const share = (v: number, m: number) => (m > 0 ? v / m : 0);
  const value =
    mode.kind === "stat"
      ? (p.deltas[mode.stat] ?? 0)
      : Math.max(share(p.offence ?? 0, max.offence), share(p.defence, max.defence));
  return perPoint && p.distance !== undefined && p.distance > 0 ? value / p.distance : value;
}
