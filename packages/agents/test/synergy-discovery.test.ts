import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BuildState } from "@astrolabe/contracts/build";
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

const entities: Record<string, unknown> = {
  "uniqueItem:Glass Idol, Plain Ring": { baseItemId: "Plain Ring" },
  "uniqueItem:Mirror Coat, Plain Vest": { baseItemId: "Plain Vest" },
  "uniqueItem:Twin Idol, Plain Ring": { baseItemId: "Plain Ring" },
  "baseItem:Plain Ring": { itemClass: "Ring" },
  "baseItem:Plain Vest": { itemClass: "Body Armour" },
  "passiveNode:100": {},
};
const catalog = {
  dataReleaseId: "poe2-0.1+r1",
  get: (ref: { kind: string; id: string }): CatalogEntry | undefined => {
    const entity = entities[`${ref.kind}:${ref.id}`];
    return entity === undefined
      ? undefined
      : { kind: ref.kind as CatalogEntry["kind"], id: ref.id, entity };
  },
} as unknown as CatalogPort;
const slots = [
  { id: "Ring 1", classes: ["Ring"] },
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
      const profile = profiles[0] ?? "";
      if (fail?.(state)) {
        return Promise.resolve({
          [profile]: { status: "failed", error: { code: "pob", message: "boom" } },
        });
      }
      const has = (id: string) =>
        state.items.some((i) => i.item.kind === "unique" && i.item.uniqueId === id);
      const ring = has("Glass Idol, Plain Ring");
      const coat = has("Mirror Coat, Plain Vest");
      const value =
        100 +
        (ring && coat ? 60 : ring ? -20 : coat ? 5 : 0) +
        (state.tree.allocated.some((n) => n.nodeId === "100") ? 10 : 0);
      const calcId = `calc-${String(calc.calls)}`;
      results.set(calcId, value);
      return Promise.resolve({ [profile]: { status: "ok", calcId } });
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
    placer: createMemberPlacer(catalog, slots),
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
    expect(JSON.stringify(m)).not.toMatch(/"value"|160|\b80\b/);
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
    // 2 baselines + 2 candidates x 2 profiles x 3 variants
    expect(calc.calls).toBe(2 + 12);
  });

  it("keeps lines PoB does not calculate and unplaceable members as uncalibrated hints", async () => {
    const calc = fakeCalc();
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
          id: "syn_2222222222222222",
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
    );
    expect(measurements.map((m) => (m.verdict === "uncalibrated" ? m.reason : m.verdict))).toEqual([
      "PoB does not calculate a member's line",
      "mod members are not placed by this version of discovery",
      "members need the same item slot",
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
});
