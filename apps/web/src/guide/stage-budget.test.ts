import { describe, expect, it } from "vitest";
import type { GuideView } from "@astrolabe/contracts/guide";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import { budgetTierOf, stageSpan, stagesOfTier } from "./stage-budget";

const view = {
  guide: {
    request: { budget: { leveling: "start", endgame: "mid" } },
    gear: { tiers: [{ budgetTier: "start" }, { budgetTier: "mid" }] },
  },
} as unknown as GuideView;

const stage = (key: string, kind: "campaign" | "endgame", budgetTier?: string) =>
  ({
    key,
    label: key,
    kind,
    ...(budgetTier === undefined ? {} : { budgetTier }),
  }) as ProgressionStage;

describe("budget tier of a stage", () => {
  it("takes the stage's own tier first, then the request's budget by stage kind", () => {
    expect(budgetTierOf(stage("a", "campaign", "mid"), view)).toBe("mid");
    expect(budgetTierOf(stage("a", "campaign"), view)).toBe("start");
    expect(budgetTierOf(stage("e", "endgame"), view)).toBe("mid");
  });

  it("gives no tier the gear plan does not contain, and none without a stage", () => {
    expect(budgetTierOf(stage("a", "campaign", "high"), view)).toBeUndefined();
    expect(budgetTierOf(undefined, view)).toBeUndefined();
  });

  it("names the stages of a tier as a span", () => {
    const stages = [
      stage("Act 1", "campaign"),
      stage("Act 5", "campaign"),
      stage("End", "endgame"),
    ];
    expect(stageSpan(stagesOfTier("start", stages, view))).toBe("Act 1 – Act 5");
    expect(stageSpan(stagesOfTier("mid", stages, view))).toBe("End");
    expect(stageSpan(stagesOfTier("none", stages, view))).toBeUndefined();
  });
});
