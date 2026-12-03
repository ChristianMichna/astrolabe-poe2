import { describe, expect, it } from "vitest";
import { PriorityConfig } from "@astrolabe/contracts/build";
import { GOALS, goalChoices, goalSettings } from "./goals";

// Fixture sliders and goals (fantasy metrics); the shipped config is only checked for its shape.
const config = PriorityConfig.parse({
  version: "fixture-1",
  sliders: [
    { id: "a", label: "Alpha", description: "Raises M1.", metrics: { M1: 1 }, default: 100 },
    { id: "b", label: "Beta", description: "Raises M2.", metrics: { M2: 1 }, default: 0 },
  ],
  goals: [
    {
      id: "boss",
      label: "Boss",
      description: "d",
      brief: "Boss brief.",
      priorities: { a: 100, b: 40 },
      focus: "bossing",
    },
    {
      id: "clear",
      label: "Clear",
      description: "d",
      brief: "Clear brief.",
      priorities: { a: 60 },
      focus: "mapping",
    },
    {
      id: "easy",
      label: "Easy",
      description: "d",
      brief: "Easy brief.",
      complexityTolerance: "low",
    },
  ],
});

describe("goalSettings", () => {
  it("keeps the defaults without goals", () => {
    expect(goalSettings([], config)).toEqual({
      priorities: { a: 100, b: 0 },
      focus: "allround",
      complexityTolerance: "medium",
    });
  });

  it("takes one goal's sliders and focus", () => {
    expect(goalSettings(["boss"], config)).toEqual({
      priorities: { a: 100, b: 40 },
      focus: "bossing",
      complexityTolerance: "medium",
    });
  });

  it("averages the sliders of weighing goals, falls back to all-round on differing focus", () => {
    expect(goalSettings(["boss", "clear", "easy"], config)).toEqual({
      priorities: { a: 80, b: 20 },
      focus: "allround",
      complexityTolerance: "low",
    });
  });

  it("refuses a goal the config does not know", () => {
    expect(() => goalSettings(["nope"], config)).toThrow(/nope/);
  });
});

describe("goalChoices", () => {
  it("records id, label and brief as the player saw them", () => {
    expect(goalChoices(["easy"], config)).toEqual([
      { id: "easy", label: "Easy", brief: "Easy brief." },
    ]);
  });

  it("works with every shipped goal", () => {
    expect(GOALS.length).toBeGreaterThan(0);
    for (const g of GOALS) expect(() => goalSettings([g.id])).not.toThrow();
  });
});
