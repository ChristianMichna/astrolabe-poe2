import { describe, expect, it } from "vitest";
import {
  BuildRequest,
  BuildState,
  CraftingPlan,
  GUIDE_FILE_FORMAT,
  GuideDocument,
  GuideFile,
  GuideListView,
  GuideView,
  ItemSpec,
  PRESENTATION_ONLY_FIELDS,
  isPresentationOnlyField,
  NextUpgrade,
  NextUpgrades,
  ProgressionStage,
  PublishedGuide,
  ResearchFinding,
  ResearchFindings,
  RichText,
} from "../src/index.js";
import { without } from "./helpers.js";

const releaseId = "poe2-9.8.7+r3";
const calcOk = { status: "ok", calcId: "calc-1" } as const;
const text = (t: string) => [{ type: "text", text: t }];
const pob = {
  kind: "pob",
  pobVersion: "v9.9.9",
  dataReleaseId: releaseId,
  calcProfile: "fixture-profile",
  calcId: "calc-1",
} as const;

const request = {
  dataReleaseId: releaseId,
  skillIdea: "Fixture idea",
  mainSkillId: "Fixture/Gems/Main",
  mode: { hardcore: false, ssf: false },
  budget: { leveling: "tier-a", endgame: "tier-b" },
  preferences: {
    focus: "allround",
    pace: "balanced",
    complexityTolerance: "medium",
  },
};

const state = {
  classId: "fixture_class",
  ascendancyId: "fixture_asc",
  level: 10,
  tree: { allocated: [{ nodeId: "fixture_node_1" }] },
  skills: [
    {
      key: "main",
      role: "main",
      gem: { gemId: "Fixture/Gems/Main", level: 5 },
      supports: [{ gemId: "Fixture/Gems/Support", level: 5 }],
    },
  ],
  items: [{ slot: "FixtureSlot", item: { kind: "unique", uniqueId: "Fixture Unique" } }],
};

const stage = {
  key: "stage-1",
  order: 0,
  label: "Fixture stage",
  kind: "campaign",
  levelRange: [1, 10],
  state,
  allocationOrder: ["fixture_node_1"],
  tasks: [text("Fixture task")],
  calcs: { "fixture-profile": calcOk },
};

const market = {
  kind: "market",
  provider: "fixture-market",
  league: "Fixture League",
  fetchedAt: "2026-01-01T00:00:00Z",
  confidence: "low",
} as const;
const price = {
  status: "ok",
  value: { amount: 1, currencyItemId: "Fixture/Currency/A" },
  source: market,
};
const uncal = { status: "uncalibrated", reason: "no market data" };

const crafting = {
  key: "craft-1",
  slot: "FixtureSlot",
  target: {
    kind: "crafted",
    baseItemId: "Fixture/Items/BaseAlpha",
    rarity: "fixture_rarity",
    mods: [{ modId: "FixtureMod1", required: true }],
  },
  start: { baseItemId: "Fixture/Items/BaseAlpha", itemLevel: 1, cost: uncal },
  steps: [
    {
      order: 0,
      actionIds: ["Fixture/Currency/A"],
      goal: text("Fixture goal"),
      successChance: uncal,
      expectedAttempts: uncal,
      expectedCost: uncal,
      onFail: { action: "goto", order: 0 },
    },
  ],
  expectedTotal: uncal,
};

