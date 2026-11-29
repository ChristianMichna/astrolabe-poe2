import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PriorityConfig } from "@astrolabe/contracts/build";
import { StageConfig } from "../src/config.js";
import { withMinionStats } from "../src/minion-stats.js";
import type { PipelineContext } from "../src/pipeline.js";
import { createForgePipeline } from "../src/pipeline-forge.js";
import { priorityWeights, requestWeights, withPriorityWeights } from "../src/priorities.js";

const read = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../config/agents/${file}`, import.meta.url), "utf8"));

// Fixture sliders with fantasy metric names (no game facts in logic tests).
const config = PriorityConfig.parse({
  version: "fixture-1",
  sliders: [
    { id: "a", label: "A", description: "Raises M1.", metrics: { M1: 1 }, default: 100 },
    { id: "b", label: "B", description: "Raises M2.", metrics: { M2: 1 }, default: 40 },
    {
      id: "c",
      label: "C",
      description: "Raises M2 and M3.",
      metrics: { M2: 0.5, M3: 2 },
      default: 0,
    },
  ],
});

describe("priorityWeights", () => {
  it("is undefined without positions, so the configured objectives apply", () => {
    expect(priorityWeights(config, {})).toBeUndefined();
    expect(priorityWeights(undefined, {})).toBeUndefined();
  });

  it("scales each slider's metrics by its position over the highest position", () => {
    expect(priorityWeights(config, { a: 100, b: 40 })).toEqual({ M1: 1, M2: 0.4 });
    expect(priorityWeights(config, { a: 50, c: 100 })).toEqual({ M1: 0.5, M2: 0.5, M3: 2 });
  });

  it("only counts ratios: the same positions at another level give the same weights", () => {
    expect(priorityWeights(config, { a: 30, b: 30 })).toEqual(
      priorityWeights(config, { a: 90, b: 90 }),
    );
  });

  it("leaves out sliders at zero and sliders the request does not name", () => {
    expect(priorityWeights(config, { a: 0, b: 70 })).toEqual({ M2: 1 });
    expect(priorityWeights(config, { b: 70 })).toEqual({ M2: 1 });
  });

  it("refuses unknown sliders, a missing config and all-zero positions", () => {
    expect(() => priorityWeights(config, { z: 10 })).toThrow(/z/);
    expect(() => priorityWeights(undefined, { a: 10 })).toThrow(/no priority sliders/);
    expect(() => priorityWeights(config, { a: 0 })).toThrow(/zero/);
  });
});

describe("the shipped sliders", () => {
  const stages = StageConfig.parse(read("stages.json"));
  const sliders = PriorityConfig.parse(read("priorities.json"));

  it("start at the configured objective weights of every stage", () => {
    const defaults = Object.fromEntries(sliders.sliders.map((s) => [s.id, s.default]));
    const weights = priorityWeights(sliders, defaults);
    expect(weights).toEqual(stages.s3.objective.weights);
    expect(weights).toEqual(stages.s5?.objective.weights);
    expect(weights).toEqual(stages.s6?.objective.weights);
    expect(weights).toEqual(stages.s7?.objective.weights);
    // The sliders replace the per-tier upgrade weights too, so a tier tuned apart from the
    // defaults would be overridden by every run from the form; keep them equal or say so.
    for (const tier of Object.values(stages.s7?.nextUpgrades?.tiers ?? {})) {
      expect(weights).toEqual(tier.weights);
    }
  });

  it("are named in stages.json, so the server reads them", () => {
    expect(stages.prioritiesFile).toBe("priorities.json");
  });
});

describe("withPriorityWeights", () => {
  const stages = StageConfig.parse(read("stages.json"));

  it("replaces the weights of every objective and upgrade list, keeps floors and profiles", () => {
    const out = withPriorityWeights(stages, { M1: 1, M2: 0.25 });
    for (const objective of [out.s3.objective, out.s5?.objective, out.s6?.objective]) {
      expect(objective?.weights).toEqual({ M1: 1, M2: 0.25 });
    }
    expect(out.s5?.objective.floors).toEqual(stages.s5?.objective.floors);
    expect(out.s7?.objective).toEqual({ ...stages.s7?.objective, weights: { M1: 1, M2: 0.25 } });
    for (const tier of Object.values(out.s7?.nextUpgrades?.tiers ?? {})) {
      expect(tier.weights).toEqual({ M1: 1, M2: 0.25 });
    }
    expect(out.s10).toEqual(stages.s10);
  });

  it("returns the config unchanged without weights", () => {
    expect(withPriorityWeights(stages, undefined)).toBe(stages);
  });

  it("lets the minion map translate the player's weights afterwards", () => {
    const minion = { skillKinds: ["k"], statMap: { M1: "MinionM1" } };
    const out = withMinionStats(withPriorityWeights(stages, { M1: 1, M2: 0.5 }), minion);
    expect(out.s7?.objective.weights).toEqual({ MinionM1: 1, M2: 0.5 });
  });

  it("reads the positions of a run's request", () => {
    expect(
      requestWeights({ priorities: config }, { preferences: { priorities: { b: 10 } } } as never),
    ).toEqual({ M2: 1 });
  });
});

describe("forge pipeline", () => {
  it("stops at the start when the request sets sliders the config does not know", () => {
    const cfg = { s2: { candidateCount: 1 }, priorities: config } as unknown as StageConfig;
    const plan = (priorities: Record<string, number>) =>
      createForgePipeline(cfg).plan({
        run: {
          request: { budget: { leveling: "x", endgame: "x" }, preferences: { priorities } },
          interventions: [],
        },
        result: () => undefined,
        latest: () => undefined,
      } as never as PipelineContext);
    expect(plan({ unknown: 50 })).toMatchObject({
      kind: "blocked",
      error: { code: "invalid_priorities" },
    });
    expect(plan({ a: 50 })).not.toMatchObject({ kind: "blocked" });
  });
});
