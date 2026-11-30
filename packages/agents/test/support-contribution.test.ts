import { describe, expect, it } from "vitest";
import type { BuildState } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { CalcPort } from "../src/ports.js";
import {
  changedMetrics,
  gearedEndgame,
  noEffectFindings,
  supportContributions,
  supportsContext,
  supportsStep,
  SupportReport,
} from "../src/stages/support-contribution.js";

const cfg = { metrics: ["Dps", "Ehp"], minRelativeChange: 0.01, roles: ["main" as const] };
const gem = (id: string) => ({ gemId: id, level: 1, quality: 0 });
const state = {
  skills: [
    { key: "main", role: "main", gem: gem("Main"), supports: [gem("Helps"), gem("Dead")] },
    { key: "aux", role: "buff", gem: gem("Aux"), supports: [gem("Guards")] },
  ],
} as never as BuildState;

/** Fantasy engine: each support adds to one stat; "Dead" adds nothing. */
function fakeCalc(fail?: string): CalcPort {
  const results = new Map<string, Record<string, number>>();
  let n = 0;
  return {
    engine: "fake",
    calculate: ({ state: s, profiles }) => {
      const supports: string[] = s.skills.flatMap((x) => x.supports.map((g) => g.gemId));
      const stats = {
        Dps: 100 + (supports.includes("Helps") ? 50 : 0),
        Ehp: 10 + (supports.includes("Guards") ? 5 : 0),
      };
      const out: Record<string, unknown> = {};
      for (const p of profiles) {
        if (fail !== undefined && p === fail && !supports.includes("Dead")) {
          out[p] = { status: "failed", error: { code: "x", message: "boom" } };
          continue;
        }
        const id = `calc-${(n += 1)}`;
        results.set(id, stats);
        out[p] = { status: "ok", calcId: id };
      }
      return Promise.resolve(out as never);
    },
    getResult: (id) => {
      const stats = results.get(id);
      return Promise.resolve(stats === undefined ? undefined : ({ stats } as never));
    },
  };
}

describe("support contribution", () => {
  it("counts a metric as changed above the share and when it is missing on one side", () => {
    expect(
      changedMetrics({ Dps: 100, Ehp: 10 }, { Dps: 100.5, Ehp: 5 }, cfg.metrics, 0.01),
    ).toEqual(["Ehp"]);
    expect(changedMetrics({ Dps: 1 }, {}, ["Dps", "Ehp"], 0.01)).toEqual(["Dps"]);
  });

  it("measures each support once without it and names what it changes", async () => {
    const out = await supportContributions(fakeCalc(), state, ["map"] as never, cfg);
    expect(
      out.map((c) => [
        c.skill,
        c.gemId,
        c.profiles[0]?.status === "measured" && c.profiles[0].changed,
      ]),
    ).toEqual([
      ["main", "Helps", ["Dps"]],
      ["main", "Dead", []],
      ["aux", "Guards", ["Ehp"]],
    ]);
  });

  it("sends back only a support that changes nothing in every measured profile", async () => {
    const out = await supportContributions(fakeCalc(), state, ["map"] as never, cfg);
    expect(noEffectFindings(out, state, cfg.roles)).toEqual([
      expect.objectContaining({
        code: "support_no_effect",
        path: "/skills/0/supports/1/gemId",
        entity: { kind: "gem", id: "Dead" },
      }),
    ]);
  });

  it("measures but never sends back supports of skills outside the checked roles", async () => {
    const utility = {
      skills: [{ key: "wall", role: "utility", gem: gem("Wall"), supports: [gem("Dead")] }],
    } as never as BuildState;
    const out = await supportContributions(fakeCalc(), utility, ["map"] as never, cfg);
    expect(out).toHaveLength(1);
    expect(noEffectFindings(out, utility, cfg.roles)).toEqual([]);
  });

  it("never reads a failed calculation as no change", async () => {
    const out = await supportContributions(fakeCalc("boss"), state, ["map", "boss"] as never, cfg);
    expect(out[1]?.profiles.find((p) => p.profile === "boss")).toMatchObject({
      status: "unmeasured",
    });
    // The dead support is unmeasured in one profile, so it is not sent back on a guess.
    expect(noEffectFindings(out, state, cfg.roles)).toEqual([]);
  });

  it("dresses the endgame build in the highest gear tier", () => {
    const gear = {
      tiers: [
        { budgetTier: "start", slots: [{ slot: "Helmet", target: { kind: "unique", id: "a" } }] },
        { budgetTier: "end", slots: [{ slot: "Helmet", target: { kind: "unique", id: "b" } }] },
      ],
    } as never;
    expect(gearedEndgame(state, gear).items).toEqual([
      { slot: "Helmet", item: { kind: "unique", id: "b" } },
    ]);
  });

  it("schedules the measurement once and hands the writers a readable report", async () => {
    expect(supportsStep(cfg, ["map"] as never, undefined, state)).toMatchObject({
      kind: "job",
      key: "S9.supports",
    });
    expect(supportsStep(cfg, ["map"] as never, { status: "unavailable", reason: "x" }, state)).toBe(
      undefined,
    );
    expect(supportsStep(undefined, ["map"] as never, undefined, state)).toBeUndefined();
    const step = supportsStep(cfg, ["map"] as never, undefined, state);
    if (step?.kind !== "job") throw new Error("expected a job");
    const report = SupportReport.parse(
      await step.run({ calc: fakeCalc() } as never as PipelineContext),
    );
    expect(report.status === "measured" && report.supports).toHaveLength(3);
    expect(supportsContext(undefined)).toMatchObject({ status: "unavailable" });
  });
});
