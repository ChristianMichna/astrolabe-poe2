import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import {
  CRITIC_SECTIONS,
  CriticVerdict,
  afterReport,
  reportIsCurrent,
  type GuideDraft,
  assembleDraft,
  criticContext,
  criticGate,
  criticRoundsUsedUp,
  criticTask,
  draftEntities,
  runGates,
} from "../src/stages/s10-validate.js";

const text = [{ type: "text" as const, text: "x" }];
const STATE = {
  classId: "Cls",
  ascendancyId: "Asc",
  level: 10,
  tree: { allocated: [{ nodeId: "N1", weaponSet: 0 }], ascendancy: ["N2"] },
  skills: [
    {
      key: "k",
      role: "main",
      gem: { gemId: "GemMain", level: 1, quality: 0 },
      supports: [{ gemId: "GemSup", level: 1, quality: 0 }],
    },
  ],
  items: [{ slot: "Ring 1", item: { kind: "unique", uniqueId: "U1" } }],
  config: {},
};
const stage = (over: object = {}) => ({
  key: "st1",
  state: STATE,
  allocationOrder: [],
  tasks: [],
  dangers: [],
  rationale: [],
  respecs: [],
  calcs: { mapping: { status: "ok", calcId: "c1" } },
  ...over,
});
const draft = (over: object = {}) =>
  ({
    request: { mainSkillId: "GemReq", exclusions: [{ kind: "mod", id: "ExMod" }] },
    summary: { classId: "Cls", ascendancyId: "Asc", mainSkillId: "GemMain" },
    progression: { stages: [stage({ allocationOrder: ["N3"] })] },
    gear: {
      tiers: [
        {
          budgetTier: "end",
          calcs: { mapping: { status: "ok", calcId: "c1" } },
          upgradeOrder: [],
          slots: [
            {
              slot: "Ring 1",
              acquisition: "craft",
              target: { kind: "crafted", baseItemId: "B", mods: [], socketables: [] },
              alternatives: [],
            },
          ],
        },
      ],
    },
    crafting: [
      {
        key: "S8.craft-end-ring-1",
        target: { kind: "unique", uniqueId: "T0" },
        start: { baseItemId: "S0", cost: { status: "uncalibrated", reason: "x" } },
        steps: [],
      },
    ],
    mechanics: { explanation: [{ type: "entity", ref: { kind: "gem", id: "G" } }], decisions: [] },
    playstyle: { bossMechanics: [] },
    atlas: { avoidMods: [{ modId: "M", reason: text }] },
    variants: [],
    research: [],
    ...over,
  }) as never as GuideDraft;
/** A tiny tree: class start S1 - N1, ascendancy start S2 - N2. */
const EDGES: Record<string, string[]> = {
  S1: ["N1"],
  N1: ["S1", "N3"],
  N3: ["N1"],
  N4: ["N1"], // listed on this side only
  N6: ["N7"],
  N7: ["N6"],
  S2: ["N2"],
  N2: ["S2"],
};
const ctx = (known: (id: string) => boolean = () => true) =>
  ({
    result: () => undefined,
    catalog: {
      dataReleaseId: "poe2-1.0.0+r1",
      get: (r: { id: string; kind?: string }) =>
        r.kind === "characterClass"
          ? { entity: { id: r.id, startNodeId: "S1" } }
          : r.kind === "ascendancy"
            ? { entity: r.id === "AscNoStart" ? { id: r.id } : { id: r.id, startNodeId: "S2" } }
            : r.kind === "passiveNode"
              ? { entity: { id: r.id, connections: EDGES[r.id] ?? [] } }
              : known(r.id)
                ? {
                    entity: {
                      id: r.id,
                      name: r.id,
                      kind: "skill",
                      tags: [],
                      levels: [
                        { level: 1, requirements: { level: 5, attributes: {} }, stats: {} },
                        { level: 2, requirements: { level: 50, attributes: {} }, stats: {} },
                      ],
                    },
                  }
                : undefined,
    },
  }) as never as PipelineContext;
const codes = async (d: GuideDraft, c = ctx(), cfg?: never) =>
  (await runGates(c, d, cfg)).flatMap((g) => g.findings.map((f) => `${g.gate}:${f.code}`));