const guide = {
  metadata: {
    guideId: "00000000-0000-4000-8000-000000000001",
    revision: 0,
    schemaVersion: 1,
    dataReleaseId: releaseId,
    pobVersion: "v9.9.9",
    generatedAt: "2026-01-01T00:00:00Z",
    models: [{ taskClass: "planner", model: "fixture-model" }],
    promptVersions: { "S2.archetype": "1" },
  },
  request,
  summary: {
    classId: "fixture_class",
    ascendancyId: "fixture_asc",
    mainSkillId: "Fixture/Gems/Main",
    damageTypes: ["fixture_damage"],
    scalingAxes: text("Fixture scaling"),
    defenceLayers: ["fixture_defence"],
    playstyle: text("Fixture playstyle"),
    complexity: "low",
    strengths: [text("Fixture strength")],
    weaknesses: [text("Fixture weakness")],
    budgetRange: { from: "tier-a", to: "tier-b" },
    suitability: { softcore: true, hardcore: false, ssf: true },
  },
  mechanics: {
    explanation: [
      { type: "text", text: "Fixture deals " },
      { type: "calc", ref: { calcId: "calc-1", stat: "FixtureStatA" } },
      { type: "entity", ref: { kind: "gem", id: "Fixture/Gems/Main" } },
    ],
    decisions: [{ reason: text("Fixture reason") }],
  },
  progression: { stages: [stage] },
  gear: {
    tiers: [
      {
        budgetTier: "tier-a",
        slots: [
          {
            slot: "FixtureSlot",
            priority: "core",
            target: state.items[0]?.item,
            acquisition: "drop",
            cost: price,
          },
        ],
        upgradeOrder: [{ slot: "FixtureSlot", gainPerCost: uncal }],
      },
    ],
  },
  crafting: [crafting],
  playstyle: {
    rotation: text("Fixture rotation"),
    mapping: text("Fixture mapping"),
    bossing: text("Fixture bossing"),
    positioning: text("Fixture positioning"),
    bossMechanics: [],
  },
  atlas: { strategy: text("Fixture atlas"), avoidMods: [] },
  variants: [{ kind: "ssf", explanation: text("Fixture ssf") }],
  faq: [{ question: text("Fixture q"), answer: text("Fixture a") }],
};

describe("BuildRequest", () => {
  it("accepts a minimal request and applies defaults", () => {
    const r = BuildRequest.parse(request);
    expect(r.exclusions).toEqual([]);
    expect(r.preferences.defenceLayers).toEqual([]);
  });

  it("rejects budget tiers that are not config ids", () => {
    const bad = { ...request, budget: { leveling: "Tier A", endgame: "tier-b" } };
    expect(BuildRequest.safeParse(bad).success).toBe(false);
  });
});

describe("BuildState", () => {
  it("accepts a state with defaults for weapon set and config", () => {
    const s = BuildState.parse(state);
    expect(s.tree.allocated[0]?.weaponSet).toBe(0);
    expect(s.config).toEqual({});
  });

  it("a skill setup may name the stat set PoB calculates (0.72.0); absent stays absent", () => {
    const [skill] = BuildState.parse(state).skills;
    expect(skill?.statSet).toBeUndefined();
    const withSet = { ...state, skills: [{ ...state.skills[0], statSet: 2 }] };
    expect(BuildState.parse(withSet).skills[0]?.statSet).toBe(2);
    for (const statSet of [0, -1, 1.5, "2"]) {
      const bad = { ...state, skills: [{ ...state.skills[0], statSet }] };
      expect(BuildState.safeParse(bad).success).toBe(false);
    }
  });

  it("items are either a unique or a crafted base with mod ids", () => {
    expect(ItemSpec.safeParse({ kind: "unique" }).success).toBe(false);
    expect(
      ItemSpec.safeParse({ kind: "crafted", baseItemId: "b", rarity: "r", mods: [{ modId: "m" }] })
        .success,
    ).toBe(false); // required flag missing
  });

  it("mod rolls are fractions of the catalog range, not values", () => {
    const mod = { modId: "m", required: true, rollFraction: 1.5 };
    const item = { kind: "crafted", baseItemId: "b", rarity: "r", mods: [mod] };
    expect(ItemSpec.safeParse(item).success).toBe(false);
  });
});

describe("RichText", () => {
  it("has no number segment: numbers come only as calc references", () => {
    expect(RichText.safeParse([{ type: "number", value: 5 }]).success).toBe(false);
    expect(RichText.safeParse([]).success).toBe(false);
  });
});

