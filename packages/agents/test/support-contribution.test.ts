import { describe, expect, it } from "vitest";
import type { BuildState } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { CalcPort } from "../src/ports.js";
import {
  betterTierFindings,
  changedMetrics,
  gearedEndgame,
  noEffectFindings,
  supportContributions,
  supportsContext,
  supportsStep,
  SupportReport,
  tierSiblings,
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
    // The dead support is unmeasured in one profile: a warning, never sent back on a guess.
    expect(noEffectFindings(out, state, cfg.roles).map((f) => [f.code, f.severity])).toEqual([
      ["support_unmeasured", "warning"],
    ]);
  });

  it("counts a profile without any tracked stat as unmeasured and only warns", async () => {
    const blind = { metrics: ["Other"], minRelativeChange: 0.01, roles: ["main" as const] };
    const out = await supportContributions(fakeCalc(), state, ["map"] as never, blind);
    expect(out[1]?.profiles[0]).toMatchObject({ status: "unmeasured" });
    expect(noEffectFindings(out, state, blind.roles).map((f) => [f.code, f.severity])).toEqual([
      ["support_unmeasured", "warning"],
      ["support_unmeasured", "warning"],
    ]);
  });

  it("points the finding at the slot even when the same gem sits twice", async () => {
    const twice = {
      skills: [
        { key: "main", role: "main", gem: gem("Main"), supports: [gem("Dead"), gem("Dead")] },
      ],
    } as never as BuildState;
    const out = await supportContributions(fakeCalc(), twice, ["map"] as never, cfg);
    expect(noEffectFindings(out, twice, cfg.roles).map((f) => f.path)).toEqual([
      "/skills/0/supports/0/gemId",
      "/skills/0/supports/1/gemId",
    ]);
  });

  it("reuses the outcomes of the full build the caller already has", async () => {
    const calc = fakeCalc();
    let calls = 0;
    const counting: CalcPort = {
      ...calc,
      calculate: (input) => {
        calls += 1;
        return calc.calculate(input);
      },
    };
    const full = await calc.calculate({ state, profiles: ["map"] as never });
    await supportContributions(counting, state, ["map"] as never, cfg, full);
    expect(calls).toBe(3);
  });

  it("says so when the gear plan has no tier", async () => {
    expect(gearedEndgame(state, { tiers: [] } as never)).toBeUndefined();
    const step = supportsStep(cfg, ["map"] as never, undefined, undefined);
    if (step?.kind !== "job") throw new Error("expected a job");
    expect(await step.run({ calc: fakeCalc() } as never as PipelineContext)).toMatchObject({
      status: "unavailable",
    });
  });

  it("dresses the endgame build in the highest gear tier", () => {
    const gear = {
      tiers: [
        { budgetTier: "start", slots: [{ slot: "Helmet", target: { kind: "unique", id: "a" } }] },
        { budgetTier: "end", slots: [{ slot: "Helmet", target: { kind: "unique", id: "b" } }] },
      ],
    } as never;
    expect(gearedEndgame(state, gear)?.items).toEqual([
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

describe("support tiers", () => {
  const entry = (
    id: string,
    name: string,
    levels = [{ level: 1, requirements: { level: 0 } }],
  ) => ({
    ref: { kind: "gem" as const, id },
    entity: {
      id,
      name,
      kind: "Support",
      tags: [],
      description: "A fantasy support.",
      levels: levels.map((l) => ({
        level: l.level,
        requirements: { level: l.requirements.level, attributes: { str: 0, dex: 0, int: 0 } },
        stats: {},
        statSetTexts: [],
      })),
    },
  });
  const entries = [
    entry("Tier1", "Fury I"),
    entry("Tier2", "Fury II"),
    entry("Tier3", "Fury III"),
    entry("Other", "Fury Of Rage"),
    entry("Plain", "Plain Support"),
  ];
  const catalog = {
    get: (ref: { id: string }) => entries.find((e) => e.ref.id === ref.id),
    list: () => entries,
  } as never;

  it("finds the other tiers by name only and skips gems without a tier suffix", () => {
    expect(tierSiblings(catalog, "Tier1" as never).map((g) => g.id)).toEqual(["Tier2", "Tier3"]);
    expect(tierSiblings(catalog, "Tier2" as never).map((g) => g.id)).toEqual(["Tier1", "Tier3"]);
    expect(tierSiblings(catalog, "Plain" as never)).toEqual([]);
    expect(tierSiblings(catalog, "Unknown" as never)).toEqual([]);
  });

  /** Tier2 adds damage, Tier3 adds damage but loses defence, Tier1 is the base. */
  function tierCalc(): CalcPort {
    const results = new Map<string, Record<string, number>>();
    let n = 0;
    return {
      engine: "fake",
      calculate: ({ state: s, profiles }) => {
        const ids: string[] = s.skills.flatMap((x) => x.supports.map((g) => g.gemId));
        const stats = {
          Dps: ids.includes("Tier2") ? 150 : ids.includes("Tier3") ? 200 : 100,
          Ehp: ids.includes("Tier3") ? 5 : 10,
        };
        const out: Record<string, unknown> = {};
        for (const p of profiles) {
          const id = `calc-${(n += 1)}`;
          results.set(id, stats);
          out[p] = { status: "ok", calcId: id };
        }
        return Promise.resolve(out as never);
      },
      getResult: (id) => Promise.resolve({ stats: results.get(id) } as never),
    };
  }
  const tiered = {
    skills: [{ key: "main", role: "main", gem: gem("Main"), supports: [gem("Tier1")] }],
  } as never as BuildState;

  it("sends back a support whose other tier is measured better and names only that tier", async () => {
    const calc = tierCalc();
    const full = await calc.calculate({ state: tiered, profiles: ["map"] as never });
    const findings = await betterTierFindings(
      calc,
      catalog,
      tiered,
      ["map"] as never,
      cfg,
      80,
      20,
      full,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: "support_tier_better",
      severity: "error",
      path: "/skills/0/supports/0/gemId",
      entity: { kind: "gem", id: "Tier1" },
    });
    expect(findings[0]?.message).toContain("Fury II");
    expect(findings[0]?.message).not.toContain("Fury III");
  });

  it("accepts the best tier and ignores skills outside the checked roles", async () => {
    const best = {
      skills: [{ key: "main", role: "main", gem: gem("Main"), supports: [gem("Tier2")] }],
    } as never as BuildState;
    const calc = tierCalc();
    const full = await calc.calculate({ state: best, profiles: ["map"] as never });
    expect(
      await betterTierFindings(calc, catalog, best, ["map"] as never, cfg, 80, 20, full),
    ).toEqual([]);
    const utility = {
      skills: [{ key: "u", role: "utility", gem: gem("Main"), supports: [gem("Tier1")] }],
    } as never as BuildState;
    const fullU = await calc.calculate({ state: utility, profiles: ["map"] as never });
    expect(
      await betterTierFindings(calc, catalog, utility, ["map"] as never, cfg, 80, 20, fullU),
    ).toEqual([]);
  });
});
