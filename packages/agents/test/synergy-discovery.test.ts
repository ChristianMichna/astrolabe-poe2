import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BuildState } from "@astrolabe/contracts/build";
import { UniqueItemId } from "@astrolabe/contracts/common";
import { SynergyCandidate } from "@astrolabe/contracts/synergy";
import type { CalcPort, CatalogEntry, CatalogPort } from "../src/ports.js";
import {
  DiscoveryConfig,
  createMemberPlacer,
  discoverSynergies,
  verdictOf,
} from "../src/synergy-discovery.js";

// Fantasy entities and numbers: the test checks the measurement logic, not game facts.
const CONFIG_PATH = "config/synergy/discovery.json";
const config = DiscoveryConfig.parse(
  JSON.parse(readFileSync(resolve(import.meta.dirname, "../../..", CONFIG_PATH), "utf8")),
);
const oneProfile = { ...config, objectives: [{ profile: "mapping", stat: "Power" }] };

/** Fantasy facts every affix mod of the fixtures shares unless it overrides them. */
const affix = {
  generationType: "outer",
  domains: ["Item"],
  requiredLevel: 1,
  spawnWeights: [{ tag: "trinket", weight: 10 }],
};
const entities: Record<string, unknown> = {
  "uniqueItem:Glass Idol, Plain Ring": { baseItemId: "Plain Ring" },
  "uniqueItem:Mirror Coat, Plain Vest": { baseItemId: "Plain Vest" },
  "uniqueItem:Twin Idol, Plain Ring": { baseItemId: "Plain Ring" },
  "baseItem:Plain Ring": { itemClass: "Ring" },
  "baseItem:Plain Vest": { itemClass: "Body Armour" },
  "uniqueItem:Ember Maul, Plain Maul": { baseItemId: "Plain Maul" },
  "uniqueItem:Lost Idol, Missing Base": { baseItemId: "Missing Base" },
  "baseItem:Plain Maul": { itemClass: "Two Hand Mace" },
  "passiveNode:100": {},
  "passiveNode:200": { ascendancyId: "Other" },
  "passiveNode:300": { unlockedBy: { nodeIds: ["100"] } },
  // affix mods and the bases they roll on (by spawn weights over the base tags)
  "mod:AffixA1": {
    ...affix,
    spawnWeights: [
      { tag: "vest", weight: 0 },
      { tag: "trinket", weight: 10 },
    ],
  },
  "mod:AffixB1": { ...affix, spawnWeights: [{ tag: "trinket", weight: 10 }] },
  "mod:AffixNone": { ...affix, spawnWeights: [{ tag: "trinket", weight: 0 }] },
  "mod:AffixHigh": { ...affix, requiredLevel: 95 },
  "mod:AffixLow": { ...affix, requiredLevel: 30 },
  "mod:AffixJewel": { ...affix, domains: ["Gem"] },
  "mod:AffixInner": { ...affix, generationType: "inner" },
  "baseItem:Low Band": {
    id: "Low Band",
    itemClass: "Ring",
    tags: ["trinket"],
    requirements: { level: 1 },
  },
  "baseItem:High Band": {
    id: "High Band",
    itemClass: "Ring",
    tags: ["trinket"],
    requirements: { level: 40 },
  },
  "baseItem:Cloth Vest": {
    id: "Cloth Vest",
    itemClass: "Body Armour",
    tags: ["vest", "trinket"],
    requirements: { level: 1 },
  },
};
const rarities = {
  rarities: [
    { id: "normal" },
    { id: "magic", maxAffixes: { outer: 1 } },
    { id: "rare", maxAffixes: { outer: 3 } },
  ],
};
const catalog = {
  dataReleaseId: "poe2-0.1+r1",
  release: { rarities } as { rarities?: typeof rarities },
  list: (kind: string): CatalogEntry[] =>
    Object.entries(entities)
      .filter(([key]) => key.startsWith(`${kind}:`))
      .map(([key, entity]) => ({
        kind: kind as CatalogEntry["kind"],
        id: key.slice(kind.length + 1),
        entity,
      })),
  get: (ref: { kind: string; id: string }): CatalogEntry | undefined => {
    const entity = entities[`${ref.kind}:${ref.id}`];
    return entity === undefined
      ? undefined
      : { kind: ref.kind as CatalogEntry["kind"], id: ref.id, entity };
  },
} as unknown as CatalogPort;
const slots = [
  { id: "Weapon 1", classes: ["Two Hand Mace"] },
  { id: "Weapon 2", classes: ["Shield"], dependsOnSlot: "Weapon 1" },
  { id: "Weapon 1 Swap", classes: ["Two Hand Mace"], weaponSet: 2 as const },
  { id: "Ring 1", classes: ["Ring"] },
  { id: "Ring 2", classes: ["Ring"] },
  { id: "Body Armour", classes: ["Body Armour"] },
];