describe("stages", () => {
  it("progression stage needs an ascending level range and tasks", () => {
    expect(ProgressionStage.safeParse(stage).error).toBeUndefined();
    expect(ProgressionStage.safeParse({ ...stage, levelRange: [10, 1] }).success).toBe(false);
    expect(ProgressionStage.safeParse({ ...stage, tasks: [] }).success).toBe(false);
  });

  it("a stage may say that its respec check could not be calculated", () => {
    expect(ProgressionStage.parse(stage).respecSkipped).toBeUndefined();
    for (const reason of ["evaluation_failed", "evaluation_budget"] as const) {
      expect(ProgressionStage.parse({ ...stage, respecSkipped: reason }).respecSkipped).toBe(
        reason,
      );
    }
    expect(ProgressionStage.safeParse({ ...stage, respecSkipped: "unknown" }).success).toBe(false);
  });

  describe("respecDeclined (0.40.0)", () => {
    const altCalc = "calc-alt";
    const gain = {
      status: "ok",
      value: 0.5,
      source: {
        kind: "derived",
        formula: "fixture.respec-gain",
        formulaVersion: "1",
        inputs: [pob, { ...pob, calcId: altCalc }],
      },
    } as const;
    const declined = {
      reasons: ["refund_too_large", "gain_below_threshold"],
      metric: "FixtureMetric",
      refunds: ["fixture_node_1"],
      alternative: { calcs: { "fixture-profile": { status: "ok", calcId: altCalc } } },
      gain,
    };
    const withDeclined = (d: unknown, extra: object = {}) =>
      ProgressionStage.safeParse({ ...stage, ...extra, respecDeclined: d });

    it("a stage may say that the rule turned a measured respec down", () => {
      expect(ProgressionStage.parse(stage).respecDeclined).toBeUndefined();
      const parsed = withDeclined(declined);
      expect(parsed.error).toBeUndefined();
      expect(parsed.data?.respecDeclined?.reasons).toEqual([
        "refund_too_large",
        "gain_below_threshold",
      ]);
      const uncalibrated = { status: "uncalibrated", reason: "fixture" };
      expect(withDeclined({ ...declined, gain: uncalibrated }).success).toBe(true);
    });

    it("needs known, unique reasons and unique refunds", () => {
      expect(withDeclined({ ...declined, reasons: [] }).success).toBe(false);
      expect(withDeclined({ ...declined, reasons: ["unknown"] }).success).toBe(false);
      const twice = ["refund_too_large", "refund_too_large"];
      expect(withDeclined({ ...declined, reasons: twice }).success).toBe(false);
      expect(withDeclined({ ...declined, refunds: [] }).success).toBe(false);
      const refunds = ["fixture_node_1", "fixture_node_1"];
      expect(withDeclined({ ...declined, refunds }).success).toBe(false);
    });

    it("has no free number: the gain is derived from the stage's and the alternative's PoB calcs", () => {
      expect(withDeclined({ ...declined, gain: 0.5 }).success).toBe(false);
      const onePob = { ...gain, source: { ...gain.source, inputs: [pob] } };
      expect(withDeclined({ ...declined, gain: onePob }).success).toBe(false);
      const notAlternative = {
        ...gain,
        source: { ...gain.source, inputs: [pob, { ...pob, calcId: "calc-other" }] },
      };
      expect(withDeclined({ ...declined, gain: notAlternative }).success).toBe(false);
      const notStage = {
        ...gain,
        source: {
          ...gain.source,
          inputs: [{ ...pob, calcId: "calc-other" }, gain.source.inputs[1]],
        },
      };
      expect(withDeclined({ ...declined, gain: notStage }).success).toBe(false);
      const fromPob = { status: "ok", value: 0.5, source: pob };
      expect(withDeclined({ ...declined, gain: fromPob }).success).toBe(false);
    });

    it("needs the stage's own calculation to be ok and different from the re-pick's", () => {
      const failed = { status: "failed", error: { code: "fixture", message: "fixture" } };
      expect(withDeclined(declined, { calcs: { "fixture-profile": failed } }).success).toBe(false);
      // The re-pick measured under the stage's calcId: one calculation counted twice.
      const sameCalc = {
        ...declined,
        alternative: { calcs: { "fixture-profile": calcOk } },
        gain: { ...gain, source: { ...gain.source, inputs: [pob, pob] } },
      };
      expect(withDeclined(sameCalc).success).toBe(false);
    });

    it("measures the re-pick at least once, only with profiles of the stage", () => {
      expect(withDeclined({ ...declined, alternative: { calcs: {} } }).success).toBe(false);
      const otherProfile = {
        ...declined,
        alternative: { calcs: { "other-profile": { status: "ok", calcId: altCalc } } },
      };
      expect(withDeclined(otherProfile).success).toBe(false);
      const uncalibrated = { status: "uncalibrated", reason: "fixture" };
      expect(withDeclined({ ...otherProfile, gain: uncalibrated }).success).toBe(false);
    });

    it("refunds stay allocated and exclude respecs or a skipped check in the stage", () => {
      expect(withDeclined({ ...declined, refunds: ["fixture_node_9"] }).success).toBe(false);
      expect(withDeclined(declined, { respecs: ["fixture_node_1"] }).success).toBe(false);
      expect(withDeclined(declined, { respecSkipped: "evaluation_budget" }).success).toBe(false);
    });
  });

  it("a crafting plan may name the gear tier it belongs to", () => {
    expect(CraftingPlan.safeParse({ ...crafting, tier: "mid" }).error).toBeUndefined();
    expect(CraftingPlan.safeParse({ ...crafting, tier: "" }).success).toBe(false);
  });

  it("crafting costs are measured: uncalibrated is explicit, a bare number is rejected", () => {
    expect(CraftingPlan.safeParse(crafting).error).toBeUndefined();
    const bare = { ...crafting, expectedTotal: 12 };
    expect(CraftingPlan.safeParse(bare).success).toBe(false);
  });
});

