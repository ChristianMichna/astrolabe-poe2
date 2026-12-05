import { describe, expect, it } from "vitest";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import type { CalcId } from "@astrolabe/contracts/common";
import type { CalcResult } from "@astrolabe/contracts/calc";
import { editGuide, patchRunResult, type GuideEditDeps } from "../src/guides/guide-edit.js";
import type { CalcPort } from "../src/ports/calc.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { guide } from "./guide-fixture.js";

/* Invented gems, items and numbers: the test checks what is recalculated and what is left alone. */

const validation = { gates: [], completenessScore: 100, scoringConfigVersion: "1", passed: true };
const base = {
  ...guide,
  validation,
  gear: {
    tiers: guide.gear.tiers.map((t) => ({
      ...t,
      calcs: { "fixture-profile": { status: "ok", calcId: "calc-1" } },
      nextUpgrades: { status: "unavailable", reason: "none" },
      slots: t.slots.map((s) => ({
        ...s,
        guide: {
          why: [{ type: "text", text: "Because." }],
          whereToGet: [{ type: "text", text: "Drop." }],
        },
      })),
    })),
  },
};
const source = PublishedGuide.parse(base);

const result = (calcId: string, life: number): CalcResult =>
  ({
    calcId,
    pobVersion: "v0.0.1-test",
    dataReleaseId: source.metadata.dataReleaseId,
    calcProfile: "fixture-profile",
    inputHash: "a".repeat(64),
    computedAt: "2026-12-04T12:00:00Z",
    stats: { Life: life, Fixed: 5 },
    warnings: [],
    unsupportedMods: [],
  }) as unknown as CalcResult;

function deps(options: { failProfile?: boolean; price?: GuideEditDeps["price"] } = {}) {
  const stored = new Map<string, CalcResult>([["calc-1", result("calc-1", 100)]]);
  const asked: unknown[] = [];
  let n = 0;
  const calc: CalcPort = {
    engine: "pob",
    calculate: (input) => {
      asked.push(input);
      if (options.failProfile === true) {
        return Promise.resolve({
          "fixture-profile": { status: "failed", error: { code: "x", message: "PoB said no" } },
        } as never);
      }
      n += 1;
      const calcId = `new-${String(n)}`;
      stored.set(calcId, result(calcId, 100 + n * 10));
      return Promise.resolve({ "fixture-profile": { status: "ok", calcId } } as never);
    },
    getResult: (id: CalcId) => Promise.resolve(stored.get(id)),
  };
  const known = new Set(["Gem/New", "Gem/Support", "Fixture/Gems/Main", "Unique/New"]);
  const catalog = {
    dataReleaseId: source.metadata.dataReleaseId,
    get: (ref: { id: string }) =>
      known.has(ref.id) || ref.id === "Fixture Unique"
        ? { kind: "gem", id: ref.id, name: `name of ${ref.id}`, entity: {} }
        : undefined,
  } as unknown as CatalogPort;
  const out: GuideEditDeps = {
    calc,
    catalog,
    now: () => new Date("2026-12-05T08:00:00Z"),
    ...(options.price === undefined ? {} : { price: options.price }),
  };
  return { deps: out, asked };
}