const base = BuildState.parse({
  classId: "Wanderer",
  level: 90,
  tree: { allocated: [] },
  skills: [],
  items: [],
});

/** Power: 100, ring alone -20 (a drawback), coat alone +5, both +60. Node 100 adds 10. */
function fakeCalc(fail?: (state: BuildState) => boolean): CalcPort & { calls: number } {
  const results = new Map<string, number>();
  const calc = {
    engine: "fake" as const,
    calls: 0,
    calculate: ({ state, profiles }: { state: BuildState; profiles: readonly string[] }) => {
      calc.calls++;
      if (fail?.(state)) {
        return Promise.resolve(
          Object.fromEntries(
            profiles.map((p) => [p, { status: "failed", error: { code: "pob", message: "boom" } }]),
          ),
        );
      }
      const has = (id: string) =>
        state.items.some((i) => i.item.kind === "unique" && i.item.uniqueId === id);
      const ring = has("Glass Idol, Plain Ring");
      const coat = has("Mirror Coat, Plain Vest");
      const value =
        100 +
        (ring && coat ? 60 : ring ? -20 : coat ? 5 : 0) +
        (state.tree.allocated.some((n) => n.nodeId === "100") ? 10 : 0);
      return Promise.resolve(
        Object.fromEntries(
          profiles.map((p) => {
            const calcId = `calc-${String(calc.calls)}-${p}`;
            results.set(calcId, value);
            return [p, { status: "ok", calcId }];
          }),
        ),
      );
    },
    getResult: (calcId: string) => {
      const value = results.get(calcId);
      return Promise.resolve(value === undefined ? undefined : { calcId, stats: { Power: value } });
    },
  };
  return calc as unknown as CalcPort & { calls: number };
}