describe("number provenance in plans", () => {
  it("prices may not claim a PoB source", () => {
    const pobPrice = { ...price, source: pob };
    const g = structuredClone(guide);
    const slot = g.gear.tiers[0]?.slots[0];
    if (!slot) throw new Error("fixture changed");
    (slot as { cost: unknown }).cost = pobPrice;
    expect(GuideDocument.safeParse(g).success).toBe(false);
  });

  it("chances must be within 0..1 and from game data or derived", () => {
    const step = crafting.steps[0];
    const gamedata = {
      kind: "gamedata",
      dataReleaseId: releaseId,
      entity: { kind: "mod", id: "FixtureMod1" },
      field: "/spawnWeights/0/weight",
    };
    const ok = { ...step, successChance: { status: "ok", value: 0.5, source: gamedata } };
    expect(CraftingPlan.safeParse({ ...crafting, steps: [ok] }).error).toBeUndefined();
    const tooBig = { ...step, successChance: { status: "ok", value: 2, source: gamedata } };
    expect(CraftingPlan.safeParse({ ...crafting, steps: [tooBig] }).success).toBe(false);
    const fromMarket = { ...step, successChance: { status: "ok", value: 0.5, source: market } };
    expect(CraftingPlan.safeParse({ ...crafting, steps: [fromMarket] }).success).toBe(false);
  });

  it("carries the whole-strategy chance and attempts optionally, with the same checks", () => {
    const derived = {
      kind: "derived",
      formula: "fixture",
      formulaVersion: "1",
      inputs: [
        {
          kind: "gamedata",
          dataReleaseId: releaseId,
          entity: { kind: "mod", id: "FixtureMod1" },
          field: "/spawnWeights/0/weight",
        },
      ],
    };
    const plan = {
      ...crafting,
      successChance: { status: "ok", value: 0.015, source: derived },
      expectedAttempts: { status: "ok", value: 65, source: derived },
    };
    expect(CraftingPlan.safeParse(plan).error).toBeUndefined();
    expect(CraftingPlan.safeParse(crafting).error).toBeUndefined();
    const tooBig = { ...plan, successChance: { status: "ok", value: 2, source: derived } };
    expect(CraftingPlan.safeParse(tooBig).success).toBe(false);
    const fromMarket = { ...plan, successChance: { status: "ok", value: 0.5, source: market } };
    expect(CraftingPlan.safeParse(fromMarket).success).toBe(false);
    const negative = { ...plan, expectedAttempts: { status: "ok", value: -1, source: derived } };
    expect(CraftingPlan.safeParse(negative).success).toBe(false);
  });
});