describe("editGuide", () => {
  it("swaps a gem, lets PoB calculate the stage again and keeps the stage's other results", async () => {
    const { deps: d, asked } = deps();
    const out = await editGuide(d, source, [
      {
        kind: "gem",
        stageKey: "stage-1",
        skillKey: "main",
        supportIndex: 0,
        gemId: "Gem/Support" as never,
      },
    ]);
    const stage = out.guide.progression.stages[0];
    expect(stage?.state.skills[0]?.supports[0]?.gemId).toBe("Gem/Support");
    expect(stage?.calcs["fixture-profile"]).toMatchObject({ status: "ok", calcId: "new-1" });
    // the stage is the only one, so it is also the endgame stage: the gear tier is measured again
    expect(asked).toHaveLength(2);
    expect(out.measured[0]).toMatchObject({
      subject: "Fixture stage",
      before: { Life: 100 },
      after: { Life: 110 },
    });
    expect(out.measured[0]?.after).not.toHaveProperty("Fixed");
    expect(out.guide.metadata.handEdits).toEqual(out.applied);
    expect(out.guide.metadata.generatedAt).toBe("2026-12-05T08:00:00.000Z");
    expect(out.notes.join(" ")).toMatch(/texts of the changed stage/);
    expect(out.notes.join(" ")).toMatch(/validation protocol/);
    // the source guide is not changed
    expect(source.progression.stages[0]?.state.skills[0]?.supports[0]?.gemId).toBe(
      "Fixture/Gems/Support",
    );
  });

  it("swaps an item: price, text, upgrade ranking and the tier's measurement follow", async () => {
    const { deps: d } = deps({
      price: () =>
        Promise.resolve({
          league: "L",
          inCurrencyItemId: "Cur",
          fetchedAt: "2026-12-05T07:00:00Z",
          freshness: "fresh",
          prices: [
            {
              item: { kind: "uniqueItem", id: "Unique/New" },
              price: {
                status: "ok",
                value: { amount: 7, currencyItemId: "Cur" },
                source: {
                  kind: "market",
                  provider: "p",
                  league: "L",
                  fetchedAt: "2026-12-05T07:00:00Z",
                  confidence: "high",
                },
              },
            },
          ],
        }) as never,
    });
    const out = await editGuide(d, source, [
      { kind: "item", budgetTier: "tier-a", slot: "FixtureSlot", uniqueId: "Unique/New" as never },
    ]);
    const tier = out.guide.gear.tiers[0];
    const slot = tier?.slots[0];
    expect(slot?.target).toEqual({ kind: "unique", uniqueId: "Unique/New" });
    expect(slot?.cost).toMatchObject({ status: "ok", value: { amount: 7 } });
    expect(slot?.guide).toBeUndefined();
    expect(slot?.acquisition).toBe("trade");
    expect(tier?.upgradeOrder[0]?.gainPerCost.status).toBe("uncalibrated");
    expect(tier?.nextUpgrades?.status).toBe("unavailable");
    expect(tier?.calcs["fixture-profile"]).toMatchObject({ calcId: "new-1" });
    expect(out.measured.map((m) => m.subject)).toEqual(["Gear: tier-a"]);
    // the stage was not touched
    expect(out.guide.progression.stages[0]?.calcs["fixture-profile"]).toMatchObject({
      calcId: "calc-1",
    });
  });

  it("says why a changed slot has no cost when market prices are off", async () => {
    const { deps: d } = deps();
    const out = await editGuide(d, source, [
      { kind: "item", budgetTier: "tier-a", slot: "FixtureSlot", uniqueId: "Unique/New" as never },
    ]);
    expect(out.guide.gear.tiers[0]?.slots[0]?.cost).toMatchObject({ status: "uncalibrated" });
  });

  it("refuses unknown parts, unchanged gems and a change PoB cannot calculate", async () => {
    const { deps: d } = deps();
    const gem = (over: object) => ({
      kind: "gem" as const,
      stageKey: "stage-1",
      skillKey: "main",
      gemId: "Gem/New" as never,
      ...over,
    });
    await expect(editGuide(d, source, [gem({ stageKey: "nope" })])).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(editGuide(d, source, [gem({ skillKey: "nope" })])).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(editGuide(d, source, [gem({ supportIndex: 4 })])).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(editGuide(d, source, [gem({ gemId: "Gem/Missing" })])).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(editGuide(d, source, [gem({ gemId: "Fixture/Gems/Main" })])).rejects.toMatchObject(
      { code: "invalid_request" },
    );
    const failing = deps({ failProfile: true }).deps;
    await expect(editGuide(failing, source, [gem({})])).rejects.toMatchObject({
      code: "calc_unavailable",
      message: expect.stringContaining("PoB said no"),
    });
  });
});