describe("S10 gates", () => {
  it("warns about a section that was written without research, and only warns", async () => {
    const base = ctx() as never as Record<string, unknown>;
    const withResearch = {
      ...base,
      result: (key: string) =>
        key === "S9.research-playstyle" ? { webAccess: false, findings: [] } : undefined,
    } as never as PipelineContext;
    const gates = await runGates(withResearch, draft());
    const g7 = gates.find((g) => g.gate === "G7");
    const found = g7?.findings.find((f) => f.code === "research_unavailable");
    expect(found?.severity).toBe("warning");
    expect(found?.message).toContain("playstyle");
    expect(await codes(draft())).not.toContain("G7:research_unavailable");
  });

  it("collects the references of items, plans and prose", () => {
    const ids = draftEntities(draft()).map((e) => e.ref.id);
    expect(ids).toEqual(expect.arrayContaining(["B", "M", "G"]));
  });

  it("points into the item it found in a gear slot: target, minimum or alternative", () => {
    const slots = draft({
      gear: {
        tiers: [
          {
            budgetTier: "end",
            calcs: {},
            slots: [
              {
                slot: "Ring 1",
                acquisition: "craft",
                target: {
                  kind: "crafted",
                  baseItemId: "B",
                  mods: [{ modId: "M1" }],
                  socketables: [],
                },
                minimum: { kind: "unique", uniqueId: "U2" },
                alternatives: [{ kind: "unique", uniqueId: "U3" }],
              },
            ],
          },
        ],
      },
    });
    const at = draftEntities(slots)
      .filter((e) => e.path.startsWith("/gear/tiers/0/slots/0/"))
      .map((e) => [e.path, e.ref.id]);
    expect(at).toEqual([
      ["/gear/tiers/0/slots/0/target/baseItemId", "B"],
      ["/gear/tiers/0/slots/0/target/mods/0/modId", "M1"],
      ["/gear/tiers/0/slots/0/minimum/uniqueId", "U2"],
      ["/gear/tiers/0/slots/0/alternatives/0/uniqueId", "U3"],
    ]);
  });

  it("points into the items of the next upgrades list, with the slots that change along", () => {
    const tier = draft().gear.tiers[0];
    const withNext = draft({
      gear: {
        tiers: [
          {
            ...tier,
            nextUpgrades: {
              status: "ok",
              calcProfile: "mapping",
              metrics: ["CombinedDPS"],
              entries: [
                {
                  slot: "Weapon 1",
                  candidate: {
                    kind: "item",
                    fromTier: "mid",
                    item: {
                      kind: "crafted",
                      baseItemId: "NB",
                      mods: [{ modId: "NM" }],
                      socketables: [],
                    },
                    with: [
                      { slot: "Weapon 2", item: { kind: "unique", uniqueId: "NU" } },
                      { slot: "Ring 2" },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const at = draftEntities(withNext)
      .filter((e) => e.path.includes("/nextUpgrades/"))
      .map((e) => [e.path, e.ref.id]);
    expect(at).toEqual([
      ["/gear/tiers/0/nextUpgrades/entries/0/candidate/item/baseItemId", "NB"],
      ["/gear/tiers/0/nextUpgrades/entries/0/candidate/item/mods/0/modId", "NM"],
      ["/gear/tiers/0/nextUpgrades/entries/0/candidate/with/0/item/uniqueId", "NU"],
    ]);
  });

  it("finds nothing in a next upgrade without items, nor in an unavailable list", () => {
    const tier = draft().gear.tiers[0];
    const nextOf = (nextUpgrades: object) =>
      draftEntities(draft({ gear: { tiers: [{ ...tier, nextUpgrades }] } })).filter((e) =>
        e.path.includes("/nextUpgrades/"),
      );
    const empty = nextOf({
      status: "ok",
      calcProfile: "mapping",
      metrics: ["CombinedDPS"],
      entries: [
        {
          slot: "Weapon 1",
          candidate: { kind: "item", fromTier: "mid", with: [{ slot: "Weapon 2" }] },
        },
      ],
    });
    expect(empty).toEqual([]);
    const onlyWith = nextOf({
      status: "ok",
      calcProfile: "mapping",
      metrics: ["CombinedDPS"],
      entries: [
        {
          slot: "Weapon 1",
          candidate: {
            kind: "item",
            fromTier: "mid",
            with: [{ slot: "Weapon 2", item: { kind: "unique", uniqueId: "NU" } }],
          },
        },
      ],
    });
    expect(onlyWith.map((e) => e.path)).toEqual([
      "/gear/tiers/0/nextUpgrades/entries/0/candidate/with/0/item/uniqueId",
    ]);
    expect(nextOf({ status: "unavailable", reason: "no price book" })).toEqual([]);
  });

  it("covers research findings and the catalog sources of measured values", () => {
    const withResearch = draft({
      research: [
        {
          id: "r1",
          section: "summary",
          topic: "t",
          claim: [{ type: "entity", ref: { kind: "gem", id: "ClaimGem" } }],
          source: { url: "https://example.org/", title: "x", retrievedAt: "2026-11-28T00:00:00Z" },
          entities: [{ kind: "uniqueItem", id: "ResearchUnique" }],
        },
      ],
      crafting: [
        {
          key: "S8.craft-end-ring-1",
          target: { kind: "unique", uniqueId: "T0" },
          start: { baseItemId: "S0", cost: { status: "uncalibrated", reason: "x" } },
          steps: [
            {
              actionIds: [],
              goal: text,
              successChance: {
                status: "ok",
                value: 1,
                source: { inputs: [{ entity: { kind: "craftingAction", id: "SourceAction" } }] },
              },
            },
          ],
        },
      ],
    });
    const found = draftEntities(withResearch).map((e) => [e.path, e.ref.id]);
    expect(found).toEqual(
      expect.arrayContaining([
        ["/research/0/claim/0/ref", "ClaimGem"],
        ["/research/0/entities/0", "ResearchUnique"],
        ["/crafting/0/steps/0/successChance/source/inputs/0/entity", "SourceAction"],
      ]),
    );
  });

  it("covers the plain ids of builds, plans, prices and the request", () => {
    const withPrice = draft({
      crafting: [
        {
          key: "S8.craft-end-ring-1",
          target: { kind: "unique", uniqueId: "Tgt" },
          start: {
            baseItemId: "StartBase",
            cost: { status: "ok", value: { amount: 1, currencyItemId: "Cur" } },
          },
          steps: [{ actionIds: ["Act"], goal: text }],
        },
      ],
    });
    const ids = draftEntities(withPrice).map((e) => e.ref.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "Cls",
        "Asc",
        "N1",
        "N2",
        "N3",
        "GemMain",
        "GemSup",
        "U1",
        "GemReq",
        "ExMod",
        "Tgt",
        "StartBase",
        "Act",
        "Cur",
      ]),
    );
  });

  it("flags unknown entities (G1)", async () => {
    expect(
      await codes(
        draft(),
        ctx((id) => id !== "M"),
      ),
    ).toContain("G1:unknown_entity");
  });

  describe("refunds of a declined respec (G1)", () => {
    const declined = (refunds: string[]) => ({
      reasons: ["gain_below_threshold"],
      metric: "TotalDPS",
      refunds,
      alternative: { calcs: { mapping: { status: "ok", calcId: "c2" } } },
      gain: { status: "uncalibrated", reason: "x" },
    });
    const withDeclined = (over: object) =>
      draft({ progression: { stages: [stage(), stage({ key: "st2", ...over })] } });
    /** Every passive is known except `missing`. */
    const missingNode = (missing: string) => {
      const base = ctx() as never as {
        catalog: { get: (r: { kind: string; id: string }) => unknown };
      };
      return {
        ...base,
        catalog: {
          ...base.catalog,
          get: (r: { kind: string; id: string }) =>
            r.kind === "passiveNode" && r.id === missing ? undefined : base.catalog.get(r),
        },
      } as never as PipelineContext;
    };
    const g1 = async (d: GuideDraft, c: PipelineContext) =>
      (await runGates(c, d)).find((g) => g.gate === "G1")?.findings ?? [];

    it("collects the refunds as passive nodes under the stage", () => {
      const found = draftEntities(withDeclined({ respecDeclined: declined(["R1", "R2"]) }))
        .filter((e) => e.path.includes("/respecDeclined/"))
        .map((e) => [e.path, e.ref]);
      expect(found).toEqual([
        ["/progression/stages/1/respecDeclined/refunds/0", { kind: "passiveNode", id: "R1" }],
        ["/progression/stages/1/respecDeclined/refunds/1", { kind: "passiveNode", id: "R2" }],
      ]);
    });

    it("flags a refund without a catalog id at its pointer", async () => {
      const d = withDeclined({ respecDeclined: declined(["N1", "Ghost"]) });
      expect((await g1(d, missingNode("Ghost"))).map((f) => [f.code, f.path])).toEqual([
        ["unknown_entity", "/progression/stages/1/respecDeclined/refunds/1"],
      ]);
    });

    it("accepts a known refund", async () => {
      const d = withDeclined({ respecDeclined: declined(["N1"]) });
      expect(await g1(d, missingNode("Ghost"))).toEqual([]);
    });

    it("leaves a stage without a declined respec unchanged", async () => {
      const plain = draft();
      expect(draftEntities(plain).some((e) => e.path.includes("respecDeclined"))).toBe(false);
      expect(await g1(plain, missingNode("Ghost"))).toEqual([]);
    });
  });

  it("flags a failed stage calculation (G2)", async () => {
    const d = draft({
      progression: {
        stages: [
          stage({ calcs: { mapping: { status: "failed", error: { code: "x", message: "y" } } } }),
        ],
      },
    });
    expect(await codes(d)).toContain("G2:calc_failed");
  });

  it("asks no measured cost of a respec (G6) and flags a rare without a crafting plan (G7)", async () => {
    const d = draft({
      progression: { stages: [stage({ respecs: ["n1"] })] },
      crafting: [],
    });
    const found = await codes(d);
    expect(found).toContain("G7:craft_plan_missing");
    expect(found).not.toContain("G6:respec_cost_not_measured");
  });

  it("flags a stage without any calculation (G2)", async () => {
    const d = draft({ progression: { stages: [stage({ calcs: {} })] } });
    expect(await codes(d)).toContain("G2:calc_missing");
  });

  it("never lets a partly checked gate pass", async () => {
    const gates = await runGates(ctx(), draft());
    // without the s10 block the gates that need it cannot pass
    for (const g of ["G2", "G3", "G4", "G5"]) {
      expect(gates.find((x) => x.gate === g)?.findings.map((f) => f.code)).toContain(
        "check_not_built",
      );
    }
  });

  it("names the unreadable part when the draft cannot be assembled", () => {
    const c = { run: { request: {} }, result: () => undefined } as never as PipelineContext;
    expect(() =>
      assembleDraft(c, { chosen: {} as never, target: {} as never, mainSkillId: "G" }),
    ).toThrow(/unreadable/);
  });

  it("never reports the unbuilt gates as passed", async () => {
    const gates = await runGates(ctx(), draft());
    for (const g of ["G3", "G4", "G5", "G8"]) {
      expect(gates.find((x) => x.gate === g)?.passed).toBe(false);
    }
  });
});

describe("S10 measured gates", () => {
  const cfg = {
    calcProfile: "mapping",
    minProgressionStages: 1,
    minGearTiers: 1,
    requiredCalcProfiles: ["mapping"],
    acceptedUnsupportedModPatterns: ["^Harmless"],
    stats: {
      spiritFree: "Sp",
      resistMissing: ["MissFire", "MissCold"],
      attributes: [{ have: "A", need: "ReqA" }],
      ehp: "Ehp",
      dps: "Dps",
    },
    resistanceCapStageKinds: ["endgame"],
    thresholdsCalibrated: true,
    thresholds: [
      { fromLevel: 10, minEhp: 100, minDps: 1000 },
      { fromLevel: 50, minEhp: 400 },
    ],
  };
  const withStats = (stats: Record<string, number> | undefined, profile = "mapping") =>
    ({
      ...(ctx() as object),
      run: { request: { calcOverrides: {} } },
      calc: {
        calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "c" } }),
        getResult: () =>
          Promise.resolve(stats === undefined ? undefined : { calcProfile: profile, stats }),
      },
    }) as never as PipelineContext;
  const stageAt = (level: number, kind = "endgame") =>
    draft({
      progression: { stages: [stage({ kind, state: { ...STATE, level } })] },
    });
  const run = async (
    stats: Record<string, number> | undefined,
    level = 90,
    over: object = {},
    kind = "endgame",
  ) =>
    (await runGates(withStats(stats), stageAt(level, kind), { ...cfg, ...over } as never)).flatMap(
      (g) => g.findings.map((f) => `${g.gate}:${f.code}`),
    );
  const good = { Sp: 5, MissFire: 0, MissCold: 0, Ehp: 500, Dps: 5000, A: 100, ReqA: 80 };

  it("passes G4 and G5 when every measured value meets the configured limits", async () => {
    const gates = await runGates(withStats(good), stageAt(90), cfg as never);
    expect(gates.find((g) => g.gate === "G4")?.passed).toBe(true);
    expect(gates.find((g) => g.gate === "G5")?.passed).toBe(true);
    expect(gates.find((g) => g.gate === "G3")?.passed).toBe(false);
  });

  it("wires the round limit into the gates: a blocking issue no longer fails G8 at the limit", async () => {
    const counted = (n: number) =>
      ({ ...(withStats(good) as object), acceptedCount: () => n }) as never;
    const limited = { ...cfg, maxCriticRounds: 5, criticBlockingKinds: ["contradiction"] } as never;
    const v = {
      reviewed: [...CRITIC_SECTIONS],
      issues: [{ section: "faq", kind: "contradiction", message: "Contradicts the gear plan" }],
    } as never;
    const at = async (n: number) =>
      (await runGates(counted(n), stageAt(90), limited, v)).find((g) => g.gate === "G8");
    expect((await at(4))?.passed).toBe(false);
    const limit = await at(5);
    expect(limit?.passed).toBe(true);
    expect(limit?.findings.map((f) => f.code)).toEqual(["critic_rounds_used_up", "critic_open"]);
  });

  it("passes G8 without a verdict once the rounds are used up, and says the guide was not reviewed again", async () => {
    const counted = { ...(withStats(good) as object), acceptedCount: () => 5 } as never;
    const gate = (
      await runGates(counted, stageAt(90), { ...cfg, maxCriticRounds: 5 } as never, undefined)
    ).find((g) => g.gate === "G8");
    expect(gate?.passed).toBe(true);
    expect(gate?.findings.map((f) => [f.code, f.severity])).toEqual([
      ["critic_rounds_used_up", "warning"],
    ]);
  });

  it("flags overdrawn spirit, resistances missing to the cap and values below the minimums", async () => {
    const codes = await run({ Sp: -1, MissFire: 5, MissCold: 0, Ehp: 5, Dps: 5 });
    expect(codes).toEqual(
      expect.arrayContaining([
        "G3:spirit_overdrawn",
        "G4:resistance_below_cap",
        "G4:ehp_below_minimum",
        "G5:dps_below_minimum",
      ]),
    );
  });

  it("flags an attribute below the requirement of an item or gem (G3)", async () => {
    expect(await run({ ...good, A: 70 })).toContain("G3:attribute_requirement_unmet");
    expect(await run(good)).not.toContain("G3:attribute_requirement_unmet");
    // PoB leaves the requirement out when nothing asks for the attribute: no requirement.
    const noRequirement = await run({ ...good, ReqA: undefined as never });
    expect(noRequirement).not.toContain("G3:attribute_requirement_unmet");
    expect(noRequirement).not.toContain("G3:stat_missing");
    expect(await run({ ...good, A: undefined as never })).toContain("G3:stat_missing");
  });

  it("checks the allocated passives against the stage table, as S6 resolves it (G3)", async () => {
    const table = [
      { key: "act-1", label: "A", kind: "campaign", levelRange: [1, 5], passivePoints: 5 },
    ] as never;
    const nodes = (n: number, sets: number[] = []) => ({
      ...STATE,
      level: 5,
      tree: {
        allocated: [
          ...Array.from({ length: n }, (_, i) => ({ nodeId: `N${String(i)}`, weaponSet: 0 })),
          ...sets.map((weaponSet, i) => ({ nodeId: `W${String(i)}`, weaponSet })),
        ],
        ascendancy: [],
      },
    });
    const found = async (state: object, key = "act-1", t = table) =>
      (
        await runGates(
          withStats(good),
          draft({ progression: { stages: [stage({ key, kind: "campaign", state })] } }),
          cfg as never,
          undefined,
          t,
        )
      ).flatMap((g) => g.findings.filter((f) => f.gate === "G3"));
    expect((await found(nodes(5))).map((f) => f.code)).not.toContain("points_overspent");
    const over = (await found(nodes(6))).find((f) => f.code === "points_overspent");
    expect(over?.returnTo).toBe("S6");
    expect(over?.path).toBe("/progression/stages/0/state/tree");
    // nodes of both weapon sets share one budget: the smaller set is not counted twice
    expect((await found(nodes(3, [1, 1, 2, 2]))).map((f) => f.code)).not.toContain(
      "points_overspent",
    );
    expect((await found(nodes(4, [1, 1, 2, 2]))).map((f) => f.code)).toContain("points_overspent");
    // a stage the table does not know cannot be fixed by S6: no returnTo
    const unknown = (await found(nodes(1), "other")).find((f) => f.code === "points_unknown");
    expect(unknown).toBeDefined();
    expect(unknown?.returnTo).toBeUndefined();
  });

  it("reports a release without point rules once and without a return (G3)", async () => {
    const gates = await runGates(withStats(good), stageAt(90), cfg as never);
    const f = gates.flatMap((g) => g.findings).find((x) => x.code === "points_unknown");
    expect(f?.returnTo).toBeUndefined();
  });

  it("accepts an attribute exactly at its requirement and sends a miss to the right part (G3)", async () => {
    const at = async (stats: Record<string, number>, kind: string) =>
      (await runGates(withStats(stats), stageAt(90, kind), cfg as never))
        .flatMap((g) => g.findings)
        .find((x) => x.code === "attribute_requirement_unmet");
    expect(await at({ ...good, A: 80 }, "endgame")).toBeUndefined();
    // a campaign stage is measured wearing the first gear tier, so the gear part fixes a miss
    expect((await at({ ...good, A: 79 }, "campaign"))?.returnTo).toBe("S7.gear-end");
  });

  it("reports a failed measurement with gear instead of falling back to the ungeared numbers (G3)", async () => {
    const base = withStats({ ...good, A: 200 }) as never as { calc: object };
    const c = {
      ...(base as object),
      calc: {
        ...base.calc,
        calculate: () => Promise.resolve({ mapping: { status: "failed" } }),
      },
    } as never as PipelineContext;
    const f = (await runGates(c, stageAt(5, "campaign"), cfg as never))
      .flatMap((g) => g.findings)
      .find((x) => x.code === "calc_failed");
    expect(f?.returnTo).toBe("S7.gear-end");
  });

  it("flags allocated nodes that no allocated path joins to the start (G3)", async () => {
    const lone = (nodeId: string) =>
      draft({
        progression: {
          stages: [
            stage({
              state: {
                ...STATE,
                tree: { allocated: [{ nodeId, weaponSet: 0 }], ascendancy: ["N2"] },
              },
            }),
          ],
        },
      });
    const found = async (nodeId: string) =>
      (await runGates(withStats(good), lone(nodeId), cfg as never))
        .flatMap((g) => g.findings)
        .find((f) => f.code === "tree_node_unconnected");
    expect(await found("N1")).toBeUndefined();
    expect((await found("N9"))?.returnTo).toBe("S6");
  });

  it("follows chains and edges listed on one side, and checks ascendancy and weapon sets (G3)", async () => {
    const tree = (
      allocated: { nodeId: string; weaponSet: number }[],
      ascendancy: string[],
      ascendancyId = "Asc",
    ) =>
      draft({
        progression: {
          stages: [stage({ state: { ...STATE, ascendancyId, tree: { allocated, ascendancy } } })],
        },
      });
    const codesOf = async (d: GuideDraft) =>
      (await runGates(withStats(good), d, cfg as never))
        .flatMap((g) => g.findings)
        .filter((f) => f.code.startsWith("tree_"));
    const n = (nodeId: string, weaponSet = 0) => ({ nodeId, weaponSet });
    expect(await codesOf(tree([n("N1"), n("N3"), n("N4")], ["N2"]))).toEqual([]);
    const lonelyAscendancy = await codesOf(tree([n("N1")], ["N2", "N5"]));
    expect(lonelyAscendancy.map((f) => f.message)).toEqual([
      expect.stringContaining("N5 of the ascendancy tree"),
    ]);
    expect(await codesOf(tree([n("N1"), n("N3", 1)], []))).toEqual([]);
    const crossSet = await codesOf(tree([n("N1"), n("N6", 2), n("N7", 1)], []));
    expect(crossSet.map((f) => f.code)).toEqual(["tree_node_unconnected"]);
    const noStart = await codesOf(tree([n("N1")], ["N2"], "AscNoStart"));
    expect(noStart.map((f) => [f.code, f.returnTo])).toEqual([["tree_start_unknown", undefined]]);
  });

  it("checks the target build's ascendancy nodes against the release's points (G3)", async () => {
    const base = withStats(good) as never as { catalog: object };
    const withLimit = (points: number | undefined) =>
      ({
        ...(base as object),
        catalog: {
          ...base.catalog,
          release: points === undefined ? {} : { passivePoints: { ascendancy: { points } } },
        },
      }) as never as PipelineContext;
    const target = (ascendancy: string[]) =>
      ({
        candidateKey: "k",
        state: {
          ...STATE,
          tree: { allocated: [{ nodeId: "N1", weaponSet: 0 }], ascendancy },
        },
      }) as never;
    const run = async (points: number | undefined, nodes: string[]) => {
      const gates = await runGates(
        withLimit(points),
        stageAt(90),
        cfg as never,
        undefined,
        undefined,
        target(nodes),
      );
      const g3 = gates.find((g) => g.gate === "G3")?.findings ?? [];
      return g3.filter((f) => /^ascendancy|points\)|check_not_built/.test(f.code + f.message));
    };
    const overspent = await run(1, ["N2", "N5"]);
    expect(overspent.map((f) => [f.code, f.returnTo])).toContainEqual([
      "ascendancy_points_overspent",
      "S5",
    ]);
    // the start node of the ascendancy is free
    expect((await run(1, ["S2", "N2"])).map((f) => f.code)).not.toContain(
      "ascendancy_points_overspent",
    );
    // a release without the points leaves the check open and says why
    const open = await run(undefined, ["N2"]);
    expect(open.map((f) => f.message).join(" ")).toContain("passivePoints.ascendancy");
  });

  it("measures a campaign stage's attributes with the first gear tier's items (G3)", async () => {
    const seen: unknown[] = [];
    const base = withStats({ ...good, A: 10 }) as never as { calc: object };
    const c = {
      ...(base as object),
      calc: {
        ...base.calc,
        calculate: (input: { state: { items: unknown[] } }) => {
          seen.push(input.state.items);
          return Promise.resolve({ mapping: { status: "ok", calcId: "geared" } });
        },
        getResult: (id: string) =>
          Promise.resolve({
            calcProfile: "mapping",
            stats: id === "geared" ? { ...good, A: 200 } : { ...good, A: 10 },
          }),
      },
    } as never as PipelineContext;
    const codes = (await runGates(c, stageAt(5, "campaign"), cfg as never))
      .flatMap((g) => g.findings)
      .map((f) => f.code);
    expect(codes).not.toContain("attribute_requirement_unmet");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(1);
  });

  it("leaves out gear the stage's level cannot wear when measuring a campaign stage (G3)", async () => {
    const items = async (level: number) => {
      const seen: unknown[] = [];
      const base = withStats({ ...good }) as never as {
        calc: object;
        catalog: { get: (r: { id: string; kind?: string }) => unknown };
      };
      const get = base.catalog.get;
      const c = {
        ...(base as object),
        catalog: {
          ...base.catalog,
          get: (r: { id: string; kind?: string }) =>
            r.kind === "uniqueItem"
              ? { entity: { id: r.id, name: "U", baseItemId: "BASE", mods: [] } }
              : r.kind === "baseItem"
                ? {
                    entity: {
                      id: r.id,
                      name: "Base",
                      itemClass: "c",
                      tags: [],
                      requirements: { level: 60, attributes: {} },
                      implicitModIds: [],
                      properties: {},
                    },
                  }
                : get(r),
        },
        calc: {
          ...base.calc,
          calculate: (input: { state: { items: unknown[] } }) => {
            seen.push(input.state.items);
            return Promise.resolve({ mapping: { status: "ok", calcId: "g" } });
          },
        },
      } as never as PipelineContext;
      await runGates(c, stageAt(level, "campaign"), cfg as never);
      return seen[0];
    };
    // the first gear tier asks for level 60: an act at level 5 keeps its own item in the slot,
    // level 60 (the boundary) and 70 wear the tier's item
    const kindOf = (list: unknown): string[] =>
      (list as { item: { kind: string } }[]).map((i) => i.item.kind);
    expect(kindOf(await items(5))).toEqual(["unique"]); // the stage's own Ring 1
    expect(kindOf(await items(60))).toEqual(["crafted"]); // the tier's Ring 1
    expect(kindOf(await items(70))).toEqual(["crafted"]);
  });

  it("counts a campaign stage's EHP and damage with the first gear tier worn (G4, G5)", async () => {
    const run = async (geared: Record<string, number>) => {
      const c = {
        ...(ctx() as object),
        run: { request: { calcOverrides: {} } },
        calc: {
          calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "geared" } }),
          getResult: (id: string) =>
            Promise.resolve({
              calcProfile: "mapping",
              // the stage itself carries no weapon: no damage
              stats: id === "geared" ? geared : { ...good, Dps: 0 },
            }),
        },
      } as never as PipelineContext;
      return (await runGates(c, stageAt(20, "campaign"), cfg as never)).flatMap((g) =>
        g.findings.map((f) => `${f.code}:${String(f.returnTo)}`),
      );
    };
    expect(await run(good)).not.toContain("dps_below_minimum:S6");
    expect(await run(good)).not.toEqual(
      expect.arrayContaining([expect.stringContaining("dps_below")]),
    );
    // a failed measurement with gear is not replaced by the ungeared numbers
    const failed = {
      ...(ctx() as object),
      run: { request: { calcOverrides: {} } },
      calc: {
        calculate: () => Promise.resolve({ mapping: { status: "failed" } }),
        getResult: () => Promise.resolve({ calcProfile: "mapping", stats: { ...good, Dps: 0 } }),
      },
    } as never as PipelineContext;
    const codesOfFailed = (await runGates(failed, stageAt(20, "campaign"), cfg as never)).flatMap(
      (g) => g.findings.map((f) => f.code),
    );
    expect(codesOfFailed).toContain("calc_failed");
    expect(codesOfFailed).not.toContain("dps_below_minimum");
    // a gap with gear goes to the gear part, not to the tree order of S6
    expect(await run({ ...good, Dps: 1 })).toContain("dps_below_minimum:S7.gear-end");
  });

  it("fails G2 for a missing required profile and for unsupported mods nobody accepted", async () => {
    const gate2 = async (unsupported: string[], over: object = {}, st = stage()) =>
      (
        await runGates(
          {
            ...(withStats(good) as object),
            run: { request: { calcOverrides: {} } },
            calc: {
              calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "c" } }),
              getResult: () =>
                Promise.resolve({
                  calcProfile: "mapping",
                  stats: good,
                  unsupportedMods: unsupported,
                }),
            },
          } as never as PipelineContext,
          draft({ progression: { stages: [st] } }),
          { ...cfg, ...over } as never,
        )
      ).find((g) => g.gate === "G2")?.findings ?? [];
    const accepted = await gate2(["Harmless one"]);
    expect(accepted.map((f) => [f.code, f.severity])).toEqual([
      ["unsupported_mod_accepted", "warning"],
    ]);
    const bad = (await gate2(["Harmless", "Odd mod"])).find((f) => f.code === "unsupported_mod");
    expect(bad?.returnTo).toBeUndefined();
    expect(bad?.message).toContain("Odd mod");
    const missing = await gate2([], { requiredCalcProfiles: ["mapping", "boss"] });
    expect(missing.map((f) => f.code)).toEqual(["profile_missing"]);
  });

  it("never reads uber on the endgame gear: no thresholds from it, a failure only warns (G2)", async () => {
    const uberStats = { Sp: -50, MissFire: 75, MissCold: 75, Ehp: 1, Dps: 1, A: 0, ReqA: 80 };
    const c = {
      ...(ctx() as object),
      run: { request: { calcOverrides: {} } },
      calc: {
        calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "c" } }),
        getResult: (id: string) =>
          Promise.resolve(
            id === "u"
              ? { calcProfile: "uber", stats: uberStats }
              : { calcProfile: "mapping", stats: good },
          ),
      },
    } as never as PipelineContext;
    const withUber = (uber: unknown) => {
      const base = draft() as { gear: { tiers: object[] } };
      return draft({
        progression: {
          stages: [stage({ key: "end", kind: "endgame", state: { ...STATE, level: 90 } })],
        },
        gear: {
          ...base.gear,
          tiers: base.gear.tiers.map((t) => ({
            ...t,
            calcs: {
              mapping: { status: "ok", calcId: "c" },
              ...(uber === undefined ? {} : { uber }),
            },
          })),
        },
      });
    };
    const gatesOf = (uber: unknown) => runGates(c, withUber(uber), cfg as never);
    const codes = async (uber: unknown) =>
      (await gatesOf(uber)).flatMap((g) => g.findings.map((f) => `${g.gate}:${f.code}`));
    const plain = await codes(undefined);
    // uber's far lower numbers change no G4/G5 finding
    expect((await codes({ status: "ok", calcId: "u" })).filter((f) => /^G[45]:/.test(f))).toEqual(
      plain.filter((f) => /^G[45]:/.test(f)),
    );
    const failed = await gatesOf({ status: "failed", error: { code: "pob_error", message: "y" } });
    const g2 = failed.find((g) => g.gate === "G2");
    expect(g2?.findings.map((f) => [f.code, f.severity])).toEqual([
      ["informational_calc_failed", "warning"],
    ]);
    expect(g2?.findings[0]?.message).toContain("pob_error");
    expect(g2?.passed).toBe((await gatesOf(undefined)).find((g) => g.gate === "G2")?.passed);
  });

  it("names the item or passive behind an unsupported mod in the G2 finding", async () => {
    const sources = [
      { kind: "item", slot: "Fixture Slot" },
      { kind: "passive", nodeId: "fixture_unknown_node" },
    ];
    // Fantasy catalog names; fixture_unknown_node is not in this catalog.
    const NAMES: Record<string, string> = {
      fix_node: "Fixture Node",
      fix_socket: "Fixture Socket",
    };
    type Ref = { kind: string; id: string };
    const base = withStats(good) as never as { catalog: { get: (r: Ref) => unknown } };
    const catalog = {
      ...base.catalog,
      get: (r: Ref) =>
        r.kind !== "passiveNode"
          ? base.catalog.get(r)
          : r.id in NAMES
            ? { kind: "passiveNode", id: r.id, name: NAMES[r.id], entity: { id: r.id } }
            : undefined,
    };
    const run = async (unsupportedModSources?: object[]) =>
      (
        await runGates(
          {
            ...(base as object),
            catalog,
            run: { request: { calcOverrides: {} } },
            calc: {
              calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "c" } }),
              getResult: () =>
                Promise.resolve({
                  calcProfile: "mapping",
                  stats: good,
                  unsupportedMods: ["Odd mod"],
                  ...(unsupportedModSources === undefined ? {} : { unsupportedModSources }),
                }),
            },
          } as never as PipelineContext,
          draft({ progression: { stages: [stage()] } }),
          cfg as never,
        )
      )
        .find((g) => g.gate === "G2")
        ?.findings.find((f) => f.code === "unsupported_mod");
    const named = await run([{ line: "Odd mod", sources }]);
    expect(named?.message).toContain(
      '"Odd mod" (from the item in Fixture Slot and the passive fixture_unknown_node (not in the catalog))',
    );
    // Same wording as calc_evaluate: catalog names, a tree jewel after its socket node, an
    // unknown socket keeps PoB's slot.
    const more = await run([
      {
        line: "Odd mod",
        sources: [
          { kind: "passive", nodeId: "fix_node" },
          { kind: "item", slot: "Jewel fix_socket" },
          { kind: "item", slot: "Jewel fix_missing" },
        ],
      },
    ]);
    expect(more?.message).toContain(
      '"Odd mod" (from the passive Fixture Node, the jewel in socket Fixture Socket and the item in Jewel fix_missing)',
    );
    // Results stored before sources were recorded keep the plain message.
    expect((await run())?.message).toContain('"Odd mod", so the numbers ignore it');
  });

  it("checks that skills carry on between stages (G6)", async () => {
    const skill = (over: object = {}) => ({ ...STATE.skills[0], ...over });
    // The last stage's bar is the endgame bar; it defaults to the second stage's.
    const two = async (second: object[], last: object[] = second, gemsPlanned = false) =>
      (
        await runGates(
          gemsPlanned
            ? { ...withStats(good), result: (key: string) => (key === "S6.gems" ? {} : undefined) }
            : withStats(good),
          draft({
            progression: {
              stages: [
                stage({ key: "a", kind: "campaign" }),
                stage({ key: "b", kind: "campaign", state: { ...STATE, skills: second } }),
                stage({ key: "c", kind: "endgame", state: { ...STATE, skills: last } }),
              ],
            },
          }),
          cfg as never,
        )
      ).flatMap((g) => g.findings.filter((f) => f.gate === "G6"));
    expect(await two([skill()])).toEqual([]);
    expect((await two([], [skill()])).map((f) => f.code)).toEqual(["skill_lost"]);
    expect((await two([])).map((f) => f.code)).toEqual(["skill_lost"]);
    // With S6.gems a campaign-only skill (not on the endgame bar) may leave the bar; a skill of the
    // endgame bar may not, and its finding goes back to S6.gems.
    expect(await two([], [], true)).toEqual([]);
    const lost = await two([], [skill()], true);
    expect(lost.map((f) => [f.code, f.returnTo])).toEqual([["skill_lost", "S6.gems"]]);
    const changed = await two([skill({ gem: { gemId: "Other", level: 1, quality: 0 } })]);
    expect(changed.map((f) => f.code)).toEqual(["skill_gem_changed"]);
    expect(changed[0]?.returnTo).toBe("S5");
    expect((await two([skill({ supports: [] })])).map((f) => f.code)).toEqual(["supports_lost"]);
  });

  it("enforces the configured minimum counts (G7)", async () => {
    const found = async (over: object) =>
      (await runGates(withStats(good), draft(), { ...cfg, ...over } as never)).flatMap((g) =>
        g.findings
          .filter((f) => f.gate === "G7" && f.code !== "check_not_built")
          .map((f) => f.code),
      );
    expect(await found({ minProgressionStages: 1, minGearTiers: 1 })).toEqual([]);
    expect(await found({ minProgressionStages: 5, minGearTiers: 1 })).toEqual(["too_few_stages"]);
    expect(await found({ minProgressionStages: 1, minGearTiers: 4 })).toEqual([
      "too_few_gear_tiers",
    ]);
  });

  it("asks for a crafting plan of every tier's rare, each tier on its own (G7)", async () => {
    const d = draft();
    const first = d.gear.tiers[0];
    if (first === undefined) throw new Error("the fixture has a gear tier");
    d.gear.tiers.unshift({ ...first, budgetTier: "start" } as never);
    const gates = await runGates(withStats(good), d, cfg as never);
    const g7 = gates.find((g) => g.gate === "G7")?.findings ?? [];
    expect(g7.map((f) => f.code)).not.toContain("check_not_built");
    expect(g7).toEqual([
      expect.objectContaining({
        code: "craft_plan_missing",
        returnTo: "S8",
        message: expect.stringContaining("start"),
      }),
    ]);
  });

  it("flags a gem whose level the character cannot use yet, or that the catalog lacks (G3)", async () => {
    const withGem = (level: number, charLevel: number) =>
      draft({
        progression: {
          stages: [
            stage({
              key: "a",
              kind: "campaign",
              state: {
                ...STATE,
                level: charLevel,
                skills: [{ ...STATE.skills[0], gem: { gemId: "GemMain", level, quality: 0 } }],
              },
            }),
          ],
        },
      });
    const found = async (d: GuideDraft) =>
      (await runGates(withStats(good), d, cfg as never))
        .flatMap((g) => g.findings)
        .filter((f) => f.code.startsWith("gem_level"));
    expect(await found(withGem(1, 5))).toEqual([]);
    const low = await found(withGem(2, 20));
    expect(low.map((f) => [f.code, f.returnTo])).toEqual([["gem_level_requirement_unmet", "S6"]]);
    expect((await found(withGem(9, 20))).map((f) => f.code)).toEqual(["gem_level_unknown"]);
  });

  it("separates a missing stat from a value below the minimum", async () => {
    const codes = await run({ Sp: 1, MissFire: 0, MissCold: 0, A: 1, ReqA: 1 });
    expect(codes).toEqual(expect.arrayContaining(["G4:stat_missing", "G5:stat_missing"]));
    expect(codes).not.toContain("G4:ehp_below_minimum");
  });

  it("resolves each minimum on its own by level and flags a level without one", async () => {
    // level 60: minEhp 400 applies, minDps still comes from the entry at level 10
    expect(await run({ ...good, Ehp: 300 }, 60)).toContain("G4:ehp_below_minimum");
    expect(await run({ ...good, Dps: 500 }, 60)).toContain("G5:dps_below_minimum");
    // level 5 is below the smallest fromLevel: not checked, so the gate cannot pass
    const codes = await run(good, 5);
    expect(codes).toEqual(expect.arrayContaining(["G4:threshold_missing", "G5:threshold_missing"]));
  });

  it("measures the endgame stage with the gear of the last tier and sends findings to S7", async () => {
    const ids: string[] = [];
    const ctxSeen = {
      ...(ctx() as object),
      run: { request: { calcOverrides: {} } },
      calc: {
        calculate: () => Promise.resolve({ mapping: { status: "ok", calcId: "c" } }),
        getResult: (id: string) => {
          ids.push(id);
          return Promise.resolve({
            calcProfile: "mapping",
            stats: { Sp: 5, MissFire: 4, MissCold: 0, Ehp: 500, Dps: 5000 },
          });
        },
      },
    } as never as PipelineContext;
    const d = stageAt(90);
    const tier = d.gear.tiers[0];
    if (tier === undefined) throw new Error("the fixture has a gear tier");
    tier.calcs = { mapping: { status: "ok", calcId: "geared" } } as never;
    const gates = await runGates(ctxSeen, d, cfg as never);
    expect(ids).toEqual(["geared"]);
    const g4 = gates.find((g) => g.gate === "G4")?.findings ?? [];
    expect(g4.find((f) => f.code === "resistance_below_cap")).toMatchObject({
      returnTo: "S7.gear-end",
      path: "/gear/tiers/0/calcs",
    });
  });

  it("sends an endgame finding to the part of the last gear tier, also when its measurement is missing", async () => {
    const d = stageAt(90);
    const tier = d.gear.tiers[0];
    if (tier === undefined) throw new Error("the fixture has a gear tier");
    Object.assign(tier, { budgetTier: "mid", calcs: {} });
    const gates = await runGates(withStats(good), d, cfg as never);
    const g4 = gates.find((g) => g.gate === "G4")?.findings ?? [];
    expect(g4).toEqual([
      expect.objectContaining({ code: "stats_unavailable", returnTo: "S7.gear-mid" }),
    ]);
  });

  it("reports uncalibrated thresholds as a warning, not as a pass without a note (G4, G5)", async () => {
    const gates = await runGates(withStats(good), stageAt(90), {
      ...cfg,
      thresholdsCalibrated: false,
    } as never);
    const warned = gates
      .filter((g) => g.gate === "G4" || g.gate === "G5")
      .flatMap((g) => g.findings.filter((f) => f.code === "thresholds_uncalibrated"))
      .map((f) => [f.gate, f.severity]);
    expect(warned).toEqual([
      ["G4", "warning"],
      ["G5", "warning"],
    ]);
  });

  it("skips the resistance check for stage kinds that are not configured", async () => {
    expect(await run({ ...good, MissFire: 9 }, 90, {}, "campaign")).not.toContain(
      "G4:resistance_below_cap",
    );
  });

  it("treats a missing or foreign-profile result as unavailable", async () => {
    expect(await run(undefined)).toContain("G4:stats_unavailable");
    const foreign = await runGates(withStats(good, "pinnacle"), stageAt(90), cfg as never);
    expect(foreign.flatMap((g) => g.findings.map((f) => f.code))).toContain("stats_unavailable");
  });

  describe("derived thresholds", () => {
    const derivedCfg = { ...cfg, thresholds: [], derived: { minRatioToBest: 0.8 } };
    /** One stage per stats entry, levels 10, 20, ...; `levels` overrides them. */
    const chain = (
      list: (Record<string, number> | undefined)[],
      levels?: number[],
      geared?: Record<string, number>[],
    ) => {
      const byId = new Map<string, Record<string, number> | undefined>();
      const idOfLevel = new Map<number, string>();
      const stages = list.map((stats, i) => {
        byId.set(`c${String(i)}`, stats);
        const worn = geared?.[i];
        if (worn !== undefined) byId.set(`g${String(i)}`, worn);
        idOfLevel.set(
          levels?.[i] ?? 10 * (i + 1),
          worn === undefined ? `c${String(i)}` : `g${String(i)}`,
        );
        return stage({
          key: `s${String(i)}`,
          kind: "campaign",
          state: { ...STATE, level: levels?.[i] ?? 10 * (i + 1) },
          calcs: { mapping: { status: "ok", calcId: `c${String(i)}` } },
        });
      });
      const c = {
        ...(ctx() as object),
        run: { request: { calcOverrides: {} } },
        calc: {
          // the measurement with the first gear tier of a stage gives that stage's numbers
          calculate: (input: { state: { level: number } }) =>
            Promise.resolve({
              mapping: { status: "ok", calcId: idOfLevel.get(input.state.level) ?? "none" },
            }),
          getResult: (id: string) => {
            const stats = byId.get(id);
            return Promise.resolve(
              stats === undefined ? undefined : { calcProfile: "mapping", stats },
            );
          },
        },
      } as never as PipelineContext;
      return runGates(c, draft({ progression: { stages } }), derivedCfg as never);
    };
    const codes = async (list: (Record<string, number> | undefined)[], levels?: number[]) =>
      (await chain(list, levels)).flatMap((g) => g.findings.map((f) => `${g.gate}:${f.code}`));
    const at = (ehp: number, dps: number) => ({ ...good, Ehp: ehp, Dps: dps });

    it("passes stages that keep their share and says the check is relative, not uncalibrated", async () => {
      const found = await codes([at(500, 5000), at(450, 4100), at(400, 4000)]);
      expect(found).not.toContain("G4:ehp_below_minimum");
      expect(found).not.toContain("G5:dps_below_minimum");
      expect(found).not.toContain("G4:thresholds_uncalibrated");
      expect(found).toEqual(
        expect.arrayContaining(["G4:thresholds_relative", "G5:thresholds_relative"]),
      );
      const gates = await chain([at(500, 5000), at(500, 5000)]);
      expect(gates.find((g) => g.gate === "G4")?.passed).toBe(true);
      expect(gates.find((g) => g.gate === "G5")?.passed).toBe(true);
    });

    it("flags a stage below the allowed share, and accepts exactly the share", async () => {
      expect(await codes([at(500, 5000), at(399, 5000)])).toContain("G4:ehp_below_minimum");
      expect(await codes([at(500, 5000), at(500, 3999)])).toContain("G5:dps_below_minimum");
      const found = await codes([at(500, 5000), at(400, 4000)]);
      expect(found).not.toContain("G4:ehp_below_minimum");
      expect(found).not.toContain("G5:dps_below_minimum");
    });

    it("compares with the best stage before, so a slow decline over many stages is caught", async () => {
      // each step keeps 85 percent of the one before, the last is far below the first
      const found = await codes([at(1000, 5000), at(850, 4250), at(722, 3612), at(614, 3070)]);
      expect(found).toContain("G4:ehp_below_minimum");
      expect(found).toContain("G5:dps_below_minimum");
    });

    it("compares EHP on the stage's own tree, so enemies that scale with the level do not fail a growing tree", async () => {
      // the same gear tier is worn in every stage: its EHP falls with the stronger enemies, the tree's rises
      const bare = [at(100, 5000), at(200, 5000), at(300, 5000)];
      const worn = [at(9000, 5000), at(5000, 5000), at(2000, 5000)];
      const found = (await chain(bare, undefined, worn)).flatMap((g) =>
        g.findings.map((f) => `${g.gate}:${f.code}`),
      );
      expect(found).not.toContain("G4:ehp_below_minimum");
      // a tree that collapses still fails, whatever the gear measures
      const collapsed = (await chain([at(300, 5000), at(100, 5000)], undefined, worn)).flatMap(
        (g) => g.findings.map((f) => `${g.gate}:${f.code}`),
      );
      expect(collapsed).toContain("G4:ehp_below_minimum");
    });

    it("reports a stage whose tree has no EHP, whatever the gear measures", async () => {
      const noEhp: Record<string, number> = { ...good, Dps: 5000 };
      delete noEhp.Ehp;
      const found = (
        await chain([at(100, 5000), noEhp], undefined, [at(900, 5000), at(900, 5000)])
      ).flatMap((g) => g.findings.map((f) => `${g.gate}:${f.code}`));
      expect(found).toContain("G4:stat_missing");
    });

    it("requires every stage to have some EHP and damage", async () => {
      const found = await codes([at(0, 0), at(0, 0)]);
      expect(found.filter((c) => c === "G4:ehp_below_minimum")).toHaveLength(2);
      expect(found.filter((c) => c === "G5:dps_below_minimum")).toHaveLength(2);
    });

    it("keeps comparing across a stage without a result", async () => {
      const found = await codes([at(500, 5000), undefined, at(300, 5000)]);
      expect(found).toContain("G4:stats_unavailable");
      expect(found).toContain("G4:ehp_below_minimum");
    });

    it("sends stages that are not in ascending level order back to S6", async () => {
      const gates = await chain([at(500, 5000), at(500, 5000)], [20, 20]);
      const found = gates
        .flatMap((g) => g.findings)
        .find((f) => f.code === "stage_level_not_ascending");
      expect(found).toMatchObject({ gate: "G3", returnTo: "S6" });
    });

    it("rejects fixed thresholds next to derived ones and a ratio outside zero to one", () => {
      const committed = (
        JSON.parse(readFileSync(join(__dirname, "../../../config/agents/stages.json"), "utf8")) as {
          s10: Record<string, unknown>;
        }
      ).s10;
      const parse = (over: object) =>
        StageConfig.shape.s10.safeParse({ ...committed, ...over }).success;
      expect(parse({})).toBe(true);
      expect(parse({ thresholds: [{ fromLevel: 1, minEhp: 1 }] })).toBe(false);
      expect(parse({ derived: { minRatioToBest: 0 } })).toBe(false);
      expect(parse({ derived: { minRatioToBest: 1.1 } })).toBe(false);
    });
  });

  it("does not pass G4 or G5 without configured thresholds", async () => {
    const gates = await runGates(withStats(good), stageAt(90), { ...cfg, thresholds: [] } as never);
    for (const g of ["G4", "G5"]) {
      expect(gates.find((x) => x.gate === g)?.findings.map((f) => f.code)).toContain(
        "check_not_built",
      );
    }
  });

  it("does not pass G3 to G5 without the s10 config block", async () => {
    const gates = await runGates(ctx(), draft());
    for (const g of ["G3", "G4", "G5"]) {
      expect(gates.find((x) => x.gate === g)?.passed).toBe(false);
    }
  });
});