describe("next upgrades of a gear tier (S7)", () => {
  const pobInput = (calcId: string) => ({ ...pob, calcId });
  const derived = (formula: string, inputs: unknown[]) => ({
    kind: "derived",
    formula,
    formulaVersion: "1",
    inputs,
  });
  const twoCalcs = [pobInput("calc-tier"), pobInput("calc-candidate")];
  const upgrade = {
    slot: "FixtureSlot",
    candidate: { kind: "item", item: state.items[0]?.item, fromTier: "tier-b" },
    deltas: {
      status: "ok",
      value: { FixtureStatA: 12 },
      source: derived("gear.upgrade-delta", twoCalcs),
    },
    gain: { status: "ok", value: 0.1, source: derived("gear.upgrade-gain", twoCalcs) },
    price,
    gainPerCost: {
      status: "ok",
      value: 0.1,
      source: derived("gear.upgrade-gain-per-cost", [...twoCalcs, market]),
    },
  };
  const tierWith = (nextUpgrades: unknown) => {
    const g = structuredClone(guide);
    const tier = g.gear.tiers[0];
    if (!tier) throw new Error("fixture changed");
    (tier as { nextUpgrades?: unknown }).nextUpgrades = nextUpgrades;
    return g;
  };

  it("accepts an ordered list whose numbers come from PoB, the market or are derived", () => {
    const list = {
      status: "ok",
      calcProfile: "fixture-profile",
      metrics: ["FixtureStatA"],
      entries: [upgrade],
    };
    expect(GuideDocument.safeParse(tierWith(list)).error).toBeUndefined();
    expect(NextUpgrades.safeParse(list).error).toBeUndefined();
    // plans written before 0.37.0 have no list
    expect(GuideDocument.safeParse(guide).error).toBeUndefined();
  });

  it("says why a tier has no list instead of an empty one", () => {
    const empty = { status: "ok", calcProfile: "fixture-profile", metrics: ["A"], entries: [] };
    expect(NextUpgrades.safeParse(empty).success).toBe(false);
    const why = { status: "unavailable", reason: "This is the highest budget tier of the run." };
    expect(GuideDocument.safeParse(tierWith(why)).error).toBeUndefined();
  });

  it("allows a gain per cost only with a measured gain and a positive measured price", () => {
    expect(NextUpgrade.safeParse({ ...upgrade, price: uncal }).success).toBe(false);
    const free = { ...price, value: { ...price.value, amount: 0 } };
    expect(NextUpgrade.safeParse({ ...upgrade, price: free }).success).toBe(false);
    expect(NextUpgrade.safeParse({ ...upgrade, gain: uncal }).success).toBe(false);
    const priceless = { ...upgrade, price: uncal, gainPerCost: uncal };
    expect(NextUpgrade.safeParse(priceless).error).toBeUndefined();
  });

  it("never takes deltas or prices from a source that cannot produce them", () => {
    const pobDeltas = { ...upgrade.deltas, source: pobInput("calc-candidate") };
    expect(NextUpgrade.safeParse({ ...upgrade, deltas: pobDeltas }).success).toBe(false);
    expect(NextUpgrade.safeParse({ ...upgrade, price: { ...price, source: pob } }).success).toBe(
      false,
    );
    const failed = { status: "failed", error: { code: "calc_failed", message: "no result" } };
    expect(NextUpgrade.safeParse({ ...upgrade, deltas: failed, gainPerCost: uncal }).success).toBe(
      false,
    ); // a gain without deltas
    expect(
      NextUpgrade.safeParse({ ...upgrade, deltas: failed, gain: failed, gainPerCost: failed })
        .error,
    ).toBeUndefined();
  });

  it("derives deltas from two PoB calculations and covers every metric of the list", () => {
    const oneCalc = {
      ...upgrade.deltas,
      source: derived("gear.upgrade-delta", [pobInput("calc-candidate"), market]),
    };
    expect(NextUpgrade.safeParse({ ...upgrade, deltas: oneCalc }).success).toBe(false);
    const list = (metrics: string[]) => ({
      status: "ok",
      calcProfile: "fixture-profile",
      metrics,
      entries: [upgrade],
    });
    expect(NextUpgrades.safeParse(list(["FixtureStatA"])).error).toBeUndefined();
    expect(NextUpgrades.safeParse(list(["FixtureStatA", "FixtureStatB"])).success).toBe(false);
    // a failed entry has no deltas to check, and the count of unmeasured candidates is optional
    const failed = { status: "failed", error: { code: "calc_failed", message: "no result" } };
    const failing = { ...upgrade, deltas: failed, gain: failed, gainPerCost: failed };
    const withCount = { ...list(["FixtureStatB"]), entries: [failing], notMeasured: 3 };
    expect(NextUpgrades.safeParse(withCount).error).toBeUndefined();
    expect(NextUpgrades.safeParse({ ...withCount, notMeasured: -1 }).success).toBe(false);
  });

  it("flags a gain of zero or less as not an upgrade, without a gain per cost", () => {
    const gainOf = (value: number) => ({ ...upgrade.gain, value });
    const flat = { ...upgrade, gain: gainOf(0), gainPerCost: uncal };
    expect(NextUpgrade.safeParse(flat).success).toBe(false); // flag missing
    expect(NextUpgrade.safeParse({ ...flat, notAnUpgrade: true }).error).toBeUndefined();
    const worse = { ...upgrade, gain: gainOf(-0.1), notAnUpgrade: true };
    expect(NextUpgrade.safeParse(worse).success).toBe(false); // a ratio of a loss
    expect(NextUpgrade.safeParse({ ...upgrade, notAnUpgrade: true }).success).toBe(false);
  });

  it("names dependent slots that change together with the candidate's slot", () => {
    const candidate = {
      ...upgrade.candidate,
      with: [{ slot: "FixtureOffHand" }, { slot: "FixtureOther", item: state.items[0]?.item }],
    };
    const parsed = NextUpgrade.parse({ ...upgrade, candidate });
    expect(parsed.candidate.with.map((w) => [w.slot, w.item === undefined])).toEqual([
      ["FixtureOffHand", true],
      ["FixtureOther", false],
    ]);
    expect(NextUpgrade.parse(upgrade).candidate.with).toEqual([]);
    // a slot the next tier leaves empty is listed with a reason, never with measured deltas
    const emptied = { ...upgrade.candidate, item: undefined, with: [{ slot: "FixtureOffHand" }] };
    expect(NextUpgrade.safeParse({ ...upgrade, candidate: emptied }).success).toBe(false);
    const why = { status: "uncalibrated", reason: "The next tier leaves FixtureSlot empty." };
    const listed = {
      ...upgrade,
      candidate: emptied,
      deltas: why,
      gain: why,
      price: uncal,
      gainPerCost: why,
    };
    expect(NextUpgrade.safeParse(listed).error).toBeUndefined();
  });
});

