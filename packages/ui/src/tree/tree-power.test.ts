import { describe, expect, it } from "vitest";
import {
  channel,
  heatColors,
  heatGlow,
  heatWeights,
  rankValue,
  statMax,
  type NodePower,
} from "./tree-power";

// Made-up power values; the formula is PoB's (PassiveTreeView.lua, RED/BLUE theme).
const p = (offence: number, defence: number, extra: Partial<NodePower> = {}): NodePower => ({
  change: "allocate",
  offence,
  defence,
  distance: 1,
  deltas: {},
  ...extra,
});
const COLORS = { offence: 0xff0000, defence: 0x0000ff, both: 0x00ff00 };
const MAX = { offence: 0.2, defence: 0.1 };

describe("PoB heat map", () => {
  it("scales each channel as sqrt(power / max * 1.5), cut to 1", () => {
    expect(channel(0.1, 0.2)).toBeCloseTo(Math.sqrt(0.75));
    expect(channel(0.2, 0.2)).toBe(1);
    expect(channel(-0.1, 0.2)).toBe(0);
    expect(channel(0.1, 0)).toBe(0);
  });

  it("puts offence in red, defence in blue and the strong part of both in green", () => {
    // PoB mixes green from the uncut channels: both at max gives sqrt(1.5) - 0.5 each
    const w = heatWeights(p(0.2, 0.1), { kind: "combined" }, MAX);
    expect(w.offence).toBe(1);
    expect(w.defence).toBe(1);
    expect(w.both).toBeCloseTo(Math.sqrt(1.5) - 0.5);
    const colors = heatColors(new Map([["a", p(0.2, 0.1)]]), { kind: "combined" }, MAX, COLORS);
    expect(colors.get("a")?.color).toBe(0xffb9ff);
  });

  it("leaves out passives without gain and allocated passives", () => {
    const power = new Map([
      ["zero", p(0, 0)],
      ["worse", p(-0.1, -0.1)],
      ["taken", p(0.2, 0.1, { change: "remove" })],
      ["good", p(0.1, 0)],
    ]);
    expect([...heatColors(power, { kind: "combined" }, MAX, COLORS).keys()]).toEqual(["good"]);
  });

  it("colours one stat by its own max (PoB's single stat)", () => {
    const power = new Map([
      ["a", p(0, 0, { deltas: { Life: 10 } })],
      ["b", p(0, 0, { deltas: { Life: 40 } })],
    ]);
    const max = statMax(power, "Life", () => true);
    expect(max).toBe(40);
    const w = heatWeights(
      p(0, 0, { deltas: { Life: 10 } }),
      { kind: "stat", stat: "Life" },
      {
        ...MAX,
        stat: max,
      },
    );
    expect(w.offence).toBeCloseTo(Math.sqrt(0.375));
    expect(w.defence).toBe(0);
  });

  it("ranks by the larger share of PoB's max, optionally per point", () => {
    expect(rankValue(p(0.1, 0.1), { kind: "combined" }, MAX, false)).toBe(1);
    expect(rankValue(p(0.1, 0, { distance: 4 }), { kind: "combined" }, MAX, true)).toBe(0.125);
    const life = p(0, 0, { deltas: { Life: 30 }, distance: 3 });
    expect(rankValue(life, { kind: "stat", stat: "Life" }, MAX, true)).toBe(10);
  });

  it("glows brighter and wider the more a passive is worth, in clear steps", () => {
    const weak = heatGlow(0.2);
    const middle = heatGlow(0.6);
    const strong = heatGlow(1);
    for (const key of ["radius", "alpha", "ringAlpha"] as const) {
      expect(weak[key]).toBeLessThan(middle[key]);
      expect(middle[key]).toBeLessThan(strong[key]);
    }
    // PoB's own channel is a square root: a passive at a tenth of the best would otherwise glow at
    // a third; here it stays close to the weakest glow
    expect(heatGlow(0.32).alpha).toBeLessThan(0.3);
    expect(strong.alpha).toBe(1);
    expect(heatGlow(5)).toEqual(strong);
    expect(heatGlow(-1)).toEqual(heatGlow(0));
  });
});
