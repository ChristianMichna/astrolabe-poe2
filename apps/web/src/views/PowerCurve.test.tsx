import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GuideView } from "@astrolabe/contracts/guide";
import { PowerCurve } from "./PowerCurve";
import { GUIDE_STATS } from "../guide/guide-stats";

afterEach(cleanup);

// Stat and profile names come from the app config, not from game knowledge; values are fantasy.
const stat = GUIDE_STATS.stats.find((s) => s.emphasis === true);
const profile = GUIDE_STATS.calcProfiles[0];

function viewOf(values: (number | undefined)[]): GuideView {
  const stages = values.map((_, i) => ({
    key: `s${String(i)}`,
    order: i,
    label: `Fixture stage ${String(i + 1)}`,
    levelRange: [i * 10 + 1, i * 10 + 10],
    calcs: { [profile ?? ""]: { status: "ok", calcId: `c${String(i)}` } },
  }));
  const results = Object.fromEntries(
    values.map((v, i) => [
      `c${String(i)}`,
      { pobVersion: "v9.9.9", stats: v === undefined ? {} : { [stat?.stat ?? ""]: v } },
    ]),
  );
  return { guide: { progression: { stages } }, results } as unknown as GuideView;
}

describe("power curve", () => {
  it("names every stage on the axis with its level band and marks the picked one", () => {
    if (stat === undefined) throw new Error("config has no emphasised stat");
    const { container } = render(<PowerCurve view={viewOf([10, 20, 30])} selected="s1" />);
    expect(screen.getAllByText("Fixture stage 2").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lv 11–20").length).toBeGreaterThan(0);
    const current = container.querySelector(".power-curve__stage--current");
    expect(current?.textContent).toContain("Fixture stage 2");
    expect(current?.textContent).toContain("20");
  });

  it("leaves a stage without a result as a gap, never as zero", () => {
    const { container } = render(<PowerCurve view={viewOf([10, undefined, 30])} />);
    const stages = container.querySelectorAll(".power-curve__stage");
    expect(stages[1]?.querySelector("circle")).toBeNull();
    expect(stages[1]?.querySelector(".power-curve__value")).toBeNull();
  });

  it("draws the minions' damage instead of the player's own 0 for a minion build", () => {
    const own = GUIDE_STATS.stats.find((s) => s.hideWhenReported !== undefined);
    const minion = GUIDE_STATS.stats.find((s) => s.stat === own?.hideWhenReported);
    if (own?.hideWhenReported === undefined || minion === undefined)
      throw new Error("config has no stat that the minion stat hides");
    const view = viewOf([10, 20]);
    const results = Object.fromEntries(
      Object.keys(view.results).map((id, i) => [
        id,
        { pobVersion: "v9.9.9", stats: { [own.stat]: 0, [minion.stat]: (i + 1) * 5000 } },
      ]),
    );
    render(<PowerCurve view={{ ...view, results } as unknown as GuideView} />);
    expect(screen.queryByText(own.label)).toBeNull();
    expect(screen.getByText(minion.label)).toBeTruthy();
    expect(screen.getAllByText("10K").length).toBeGreaterThan(0);
  });
});