const candidate = (over: Record<string, unknown> = {}) =>
  SynergyCandidate.parse({
    id: "syn_0123456789abcdef",
    relation: "exploitsDrawback",
    keys: ["mod:GlowResist"],
    members: [
      { ref: { kind: "uniqueItem", id: "Glass Idol, Plain Ring" }, role: "provider", lines: [0] },
      { ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" }, role: "consumer", lines: [0] },
    ],
    pobSupport: "full",
    confidence: "high",
    origin: "mechanics",
    ...over,
  });

const run = (candidates: SynergyCandidate[], calc = fakeCalc(), cfg = oneProfile) =>
  discoverSynergies({
    base,
    candidates,
    calc,
    placer: createMemberPlacer(catalog, slots, cfg.craftedMods),
    config: cfg,
    configPath: CONFIG_PATH,
    dataReleaseId: "poe2-0.1+r1",
    pobVersion: "0.1.0",
  });

describe("verdict", () => {
  it("needs the pair to beat the best member and the sum of single gains", () => {
    expect(verdictOf(100, [80, 105], 160, 0.02)).toBe("synergy");
    expect(verdictOf(100, [110, 120], 130, 0.02)).toBe("additive");
    expect(verdictOf(100, [110, 120], 121, 0.02)).toBe("noGain");
    expect(verdictOf(100, [90, 95], 99, 0.02)).toBe("noGain");
    // exactly at the margin is not enough
    expect(verdictOf(100, [100, 100], 102, 0.02)).toBe("noGain");
    // a drawback pair below the best single member is no synergy, however much it beats the sum
    expect(verdictOf(100, [50, 130], 125, 0.02)).toBe("noGain");
  });
});

describe("discovery", () => {
  it("measures baseline, each member and both, with calc references only", async () => {
    const { measurements, notMeasured } = await run([candidate()]);
    expect(notMeasured).toEqual([]);
    const [m] = measurements;
    expect(m).toMatchObject({
      verdict: "synergy",
      calcProfile: "mapping",
      objective: "Power",
      placements: [
        { ref: { kind: "uniqueItem", id: "Glass Idol, Plain Ring" }, slot: "Ring 1" },
        { ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" }, slot: "Body Armour" },
      ],
      decidedBy: { config: CONFIG_PATH, revision: config.revision },
    });
    expect(m?.verdict === "synergy" ? m.variants : []).toHaveLength(3);
    for (const ref of m?.verdict === "synergy"
      ? [m.baseline, ...m.variants.map((v) => v.calc)]
      : []) {
      expect(Object.keys(ref).sort()).toEqual(["calcId", "stat"]);
    }
  });

  it("calculates the baseline once per profile and measures every configured profile", async () => {
    const calc = fakeCalc();
    const second = candidate({
      id: "syn_fedcba9876543210",
      relation: "scales",
      members: [
        { ref: { kind: "passiveNode", id: "100" }, role: "provider", lines: [0] },
        {
          ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
          role: "consumer",
          lines: [0],
        },
      ],
    });
    const twoProfiles = {
      ...config,
      objectives: [
        { profile: "mapping", stat: "Power" },
        { profile: "pinnacle", stat: "Power" },
      ],
    };
    const { measurements } = await run([candidate(), second], calc, twoProfiles);
    expect(measurements.map((m) => `${m.candidateId}/${m.calcProfile}/${m.verdict}`)).toEqual([
      "syn_0123456789abcdef/mapping/synergy",
      "syn_0123456789abcdef/pinnacle/synergy",
      "syn_fedcba9876543210/mapping/additive",
      "syn_fedcba9876543210/pinnacle/additive",
    ]);
    // one shared baseline + 2 candidates x 3 variants, each state once for both profiles
    expect(calc.calls).toBe(1 + 6);
  });

  it("keeps lines PoB does not calculate and unplaceable members as uncalibrated hints", async () => {
    const calc = fakeCalc();
    const noCrafted = DiscoveryConfig.parse({
      revision: oneProfile.revision,
      objectives: oneProfile.objectives,
      minShare: oneProfile.minShare,
      maxCandidates: oneProfile.maxCandidates,
      concurrency: oneProfile.concurrency,
    });
    const { measurements } = await run(
      [
        candidate({ pobSupport: "none" }),
        candidate({
          id: "syn_1111111111111111",
          members: [
            { ref: { kind: "mod", id: "AffixA1" }, role: "provider", lines: [0] },
            {
              ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
              role: "consumer",
              lines: [0],
            },
          ],
        }),
        candidate({
          id: "syn_4444444444444444",
          relation: "itemCondition",
          keys: ["itemCondition:Ring/normal"],
          members: [
            {
              ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
              role: "consumer",
              lines: [0],
            },
          ],
          requirement: { slot: "Ring 1", rarity: "normal" },
        }),
      ],
      calc,
      noCrafted,
    );
    expect(measurements.map((m) => (m.verdict === "uncalibrated" ? m.reason : m.verdict))).toEqual([
      "PoB does not calculate a member's line",
      "affix mods are measured only with craftedMods in the discovery config",
      "single-member candidates (item conditions) are not measured by this version",
    ]);
    expect(calc.calls).toBe(0);
  });

  it("reports a failed calculation instead of a verdict", async () => {
    const calc = fakeCalc((s) => s.items.length === 2);
    const { measurements } = await run([candidate()], calc);
    expect(measurements[0]).toMatchObject({
      verdict: "failed",
      error: { code: "pob", message: "with all members: boom" },
    });
  });

  it("returns candidates beyond the budget as not measured", async () => {
    const many = [candidate(), candidate({ id: "syn_3333333333333333" })];
    const { measurements, notMeasured } = await run(many, fakeCalc(), {
      ...oneProfile,
      maxCandidates: 1,
    });
    expect(measurements).toHaveLength(1);
    expect(notMeasured).toEqual(["syn_3333333333333333"]);
  });

  it("puts two members of one item class into two free slots", async () => {
    const { measurements } = await run([
      candidate({
        members: [
          {
            ref: { kind: "uniqueItem", id: "Glass Idol, Plain Ring" },
            role: "provider",
            lines: [0],
          },
          {
            ref: { kind: "uniqueItem", id: "Twin Idol, Plain Ring" },
            role: "consumer",
            lines: [0],
          },
        ],
      }),
    ]);
    const m = measurements[0];
    expect(
      m?.verdict === "uncalibrated" || m?.verdict === "failed"
        ? []
        : m?.placements.map((p) => p.slot),
    ).toEqual(["Ring 1", "Ring 2"]);
  });

  it("measures a member that is already in the build against the build without it", async () => {
    const calc = fakeCalc();
    const withRing = {
      ...base,
      items: [
        {
          slot: "Ring 1",
          item: { kind: "unique" as const, uniqueId: UniqueItemId.parse("Glass Idol, Plain Ring") },
        },
      ],
    };
    const before = structuredClone(withRing);
    const { measurements } = await discoverSynergies({
      base: withRing,
      candidates: [candidate()],
      calc,
      placer: createMemberPlacer(catalog, slots),
      config: oneProfile,
      configPath: CONFIG_PATH,
      dataReleaseId: "poe2-0.1+r1",
      pobVersion: "0.1.0",
    });
    expect(measurements[0]?.verdict).toBe("synergy");
    expect(withRing).toEqual(before);
  });

  it("does not change the input build", async () => {
    const before = structuredClone(base);
    await run([candidate()]);
    expect(base).toEqual(before);
  });

  it("reports catalog gaps as failed, and rule conflicts of slots and nodes as hints", async () => {
    const with2h = (member: Record<string, unknown>, id: string) =>
      candidate({
        id,
        members: [
          member,
          {
            ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
            role: "consumer",
            lines: [0],
          },
        ],
      });
    const shielded = {
      ...base,
      items: [
        {
          slot: "Weapon 1",
          item: { kind: "unique" as const, uniqueId: UniqueItemId.parse("Ember Maul, Plain Maul") },
        },
        {
          slot: "Weapon 2",
          item: { kind: "unique" as const, uniqueId: UniqueItemId.parse("Ember Maul, Plain Maul") },
        },
      ],
    };
    const placer = createMemberPlacer(catalog, slots);
    expect(
      placer.place(shielded, { kind: "uniqueItem", id: "Glass Idol, Plain Ring" }),
    ).toMatchObject({ ok: true, placement: { slot: "Ring 1" } });
    const results = await run([
      with2h(
        {
          ref: { kind: "uniqueItem", id: "Lost Idol, Missing Base" },
          role: "provider",
          lines: [0],
        },
        "syn_5555555555555555",
      ),
      with2h(
        { ref: { kind: "passiveNode", id: "200" }, role: "provider", lines: [0] },
        "syn_6666666666666666",
      ),
      with2h(
        { ref: { kind: "passiveNode", id: "300" }, role: "provider", lines: [0] },
        "syn_7777777777777777",
      ),
    ]);
    expect(
      results.measurements.map((m) =>
        m.verdict === "failed"
          ? `failed ${m.error.code}`
          : m.verdict === "uncalibrated"
            ? m.reason
            : m.verdict,
      ),
    ).toEqual([
      "failed catalog_gap",
      "passive 200 belongs to another ascendancy",
      "passive 300 is locked until 100 are allocated",
    ]);
    // a two-hand weapon would replace Weapon 1 while Weapon 2 depends on it: not measured
    const maul = placer.place(
      { ...shielded, items: shielded.items.slice(0, 2) },
      { kind: "uniqueItem", id: "Ember Maul, Plain Maul" },
    );
    expect(maul).toMatchObject({ ok: false });
    // the swap set is never a target
    expect(placer.place(base, { kind: "uniqueItem", id: "Ember Maul, Plain Maul" })).toMatchObject({
      ok: true,
      placement: { slot: "Weapon 1" },
    });
  });

  it("keeps unknown support, a non-positive baseline and a partial no-gain as hints", async () => {
    const research = { ...candidate(), pobSupport: undefined } as SynergyCandidate;
    const zero = fakeCalc();
    const zeroCalc = {
      ...zero,
      getResult: async (id: Parameters<CalcPort["getResult"]>[0]) => {
        const r = await zero.getResult(id);
        return r === undefined ? undefined : { ...r, stats: { Power: 0 } };
      },
    } as CalcPort;
    expect((await run([research])).measurements[0]).toMatchObject({
      verdict: "uncalibrated",
      reason: "PoB support of the members is not known yet",
    });
    expect(
      (await run([candidate()], zeroCalc as CalcPort & { calls: number })).measurements[0],
    ).toMatchObject({
      verdict: "uncalibrated",
      reason: "the baseline has no positive Power; gains cannot be compared",
    });
    // the twin ring adds nothing, the coat its own gain: no gain together
    const flat = (pobSupport: string) =>
      candidate({
        pobSupport,
        members: [
          {
            ref: { kind: "uniqueItem", id: "Twin Idol, Plain Ring" },
            role: "provider",
            lines: [0],
          },
          {
            ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
            role: "consumer",
            lines: [0],
          },
        ],
      });
    expect((await run([flat("full")])).measurements[0]?.verdict).toBe("noGain");
    expect((await run([flat("partial")])).measurements[0]).toMatchObject({
      verdict: "uncalibrated",
      reason: "PoB calculates only part of a member's line and measured no gain",
    });
  });

  it("reports a failed baseline, a missing result and a missing stat by code, and maps the stat", async () => {
    const failing = fakeCalc((s) => s.items.length === 0);
    expect((await run([candidate()], failing)).measurements[0]).toMatchObject({
      verdict: "failed",
      error: { code: "pob", message: "baseline: boom" },
    });
    const forgetful = {
      ...fakeCalc(),
      getResult: () => Promise.resolve(undefined),
    } as unknown as CalcPort & { calls: number };
    expect((await run([candidate()], forgetful)).measurements[0]).toMatchObject({
      verdict: "failed",
      error: { code: "result_missing" },
    });
    const mapped = await discoverSynergies({
      base,
      candidates: [candidate()],
      calc: fakeCalc(),
      placer: createMemberPlacer(catalog, slots),
      config: { ...oneProfile, objectives: [{ profile: "mapping", stat: "Other" }] },
      configPath: CONFIG_PATH,
      dataReleaseId: "poe2-0.1+r1",
      pobVersion: "0.1.0",
      statOf: (s) => (s === "Other" ? "Power" : s),
    });
    expect(mapped.measurements[0]).toMatchObject({ verdict: "synergy", objective: "Power" });
    const unmapped = await run([candidate()], fakeCalc(), {
      ...oneProfile,
      objectives: [{ profile: "mapping", stat: "Other" }],
    });
    expect(unmapped.measurements[0]).toMatchObject({
      verdict: "failed",
      error: { code: "stat_missing" },
    });
  });
});

describe("batching", () => {
  it("calculates up to `concurrency` candidates at a time and keeps their order", async () => {
    const inner = fakeCalc();
    let inFlight = 0;
    let most = 0;
    const slow = {
      ...inner,
      engine: inner.engine,
      getResult: inner.getResult.bind(inner),
      calculate: async (req: Parameters<CalcPort["calculate"]>[0]) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return inner.calculate(req);
      },
    } as unknown as CalcPort & { calls: number };
    const ids = ["1", "2", "3", "4", "5"].map((n) => `syn_000000000000000${n}`);
    const { measurements } = await run(
      ids.map((id) => candidate({ id })),
      slow,
      { ...oneProfile, concurrency: 2 },
    );
    expect(measurements.map((m) => m.candidateId)).toEqual(ids);
    expect(most).toBe(2);
  });

  it("calculates a shared state once, also when candidates run at the same time", async () => {
    const calc = fakeCalc();
    const ids = ["1", "2", "3"].map((n) => `syn_000000000000000${n}`);
    await run(
      ids.map((id) => candidate({ id })),
      calc,
      { ...oneProfile, concurrency: 3 },
    );
    // one baseline; each candidate's three variants are new states
    expect(calc.calls).toBe(1 + 3 * 3);
  });
});

describe("a calc that throws", () => {
  it("rejects the discovery and starts no further candidate", async () => {
    const inner = fakeCalc();
    let calls = 0;
    const throwing = {
      ...inner,
      engine: inner.engine,
      getResult: inner.getResult.bind(inner),
      calculate: async (req: Parameters<CalcPort["calculate"]>[0]) => {
        const n = ++calls;
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (n === 2) throw new Error("calc pool is closed");
        return inner.calculate(req);
      },
    } as unknown as CalcPort & { calls: number };
    const ids = ["1", "2", "3", "4", "5", "6"].map((n) => `syn_000000000000000${n}`);
    await expect(
      run(
        ids.map((id) => candidate({ id })),
        throwing,
        { ...oneProfile, concurrency: 2 },
      ),
    ).rejects.toThrow(/calc pool is closed/);
    const atRejection = calls;
    await new Promise((resolve) => setTimeout(resolve, 50));
    // the other lane may finish the candidate it is on, but takes no new one
    expect(calls - atRejection).toBeLessThanOrEqual(3);
    expect(calls).toBeLessThan(1 + ids.length * 3);
  });
});

describe("affix mods on crafted items", () => {
  const crafted = { rarity: "rare", domain: "Item", rollFraction: 0.5 };
  const placer = createMemberPlacer(catalog, slots, crafted);
  const mod = { kind: "mod" as const, id: "AffixA1" };
  const wearing = (slot: string, baseItemId: string) =>
    BuildState.parse({
      ...base,
      items: [{ slot, item: { kind: "crafted", baseItemId, rarity: "normal", mods: [] } }],
    });

  it("puts the mod on a worn crafted item whose base rolls it, raised to the host rarity", () => {
    const state = wearing("Ring 2", "High Band");
    const placed = placer.place(state, mod);
    expect(placed).toMatchObject({ ok: true, placement: { ref: mod, slot: "Ring 2" } });
    if (!placed.ok) throw new Error("expected a placement");
    expect(placed.state.items).toEqual([
      {
        slot: "Ring 2",
        item: {
          kind: "crafted",
          baseItemId: "High Band",
          rarity: "rare",
          mods: [{ modId: "AffixA1", rollFraction: 0.5, required: true }],
          socketables: [],
        },
      },
    ]);
    // the input state is untouched
    expect(state.items[0]?.item).toMatchObject({ rarity: "normal", mods: [] });
    expect(placer.contains(placed.state, mod)).toBe(true);
    expect(placer.contains(placer.remove(placed.state, mod), mod)).toBe(false);
  });

  it("skips a worn base the mod does not roll on (first matching tag weighs zero)", () => {
    const placed = placer.place(wearing("Body Armour", "Cloth Vest"), mod);
    // a new ring on the lowest-requirement base instead
    expect(placed).toMatchObject({ ok: true, placement: { slot: "Ring 1" } });
    if (!placed.ok) throw new Error("expected a placement");
    expect(placed.state.items.find((i) => i.slot === "Ring 1")?.item).toMatchObject({
      kind: "crafted",
      baseItemId: "Low Band",
      rarity: "rare",
      mods: [{ modId: "AffixA1" }],
    });
  });

  it("says why a mod cannot be placed, and keeps catalog gaps apart", () => {
    expect(placer.place(base, { kind: "mod", id: "AffixNone" })).toMatchObject({
      ok: false,
      problem: "unplaceable",
      reason: expect.stringMatching(/can roll mod AffixNone/),
    });
    expect(placer.place(base, { kind: "mod", id: "Missing" })).toMatchObject({
      ok: false,
      problem: "catalog",
    });
    expect(
      createMemberPlacer(catalog, slots, { ...crafted, rarity: "mythic" }).place(base, mod),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/not a rarity of the release/) });
    const placed = placer.place(base, mod);
    if (!placed.ok) throw new Error("expected a placement");
    expect(placer.place(placed.state, mod)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/already on an item/),
    });
    const worn = BuildState.parse({
      ...base,
      items: [
        {
          slot: "Ring 1",
          item: { kind: "crafted", baseItemId: "Gone Band", rarity: "rare", mods: [] },
        },
      ],
    });
    expect(placer.place(worn, mod)).toMatchObject({
      ok: false,
      problem: "catalog",
      reason: expect.stringMatching(/Gone Band/),
    });
  });

  it("builds no crafted item without the release's rarities instead of assuming one", () => {
    const { release: _release, ...bare } = catalog;
    void _release;
    expect(createMemberPlacer(bare, slots, crafted).place(base, mod)).toMatchObject({
      ok: false,
      problem: "unplaceable",
      reason: expect.stringMatching(/names no item rarities/),
    });
  });

  it("places only mods an item of the rarity and level can carry", () => {
    const reasonOf = (id: string) => placer.place(base, { kind: "mod", id });
    expect(reasonOf("AffixJewel")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Item domain/),
    });
    expect(reasonOf("AffixInner")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/carries no inner mods/),
    });
    // an item class with limits of its own: rings carry no outer mods, a vest does
    const byClass = {
      ...catalog,
      release: {
        rarities: {
          rarities: [
            { id: "normal" },
            { id: "rare", maxAffixes: { outer: 3 }, maxAffixesByItemClass: { Ring: { outer: 0 } } },
          ],
        },
      },
    };
    const vestOnly = createMemberPlacer(byClass as unknown as CatalogPort, slots, crafted);
    expect(vestOnly.place(base, { kind: "mod", id: "AffixB1" })).toMatchObject({
      ok: true,
      placement: { slot: "Body Armour" },
    });
    expect(vestOnly.place(base, mod)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/carries no outer mods/),
    });
    // the build is level 90
    expect(reasonOf("AffixHigh")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/higher item level/),
    });
    // a worn item below the mod's level is skipped for a new one
    const low = BuildState.parse({
      ...base,
      items: [
        {
          slot: "Ring 1",
          item: {
            kind: "crafted",
            baseItemId: "Low Band",
            rarity: "rare",
            itemLevel: 20,
            mods: [],
          },
        },
      ],
    });
    expect(placer.place(low, { kind: "mod", id: "AffixLow" })).toMatchObject({
      ok: true,
      placement: { slot: "Ring 2" },
    });
  });

  it("raises a worn item's rarity but never lowers it", () => {
    const magic = createMemberPlacer(catalog, slots, { ...crafted, rarity: "magic" });
    const placed = magic.place(
      BuildState.parse({
        ...base,
        items: [
          {
            slot: "Ring 1",
            item: { kind: "crafted", baseItemId: "Low Band", rarity: "rare", mods: [] },
          },
        ],
      }),
      mod,
    );
    if (!placed.ok) throw new Error("expected a placement");
    expect(placed.state.items[0]?.item).toMatchObject({ rarity: "rare" });
  });

  it("measures each mod alone on the item it gets in the joint measurement", async () => {
    const calc = fakeCalc();
    const states: BuildState[] = [];
    const spy = {
      ...calc,
      engine: calc.engine,
      getResult: calc.getResult.bind(calc),
      calculate: (req: Parameters<CalcPort["calculate"]>[0]) => {
        states.push(req.state);
        return calc.calculate(req);
      },
    } as unknown as CalcPort & { calls: number };
    // both mods fit the worn ring; together the second needs a new one
    const worn = BuildState.parse({
      ...base,
      items: [
        {
          slot: "Ring 1",
          item: { kind: "crafted", baseItemId: "High Band", rarity: "rare", mods: [] },
        },
      ],
    });
    const { measurements } = await discoverSynergies({
      base: worn,
      candidates: [
        candidate({
          id: "syn_00000000000000a2",
          members: [
            { ref: mod, role: "provider", lines: [0] },
            { ref: { kind: "mod", id: "AffixB1" }, role: "consumer", lines: [0] },
          ],
        }),
      ],
      calc: spy,
      placer: createMemberPlacer(catalog, slots, crafted),
      config: oneProfile,
      configPath: CONFIG_PATH,
      dataReleaseId: "poe2-0.1+r1",
      pobVersion: "0.1.0",
    });
    expect(measurements[0]).toMatchObject({
      placements: [
        { ref: mod, slot: "Ring 1" },
        { ref: { kind: "mod", id: "AffixB1" }, slot: "Ring 2" },
      ],
    });
    const where = (s: BuildState, id: string) =>
      s.items.find((i) => i.item.kind === "crafted" && i.item.mods.some((m) => m.modId === id));
    // baseline, the two singles, together
    const single = states.find(
      (s) => where(s, "AffixB1") !== undefined && where(s, "AffixA1") === undefined,
    );
    expect(where(single as BuildState, "AffixB1")).toMatchObject({
      slot: "Ring 2",
      item: { baseItemId: "Low Band" },
    });
  });

  it("measures a mod together with a unique on separate slots", async () => {
    const calc = fakeCalc();
    const withMod = {
      ...calc,
      engine: calc.engine,
      getResult: calc.getResult.bind(calc),
      calculate: (req: Parameters<CalcPort["calculate"]>[0]) => {
        // fantasy rule: the mod makes the ring of the pair count, as if the ring were worn
        const modded = req.state.items.some(
          (i) => i.item.kind === "crafted" && i.item.mods.some((m) => m.modId === "AffixA1"),
        );
        const state = modded
          ? {
              ...req.state,
              items: [
                ...req.state.items,
                {
                  slot: "Ring 9",
                  item: {
                    kind: "unique" as const,
                    uniqueId: UniqueItemId.parse("Glass Idol, Plain Ring"),
                  },
                },
              ],
            }
          : req.state;
        return calc.calculate({ ...req, state });
      },
    } as unknown as CalcPort & { calls: number };
    const { measurements } = await run(
      [
        candidate({
          id: "syn_00000000000000a1",
          members: [
            { ref: mod, role: "provider", lines: [0] },
            {
              ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
              role: "consumer",
              lines: [0],
            },
          ],
        }),
      ],
      withMod,
    );
    expect(measurements[0]).toMatchObject({
      verdict: "synergy",
      placements: [
        { ref: mod, slot: "Ring 1" },
        { ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" }, slot: "Body Armour" },
      ],
    });
  });
});