describe("PublishedGuide", () => {
  it("requires a passed validation report", () => {
    expect(PublishedGuide.safeParse(guide).success).toBe(false);
    const validation = {
      gates: [{ gate: "G1", passed: true, findings: [] }],
      completenessScore: 95,
      scoringConfigVersion: "1",
      passed: true,
    };
    expect(PublishedGuide.safeParse({ ...guide, validation }).error).toBeUndefined();
    const failed = { ...validation, passed: false };
    expect(PublishedGuide.safeParse({ ...guide, validation: failed }).success).toBe(false);
  });
});

describe("GuideView", () => {
  const validation = {
    gates: [{ gate: "G1", passed: true, findings: [] }],
    completenessScore: 95,
    scoringConfigVersion: "1",
    passed: true,
  };
  const published = { ...guide, validation };
  const view = {
    guide: published,
    catalogReleaseId: "poe2-9.8.7+r4",
    current: false,
    gear: [],
    names: {},
    results: {},
    unresolved: [],
  };
  const carriedOver = {
    fromReleaseId: releaseId,
    verdict: "unaffected",
    checkedAt: "2026-11-29T12:00:00Z",
  } as const;

  it("carries a guide of an older release over with the release it was built with", () => {
    expect(GuideView.safeParse({ ...view, carriedOver }).error).toBeUndefined();
    expect(
      GuideView.safeParse({ ...view, carriedOver: { ...carriedOver, verdict: "needs-recalc" } })
        .error,
    ).toBeUndefined();
  });

  it("refuses a carry-over for a current guide, a broken check or another source release", () => {
    expect(
      GuideView.safeParse({ ...view, catalogReleaseId: releaseId, current: true, carriedOver })
        .success,
    ).toBe(false);
    expect(
      GuideView.safeParse({ ...view, carriedOver: { ...carriedOver, verdict: "broken" } }).success,
    ).toBe(false);
    expect(
      GuideView.safeParse({
        ...view,
        carriedOver: { ...carriedOver, fromReleaseId: "poe2-9.8.7+r1" },
      }).success,
    ).toBe(false);
  });
});

