import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GearPlan } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { GearEndgameNumbers, isEndgameGearTier } from "./GearEndgameNumbers";
import { GUIDE_STATS, GuideStatsConfig } from "../guide/guide-stats";
import raw from "../../../../config/web/guide-stats.json";

afterEach(cleanup);

// Profiles, stats and labels come from config/web/guide-stats.json; values are calc-fake fantasy.
const extra = GUIDE_STATS.endgameGearProfiles[0];
const stat = GUIDE_STATS.stats.find((s) => s.onlyWhenReported !== true && s.emphasis === true);

function tierWith(calcs: Record<string, unknown>): GearPlan["tiers"][number] {
  return { budgetTier: "fixture-top", slots: [], calcs, upgradeOrder: [] } as never;
}

const view = {
  catalogReleaseId: "fixture-release",
  results: {
    "calc-x": {
      pobVersion: "v0.0.0-calc-fake",
      dataReleaseId: "fixture-release",
      calcProfile: extra?.profile ?? "",
      stats: { [stat?.stat ?? ""]: 2222 },
    },
  },
} as unknown as GuideView;

describe("endgame gear numbers", () => {
  it("shows the stored numbers under the configured label, saying which gear measured them", () => {
    if (extra === undefined || stat === undefined) throw new Error("config has no extra profile");
    render(
      <GearEndgameNumbers
        tier={tierWith({ [extra.profile]: { status: "ok", calcId: "calc-x" } })}
        view={view}
      />,
    );
    expect(screen.getByText(extra.label)).toBeTruthy();
    expect(
      screen.getByText(`Profile ${extra.profile} · measured with the fixture-top gear`),
    ).toBeTruthy();
    expect(screen.getByText(stat.label)).toBeTruthy();
    expect(screen.getByText("2,222")).toBeTruthy();
  });

  it("says failed with its code, or not calculated, and never shows a number", () => {
    if (extra === undefined || stat === undefined) throw new Error("config has no extra profile");
    const failed = render(
      <GearEndgameNumbers
        tier={tierWith({
          [extra.profile]: {
            status: "failed",
            error: { code: "calc_missing", message: "No result." },
          },
        })}
        view={view}
      />,
    );
    expect(screen.getByText("Calculation failed (calc_missing): No result.")).toBeTruthy();
    expect(screen.queryByText(stat.label)).toBeNull();
    expect(failed.container.textContent).not.toMatch(/\d,\d{3}|\b0\b/);
    cleanup();
    const missing = render(<GearEndgameNumbers tier={tierWith({})} view={view} />);
    expect(
      screen.getByText(
        `Not calculated: this guide has no ${extra.profile} measurement of this gear.`,
      ),
    ).toBeTruthy();
    expect(missing.container.textContent).not.toMatch(/\b0\b/);
  });
});

describe("guide-stats config", () => {
  it("accepts only calc profiles that exist in config/calc-profiles/", () => {
    expect(GuideStatsConfig.safeParse(raw).success).toBe(true);
    const unknown = {
      ...raw,
      endgameGearProfiles: [{ profile: "not-a-profile", label: "Fixture" }],
    };
    expect(GuideStatsConfig.safeParse(unknown).success).toBe(false);
    expect(GuideStatsConfig.safeParse({ ...raw, calcProfiles: ["not-a-profile"] }).success).toBe(
      false,
    );
  });

  it("belongs to the last gear tier only, never to an earlier budget tier", () => {
    const tiers = [tierWith({}), { ...tierWith({}), budgetTier: "fixture-next" }];
    expect(isEndgameGearTier(tiers, "fixture-next")).toBe(true);
    expect(isEndgameGearTier(tiers, "fixture-top")).toBe(false);
    expect(isEndgameGearTier([], "fixture-top")).toBe(false);
  });
});