describe("S10 critic context", () => {
  const uncal = { status: "uncalibrated", reason: "no price" };
  const measured = { status: "ok", value: 2, source: { kind: "derived" } };
  const placeholder = {
    slot: "Weapon 1",
    item: { kind: "crafted", baseItemId: "Club", rarity: "normal", mods: [], socketables: [] },
  };
  const read = (d: GuideDraft) =>
    criticContext(d, {}) as {
      notes: string[];
      draft: {
        progression: { stages: { state: { items: { slot: string }[] } }[] };
        gear: { tiers: { upgradeOrder: { slot: string }[] }[] };
      };
    };

  it("leaves the placeholder weapon of a stage out and keeps real items", () => {
    const d = draft({
      progression: {
        stages: [stage({ state: { ...STATE, items: [...STATE.items, placeholder] } })],
      },
    });
    const items = read(d).draft.progression.stages[0]?.state.items.map((e) => e.slot);
    expect(items).toEqual(["Ring 1"]);
    expect(read(d).notes.join(" ")).toContain("draft.gear.tiers");
  });

  it("keeps only measured entries of an upgrade order", () => {
    const tier = draft().gear.tiers[0];
    const d = draft({
      gear: {
        tiers: [
          {
            ...tier,
            upgradeOrder: [
              { slot: "Ring 1", gainPerCost: uncal },
              { slot: "Belt", gainPerCost: measured },
            ],
          },
        ],
      },
    });
    expect(read(d).draft.gear.tiers[0]?.upgradeOrder.map((u) => u.slot)).toEqual(["Belt"]);
  });

  it("does not change the draft it reads", () => {
    const d = draft({
      progression: {
        stages: [stage({ state: { ...STATE, items: [...STATE.items, placeholder] } })],
      },
      gear: draft().gear,
    });
    read(d);
    expect(d.progression.stages[0]?.state.items).toHaveLength(2);
  });
});