describe("PRESENTATION_ONLY_FIELDS", () => {
  it("names the picture field and cannot be changed at run time", () => {
    expect(PRESENTATION_ONLY_FIELDS).toContain("/icon");
    expect(Object.isFrozen(PRESENTATION_ONLY_FIELDS)).toBe(true);
  });

  it("counts gem texts and fields below a listed one, never stats or look-alike names", () => {
    for (const path of [
      "/icon",
      "/description",
      "/levels/3/statSetTexts",
      "/levels/3/statSetTexts/0/lines/2",
    ])
      expect(isPresentationOnlyField(path), path).toBe(true);
    for (const path of [
      "/levels/3/stats",
      "/levels/x/statSetTexts",
      "/levels",
      "/iconSet",
      "/descriptionId",
      "/name",
    ])
      expect(isPresentationOnlyField(path), path).toBe(false);
  });
});

describe("GuideFile", () => {
  const validation = {
    gates: [{ gate: "G1", passed: true, findings: [] }],
    completenessScore: 95,
    scoringConfigVersion: "1",
    passed: true,
  };
  const result = {
    calcId: "calc-1",
    pobVersion: "v9.9.9",
    dataReleaseId: "poe2-9.8.7+r3",
    calcProfile: "fixture-profile",
    inputHash: "a".repeat(64),
    computedAt: "2026-01-01T00:00:00Z",
    stats: { FixtureStatA: 1 },
    warnings: [],
    unsupportedMods: [],
  };
  const file = {
    format: GUIDE_FILE_FORMAT,
    version: 1,
    guide: { ...guide, validation },
    results: { "calc-1": result },
  };

  it("accepts a guide with its results", () => {
    expect(GuideFile.safeParse(file).error).toBeUndefined();
  });

  it("rejects a file without the result of a calcId the guide refers to", () => {
    const missing = GuideFile.safeParse({ ...file, results: {} });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.map((i) => i.path.join("."))).toContain("results");
    const wrongKey = GuideFile.safeParse({ ...file, results: { "calc-2": result } });
    expect(wrongKey.error?.issues.map((i) => i.path.join("."))).toContain("results.calc-2");
  });

  it("rejects another format, version or a result under the wrong calcId", () => {
    expect(GuideFile.safeParse({ ...file, format: "other" }).success).toBe(false);
    expect(GuideFile.safeParse({ ...file, version: 2 }).success).toBe(false);
    const wrong = GuideFile.safeParse({ ...file, results: { "calc-2": result } });
    expect(wrong.success).toBe(false);
  });
});

describe("GuideDocument", () => {
  it("accepts a complete fixture guide", () => {
    expect(GuideDocument.safeParse(guide).error).toBeUndefined();
  });

  it.each([
    "metadata",
    "request",
    "summary",
    "mechanics",
    "progression",
    "gear",
    "crafting",
    "playstyle",
    "atlas",
    "variants",
    "faq",
  ])("rejects a guide without %s", (part) => {
    const g = without(guide, part as keyof typeof guide);
    expect(GuideDocument.safeParse(g).success).toBe(false);
  });
});

describe("research findings (ADR-0006)", () => {
  const finding = {
    id: "boss-order",
    section: "playstyle",
    topic: "Order of the boss phases",
    claim: [{ type: "text", text: "Fixture claim in the researcher's own words." }],
    source: {
      url: "https://example.test/guide",
      title: "Fixture guide",
      retrievedAt: "2026-11-28T00:00:00Z",
    },
  };

  it("accepts a finding, defaults its entities and lets text cite it", () => {
    const parsed = ResearchFinding.parse(finding);
    expect(parsed.entities).toEqual([]);
    expect(
      RichText.parse([
        { type: "text", text: "See" },
        { type: "source", id: "boss-order" },
      ]),
    ).toHaveLength(2);
  });

  it("rejects links that are not https and findings without a source", () => {
    expect(() =>
      ResearchFinding.parse({
        ...finding,
        source: { ...finding.source, url: "http://example.test" },
      }),
    ).toThrow();
    expect(() =>
      ResearchFinding.parse({
        ...finding,
        source: { ...finding.source, url: "https://user:pw@example.test/" },
      }),
    ).toThrow();
    expect(() =>
      ResearchFinding.parse({
        ...finding,
        source: { ...finding.source, url: "javascript:alert(1)" },
      }),
    ).toThrow();
    for (const url of [
      "https://example.test\\@evil.example/",
      "https://example.test:99999/",
      "https://[::1]/",
      "https://example.test/a\tb",
      "https://example.test/a\nb",
      "https://example.test/a b",
    ]) {
      expect(() =>
        ResearchFinding.parse({ ...finding, source: { ...finding.source, url } }),
      ).toThrow();
    }
    expect(() => ResearchFinding.parse(without(finding, "source"))).toThrow();
    expect(() => RichText.parse([{ type: "source", id: "Not A Slug" }])).toThrow();
  });

  it("keeps the ids of a guide's findings unique", () => {
    expect(() => ResearchFindings.parse([finding, finding])).toThrow(/not unique/);
    expect(ResearchFindings.parse([finding])).toHaveLength(1);
  });
});