describe("editGuide: what is derived from the old numbers", () => {
  const item = {
    kind: "item" as const,
    budgetTier: "tier-a",
    slot: "FixtureSlot",
    uniqueId: "Unique/New" as never,
  };

  it("marks the gain of every slot of a changed tier and the lists that depend on it", async () => {
    const { deps: d } = deps();
    const out = await editGuide(d, source, [item]);
    for (const tier of out.guide.gear.tiers) {
      expect(tier.upgradeOrder.every((u) => u.gainPerCost.status === "uncalibrated")).toBe(true);
      expect(tier.nextUpgrades?.status).toBe("unavailable");
    }
  });

  it("measures the tiers on the run's target and hands the endgame gems to it", async () => {
    const { deps: d, asked } = deps();
    const target = { ...source.progression.stages[0]?.state, skills: [], items: [] } as never;
    const out = await editGuide(
      d,
      source,
      [{ kind: "gem", stageKey: "stage-1", skillKey: "main", gemId: "Gem/New" as never }],
      target,
    );
    const tierAsk = asked[1] as { state: { skills: { gem: { gemId: string } }[] } };
    expect(tierAsk.state.skills[0]?.gem.gemId).toBe("Gem/New");
    expect(out.targetSkills?.[0]?.gem.gemId).toBe("Gem/New");
    const patched = patchRunResult(
      "S5.target",
      { state: { level: 9, skills: [] } },
      out.guide,
      out.targetSkills,
    ) as {
      state: { level: number; skills: { gem: { gemId: string } }[] };
    };
    expect(patched.state.level).toBe(9);
    expect(patched.state.skills[0]?.gem.gemId).toBe("Gem/New");
  });

  it("does not take a stale price book for a price and asks for the guide's league", async () => {
    const asks: unknown[] = [];
    const { deps: d } = deps({
      price: (input) => {
        asks.push(input);
        return Promise.resolve({ league: "L", freshness: "stale", prices: [] }) as never;
      },
    });
    const withLeague = PublishedGuide.parse({
      ...base,
      request: { ...base.request, league: "Fixture League" },
    });
    const out = await editGuide(d, withLeague, [item]);
    expect(asks[0]).toMatchObject({ league: "Fixture League" });
    expect(out.guide.gear.tiers[0]?.slots[0]?.cost.status).toBe("uncalibrated");
  });

  it("refuses a gem of another kind and a guide of another data release", async () => {
    const { deps: d } = deps();
    const kinds: Record<string, string> = { "Fixture/Gems/Support": "support", "Gem/New": "skill" };
    const catalog = {
      dataReleaseId: source.metadata.dataReleaseId,
      get: (ref: { id: string }) => ({
        kind: "gem",
        id: ref.id,
        name: ref.id,
        entity: { kind: kinds[ref.id] },
      }),
    } as unknown as CatalogPort;
    await expect(
      editGuide({ ...d, catalog }, source, [
        {
          kind: "gem",
          stageKey: "stage-1",
          skillKey: "main",
          supportIndex: 0,
          gemId: "Gem/New" as never,
        },
      ]),
    ).rejects.toMatchObject({ message: expect.stringMatching(/cannot take the place/) });
    const other = { ...d.catalog, dataReleaseId: "poe2-0.0.1+r1" } as unknown as CatalogPort;
    await expect(editGuide({ ...d, catalog: other }, source, [item])).rejects.toMatchObject({
      message: expect.stringMatching(/revalidated/),
    });
  });
});

describe("patchRunResult", () => {
  it("carries a changed gem and a changed slot into the results a run keeps", async () => {
    const { deps: d } = deps();
    const out = await editGuide(d, source, [
      { kind: "gem", stageKey: "stage-1", skillKey: "main", gemId: "Gem/New" as never },
      { kind: "item", budgetTier: "tier-a", slot: "FixtureSlot", uniqueId: "Unique/New" as never },
    ]);
    const stages = patchRunResult(
      "S6.stages",
      [{ key: "stage-1", state: { level: 3, skills: [] }, calcs: {} }],
      out.guide,
    ) as {
      state: { level: number; skills: { gem: { gemId: string } }[] };
      calcs: object;
    }[];
    expect(stages[0]?.state.level).toBe(3);
    expect(stages[0]?.state.skills[0]?.gem.gemId).toBe("Gem/New");
    expect(stages[0]?.calcs).toMatchObject({ "fixture-profile": { status: "ok" } });

    const gear = patchRunResult(
      "S7.gear-tier-a",
      {
        slots: [
          {
            slot: "FixtureSlot",
            target: source.gear.tiers[0]?.slots[0]?.target,
            acquisition: "drop",
          },
        ],
      },
      out.guide,
    ) as { slots: { target: { uniqueId: string }; acquisition: string }[] };
    expect(gear.slots[0]).toMatchObject({
      target: { uniqueId: "Unique/New" },
      acquisition: "trade",
    });

    // a result the edit does not touch, or a slot that was not changed, stays as it is
    expect(patchRunResult("S9.summary", { text: "x" }, out.guide)).toEqual({ text: "x" });
    const same = { slots: [{ slot: "Other", target: { kind: "unique", uniqueId: "z" } }] };
    expect(patchRunResult("S7.gear-tier-a", same, out.guide)).toEqual(same);
  });
});