describe("S10 critic (G8)", () => {
  const verdict = (over: object = {}) => ({
    reviewed: [...CRITIC_SECTIONS],
    issues: [],
    ...over,
  });
  const g8 = async (v?: object) =>
    (await runGates(ctx(), draft(), undefined, v as never)).find((g) => g.gate === "G8");

  it("fails G8 until the critic has reviewed the guide", async () => {
    const gate = await g8(undefined);
    expect(gate?.passed).toBe(false);
    expect(gate?.findings.map((f) => f.code)).toEqual(["check_not_built"]);
  });

  it("passes G8 when every section was read and nothing was found", async () => {
    expect((await g8(verdict()))?.passed).toBe(true);
  });

  it("turns issues and unread sections into findings", async () => {
    const gate = await g8(
      verdict({
        reviewed: ["summary"],
        issues: [{ section: "faq", message: "Contradicts the gear plan" }],
      }),
    );
    expect(gate?.passed).toBe(false);
    const codes = gate?.findings.map((f) => f.code) ?? [];
    expect(codes).toContain("inconsistency");
    expect(codes).toContain("section_not_reviewed");
  });

  it("heads an issue's message with its kind, and leaves it out when there is none", async () => {
    const gate = await g8(
      verdict({
        issues: [
          { section: "faq", kind: "contradiction", message: "Contradicts the gear plan" },
          { section: "atlas", message: "Fits any build" },
        ],
      }),
    );
    const messages = gate?.findings.map((f) => f.message) ?? [];
    expect(messages).toContain("faq (contradiction): Contradicts the gear plan");
    expect(messages).toContain("atlas: Fits any build");
  });

  it("keeps issues of a kind outside criticBlockingKinds as warnings that do not fail G8", () => {
    const findings = criticGate(
      verdict({
        issues: [
          { section: "atlas", kind: "generic", message: "Fits any build" },
          { section: "playstyle", kind: "order", message: "Step two before step one" },
        ],
      }) as never,
      ctx(),
      ["contradiction"],
    );
    expect(findings.map((f) => [f.code, f.severity, f.returnTo])).toEqual([
      ["critic_note", "warning", undefined],
      ["critic_note", "warning", undefined],
    ]);
  });

  it("lists every issue as an open point once the critic rounds are used up", () => {
    const findings = criticGate(
      verdict({
        issues: [
          { section: "faq", kind: "contradiction", message: "Contradicts the gear plan" },
          { section: "atlas", message: "Unclassified" },
        ],
      }) as never,
      ctx(),
      ["contradiction"],
      true,
    );
    expect(findings.map((f) => [f.code, f.severity])).toEqual([
      ["critic_rounds_used_up", "warning"],
      ["critic_open", "warning"],
      ["critic_open", "warning"],
    ]);
    expect(findings[1]?.message).toBe("faq (contradiction): Contradicts the gear plan");
  });

  it("still fails G8 on unread sections after the last round", () => {
    const findings = criticGate(
      verdict({ reviewed: ["summary"] }) as never,
      ctx(),
      ["contradiction"],
      true,
    );
    expect(findings.some((f) => f.code === "section_not_reviewed" && f.severity === "error")).toBe(
      true,
    );
    expect(findings.some((f) => f.code === "critic_rounds_used_up")).toBe(true);
  });

  it("uses the rounds up once the engine counts maxCriticRounds critic answers", () => {
    const counted = (n?: number) =>
      ({ ...(ctx() as object), ...(n === undefined ? {} : { acceptedCount: () => n }) }) as never;
    expect(criticRoundsUsedUp(counted(4), 5)).toBe(false);
    expect(criticRoundsUsedUp(counted(5), 5)).toBe(true);
    expect(criticRoundsUsedUp(counted(9), undefined)).toBe(false);
    expect(criticRoundsUsedUp(counted(), 5)).toBe(false);
  });

  it("fails G8 on a blocking kind and on an issue without a kind", () => {
    const findings = criticGate(
      verdict({
        issues: [
          { section: "faq", kind: "contradiction", message: "Contradicts the gear plan" },
          { section: "atlas", message: "Unclassified" },
        ],
      }) as never,
      ctx(),
      ["contradiction"],
    );
    expect(findings.map((f) => f.severity)).toEqual(["error", "error"]);
    expect(findings.every((f) => f.returnTo !== undefined)).toBe(true);
  });

  it("returns progression issues to the notes of S6, not to the whole stage with its tree search", async () => {
    const gate = await g8(
      verdict({
        issues: [{ section: "progression", message: "A stage task names a node it lacks" }],
      }),
    );
    expect(gate?.findings.map((f) => f.returnTo)).toEqual(["S6.notes"]);
  });

  it("names the problem as text when the draft cannot be assembled", () => {
    const c = { run: { request: {} }, result: () => undefined } as never as PipelineContext;
    const out = criticTask(c, { promptVersion: "t" } as StageConfig, {
      chosen: {} as never,
      target: {} as never,
      mainSkillId: "G",
    });
    expect(typeof out).toBe("string");
  });
});