describe("GuideListView archive (0.38.0)", () => {
  const item = {
    guideId: "g-1",
    dataReleaseId: "poe2-1.0.0+r1",
    generatedAt: "2026-11-29T10:00:00Z",
    ascendancyId: "asc",
    mainSkillId: "skill",
    current: true,
    origin: "run",
    mode: { hardcore: false, ssf: false },
  };

  it("reads an answer without `archived` as an empty archive", () => {
    expect(GuideListView.parse({ guides: [item] }).archived).toEqual([]);
  });

  it("accepts archived guides and requires the replacement for a superseded one", () => {
    const ok = GuideListView.parse({
      guides: [item],
      archived: [
        { ...item, guideId: "g-2", reason: "superseded", supersededBy: "g-1" },
        { ...item, guideId: "g-3", current: false, reason: "older-data" },
      ],
    });
    expect(ok.archived).toHaveLength(2);
    expect(
      GuideListView.safeParse({
        guides: [],
        archived: [{ ...item, reason: "superseded" }],
      }).success,
    ).toBe(false);
    expect(
      GuideListView.safeParse({ guides: [], archived: [{ ...item, reason: "deleted" }] }).success,
    ).toBe(false);
  });

  it("rejects a guide listed twice and a replacement that is not listed", () => {
    expect(
      GuideListView.safeParse({
        guides: [item],
        archived: [{ ...item, reason: "older-data" }],
      }).success,
    ).toBe(false);
    expect(
      GuideListView.safeParse({
        guides: [item],
        archived: [{ ...item, guideId: "g-2", reason: "superseded", supersededBy: "nope" }],
      }).success,
    ).toBe(false);
    expect(
      GuideListView.safeParse({
        guides: [item],
        archived: [{ ...item, guideId: "g-2", reason: "older-data", supersededBy: "g-1" }],
      }).success,
    ).toBe(false);
    expect(
      GuideListView.safeParse({
        guides: [item],
        archived: [{ ...item, guideId: "g-2", reason: "superseded", supersededBy: "g-1" }],
      }).success,
    ).toBe(true);
  });

  it("accepts carriedOver as in the guide view, on an older guide only", () => {
    const carriedOver = {
      fromReleaseId: "poe2-0.9.0+r1",
      verdict: "unaffected",
      checkedAt: "2026-11-29T10:00:00Z",
    };
    const older = { ...item, current: false, dataReleaseId: "poe2-0.9.0+r1" };
    expect(GuideListView.safeParse({ guides: [{ ...older, carriedOver }] }).success).toBe(true);
    expect(
      GuideListView.safeParse({
        guides: [{ ...older, carriedOver: { ...carriedOver, verdict: "broken" } }],
      }).success,
    ).toBe(false);
    // A confirmed guide is not archived for older data.
    expect(
      GuideListView.safeParse({
        guides: [],
        archived: [{ ...older, carriedOver, reason: "older-data" }],
      }).success,
    ).toBe(false);
    // Built with the running release, or checked from another release: nothing to carry over.
    expect(GuideListView.safeParse({ guides: [{ ...item, carriedOver }] }).success).toBe(false);
    expect(
      GuideListView.safeParse({
        guides: [{ ...older, carriedOver: { ...carriedOver, fromReleaseId: "poe2-0.8.0+r1" } }],
      }).success,
    ).toBe(false);
  });

  it("needs the game mode on a listed guide", () => {
    expect(GuideListView.safeParse({ guides: [without(item, "mode")] }).success).toBe(false);
  });
});
