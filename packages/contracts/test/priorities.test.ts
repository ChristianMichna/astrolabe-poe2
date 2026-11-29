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
