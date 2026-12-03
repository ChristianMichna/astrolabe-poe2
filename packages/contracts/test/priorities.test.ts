import { describe, expect, it } from "vitest";
import { BuildRequest, PriorityConfig, Priorities } from "../src/build/index.js";
import { readFileSync } from "node:fs";

const raw: unknown = JSON.parse(
  readFileSync(new URL("../../../config/agents/priorities.json", import.meta.url), "utf8"),
);

const request = {
  dataReleaseId: "poe2-0.1.0+r1",
  skillIdea: "fixture idea",
  mode: { hardcore: false, ssf: false },
  budget: { leveling: "start", endgame: "mid" },
  preferences: { focus: "allround", complexityTolerance: "medium" },
};

describe("Priorities", () => {
  it("defaults to no sliders, so the configured objective applies", () => {
    expect(BuildRequest.parse(request).preferences.priorities).toEqual({});
  });

  it("accepts slider positions from 0 to 100 and a request without pace", () => {
    const r = BuildRequest.parse({
      ...request,
      preferences: { ...request.preferences, priorities: { damage: 0, survivability: 100 } },
    });
    expect(r.preferences.priorities).toEqual({ damage: 0, survivability: 100 });
    expect(r.preferences.pace).toBeUndefined();
  });

  it("rejects positions outside 0..100, fractions and ids that are not config ids", () => {
    expect(Priorities.safeParse({ damage: 101 }).success).toBe(false);
    expect(Priorities.safeParse({ damage: -1 }).success).toBe(false);
    expect(Priorities.safeParse({ damage: 12.5 }).success).toBe(false);
    expect(Priorities.safeParse({ Damage: 10 }).success).toBe(false);
  });

  it("rejects sliders that are all at zero", () => {
    expect(Priorities.safeParse({ damage: 0, survivability: 0 }).success).toBe(false);
  });
});

describe("PriorityConfig", () => {
  const slider = {
    id: "damage",
    label: "Damage",
    description: "Raises damage.",
    metrics: { CombinedDPS: 1 },
    default: 100,
  };

  it("parses the shipped config", () => {
    expect(PriorityConfig.parse(raw).sliders.length).toBeGreaterThan(0);
  });

  it("rejects duplicate ids, sliders without metrics and all-zero defaults", () => {
    const base = { version: "t", sliders: [slider] };
    expect(PriorityConfig.safeParse(base).success).toBe(true);
    expect(PriorityConfig.safeParse({ ...base, sliders: [slider, slider] }).success).toBe(false);
    expect(
      PriorityConfig.safeParse({ ...base, sliders: [{ ...slider, metrics: {} }] }).success,
    ).toBe(false);
    expect(
      PriorityConfig.safeParse({ ...base, sliders: [{ ...slider, default: 0 }] }).success,
    ).toBe(false);
    expect(
      PriorityConfig.safeParse({ ...base, sliders: [{ ...slider, metrics: { CombinedDPS: 0 } }] })
        .success,
    ).toBe(false);
  });
});

describe("playstyle goals (0.53.0)", () => {
  const slider = {
    id: "damage",
    label: "Damage",
    description: "Raises damage.",
    metrics: { CombinedDPS: 1 },
    default: 100,
  };
  const goal = {
    id: "fixture-goal",
    label: "Fixture goal",
    description: "A goal for the test.",
    brief: "Weigh the fixture.",
    priorities: { damage: 80 },
    focus: "bossing",
  };

  it("parses goals and rejects duplicates or sliders the config lacks", () => {
    const base = { version: "t", sliders: [slider] };
    expect(PriorityConfig.parse(base).goals).toEqual([]);
    expect(PriorityConfig.safeParse({ ...base, goals: [goal] }).success).toBe(true);
    expect(PriorityConfig.safeParse({ ...base, goals: [goal, goal] }).success).toBe(false);
    expect(
      PriorityConfig.safeParse({ ...base, goals: [{ ...goal, priorities: { other: 10 } }] })
        .success,
    ).toBe(false);
  });

  it("ships goals in the config", () => {
    expect(PriorityConfig.parse(raw).goals.length).toBeGreaterThan(0);
  });

  it("records picked goals in the request, each once and at most three", () => {
    const choice = (id: string) => ({ id, label: id, brief: "Brief." });
    const withGoals = (goals: unknown[]) => ({
      ...request,
      preferences: { ...request.preferences, goals },
    });
    expect(BuildRequest.parse(request).preferences.goals).toEqual([]);
    expect(BuildRequest.safeParse(withGoals([choice("a"), choice("b")])).success).toBe(true);
    expect(BuildRequest.safeParse(withGoals([choice("a"), choice("a")])).success).toBe(false);
    expect(BuildRequest.safeParse(withGoals(["a", "b", "c", "d"].map(choice))).success).toBe(false);
  });
});