describe("S10 after the gates", () => {
  const f = (gate: string, code: string, returnTo?: string) => ({
    gate,
    severity: "error",
    code,
    message: "m",
    ...(returnTo === undefined ? {} : { returnTo }),
  });
  const report = (findings: object[]) => ({
    passed: false,
    gates: [{ gate: "G2", passed: false, findings }],
    critic: null,
  });
  const ctxWith = (results: Record<string, unknown>) =>
    ({ result: (k: string) => results[k] }) as never as PipelineContext;

  it("sends the earliest causing stage back with its findings", () => {
    const step = afterReport(
      ctxWith({
        "S10.report": report([f("G7", "a", "S8"), f("G2", "b", "S6"), f("G2", "c", "S6")]),
      }),
      2,
    );
    expect(step).toMatchObject({ kind: "return", stage: "S6", maxReturns: 2 });
    expect(step?.kind === "return" && step.findings.map((x) => x.code)).toEqual(["b", "c"]);
  });

  it("sends every named part of the stage back in one return", () => {
    const step = afterReport(
      ctxWith({
        "S10.report": report([f("G8", "a", "S9.summary"), f("G8", "b", "S9.faq")]),
      }),
      2,
    );
    expect(step).toMatchObject({ kind: "return", stage: "S9.summary" });
    expect(step?.kind === "return" && step.findings.map((x) => x.code)).toEqual(["a", "b"]);
  });

  it("leaves a passed report to the publishing step", () => {
    const passed = {
      passed: true,
      gates: [{ gate: "G2", passed: true, findings: [] }],
      critic: null,
    };
    expect(afterReport(ctxWith({ "S10.report": passed }), 2)).toBeNull();
  });

  it("stops when no stage can fix what is open", () => {
    const step = afterReport(ctxWith({ "S10.report": report([f("G3", "check_not_built")]) }), 2);
    expect(step).toMatchObject({ kind: "blocked", error: { code: "validation_failed" } });
  });

  it("names an unreadable report", () => {
    expect(afterReport(ctxWith({ "S10.report": 5 }), 2)).toMatchObject({
      kind: "blocked",
      error: { code: "invalid_report" },
    });
  });

  it("recomputes a report that was made without the stored critic verdict", () => {
    const verdict = { reviewed: [...CRITIC_SECTIONS], issues: [] };
    expect(reportIsCurrent(ctxWith({}))).toBe(false);
    expect(reportIsCurrent(ctxWith({ "S10.report": report([]) }))).toBe(true);
    expect(reportIsCurrent(ctxWith({ "S10.report": report([]), "S10.critic": verdict }))).toBe(
      false,
    );
    expect(
      reportIsCurrent(
        ctxWith({ "S10.report": { ...report([]), critic: verdict }, "S10.critic": verdict }),
      ),
    ).toBe(true);
  });

  it("requires the critic to name every section it read", () => {
    expect(CriticVerdict.safeParse({ reviewed: ["summary"], issues: [] }).success).toBe(false);
  });

  it("rejects critic messages with digits and duplicate reviewed sections", () => {
    const base = { reviewed: [...CRITIC_SECTIONS], issues: [] };
    expect(CriticVerdict.safeParse(base).success).toBe(true);
    expect(
      CriticVerdict.safeParse({ ...base, reviewed: [...CRITIC_SECTIONS, "summary"] }).success,
    ).toBe(false);
    expect(
      CriticVerdict.safeParse({ ...base, issues: [{ section: "faq", message: "Needs 5 more" }] })
        .success,
    ).toBe(false);
  });
});
