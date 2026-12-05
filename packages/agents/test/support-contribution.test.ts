import { describe, expect, it } from "vitest";
import type { BuildState } from "@astrolabe/contracts/build";
import { Gem } from "@astrolabe/contracts/catalog";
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
  const tiers = { namePattern: "^(.*\\S)\\s+(?:I|II|III)$", minRelativeChange: 0.05 };
  const tierCfg = { ...cfg, tiers };
  const entry = (id: string, name: string, requiredLevel = 0) => ({
    kind: "gem" as const,
    id,
    entity: Gem.parse({
      id,
      name,
      kind: "Support",
      tags: [],
      description: "A fantasy support.",
      levels: [
        {
          level: 1,
          requirements: { level: requiredLevel, attributes: { str: 0, dex: 0, int: 0 } },
          stats: {},
          statSetTexts: [],
        },
      ],
    }),
  });
  const entries = [
    entry("Tier1", "Fury I"),
    entry("Tier2", "Fury II"),
    entry("Tier3", "Fury III"),
    entry("Late", "Late I"),
    entry("Late2", "Late II", 99),
    entry("Other", "Fury Of Rage"),
    entry("Plain", "Plain Support"),
  ];
  const gems = entries.map((e) => e.entity);
  const catalog = { list: () => entries } as never;

  /** Fantasy engine: Tier2 +50 Dps, Tier3 +100 Dps but half the Ehp, Late II +50 Dps. */
  function tierCalc(opts: { failOn?: string; boss?: Record<string, number> } = {}): CalcPort {
    const results = new Map<string, Record<string, number>>();
    let n = 0;
    return {
      engine: "fake",
      calculate: ({ state: s, profiles }) => {
        const ids: string[] = s.skills.flatMap((x) => x.supports.map((g) => g.gemId));
        const out: Record<string, unknown> = {};
        for (const p of profiles) {
          if (opts.failOn !== undefined && ids.includes(opts.failOn)) {
            out[p] = { status: "failed", error: { code: "x", message: "boom" } };
            continue;
          }
          const dps =
            100 +
            (ids.includes("Tier2") ? 50 : 0) +
            (ids.includes("Tier3") ? 100 : 0) +
            (ids.includes("Late2") ? 50 : 0) +
            (ids.includes("Tier2") ? (opts.boss?.[p] ?? 0) : 0);
          const id = `calc-${(n += 1)}`;
          results.set(id, { Dps: dps, Ehp: ids.includes("Tier3") ? 5 : 10 });
          out[p] = { status: "ok", calcId: id };
        }
        return Promise.resolve(out as never);
      },
      getResult: (id) => Promise.resolve({ stats: results.get(id) } as never),
    };
  }
  const setupOf = (supports: string[], role = "main") =>
    ({
      skills: [{ key: "main", role, gem: gem("Main"), supports: supports.map(gem) }],
    }) as never as BuildState;
  const run = async (state: BuildState, calc: CalcPort, profiles = ["map"], c = tierCfg) =>
    betterTierFindings(
      calc,
      catalog,
      state,
      profiles as never,
      c,
      80,
      20,
      await calc.calculate({ state, profiles: profiles as never }),
    );

  it("finds the other tiers by the configured name pattern only", () => {
    expect(tierSiblings(gems, "Tier1" as never, tiers).map((g) => g.id)).toEqual([
      "Tier2",
      "Tier3",
    ]);
    expect(tierSiblings(gems, "Tier2" as never, tiers).map((g) => g.id)).toEqual([
      "Tier1",
      "Tier3",
    ]);
    expect(tierSiblings(gems, "Plain" as never, tiers)).toEqual([]);
    expect(tierSiblings(gems, "Unknown" as never, tiers)).toEqual([]);
  });

  it("sends back a support whose other tier is measured better and names only that tier", async () => {
    const findings = await run(setupOf(["Tier1"]), tierCalc());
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

  it("accepts the best tier, skills outside the checked roles and a missing tier setting", async () => {
    expect(await run(setupOf(["Tier2"]), tierCalc())).toEqual([]);
    expect(await run(setupOf(["Tier1"], "utility"), tierCalc())).toEqual([]);
    expect(await run(setupOf(["Tier1"]), tierCalc(), ["map"], cfg as never)).toEqual([]);
  });

  it("needs a gain above the tier share in every profile", async () => {
    // Tier2 adds 50 on 100 (50%) in "map", but loses 60 in "boss": not better in every profile.
    const calc = tierCalc({ boss: { boss: -60 } });
    expect(await run(setupOf(["Tier1"]), calc, ["map", "boss"])).toEqual([]);
    // Below the share (5%): Tier2 +4 on 100 does not count.
    const small = tierCalc({ boss: { map: -46 } });
    expect(await run(setupOf(["Tier1"]), small)).toEqual([]);
  });

  it("warns instead of reading a failed calculation as no better", async () => {
    const findings = await run(setupOf(["Tier1"]), tierCalc({ failOn: "Tier2" }));
    expect(findings.map((f) => [f.code, f.severity, f.path])).toEqual([
      ["support_tier_unmeasured", "warning", "/skills/0/supports/0/gemId"],
    ]);
    expect(findings[0]?.message).toContain("Fury II");
    expect(findings[0]?.message).toContain("boom");
  });

  it("skips a tier that is already in the setup or that the character cannot use", async () => {
    expect(await run(setupOf(["Tier1", "Tier2", "Tier3"]), tierCalc())).toEqual([]);
    expect(await run(setupOf(["Late"]), tierCalc())).toEqual([]);
  });
});
