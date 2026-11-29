import { describe, expect, it, vi } from "vitest";
import {
  BuildState,
  GearPlan,
  type ItemSpec,
  NextUpgrades,
  type TargetBuild,
} from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { ItemPowerPort, ItemPowerRequest } from "../src/ports.js";
import type { GearChoice, S7Config } from "../src/stages/s7-gear.js";
import {
  type Measurement,
  type MeasuredTier,
  type NextUpgradesInput,
  combinedPrice,
  nextUpgradesOf,
} from "../src/stages/s7-next-upgrades.js";
import { planJob } from "../src/stages/s7-plan.js";

/*
 * calc-fake style fantasy values: every item adds a fixed bonus to M (half of it to N) on top of
 * a base. No game facts; ids are fixtures.
 */
const BONUS: Record<string, number> = { FixU1: 10, FixU2: 40, FixU3: 20, FixBase: 10 };
const bonusOf = (item: ItemSpec): number =>
  BONUS[item.kind === "unique" ? item.uniqueId : item.baseItemId] ?? 0;
const statsOf = (state: BuildState): Record<string, number> => {
  const sum = state.items.reduce((acc, i) => acc + bonusOf(i.item), 0);
  return { M: 100 + sum, N: 50 + sum / 2 };
};

const unique = (id: string): ItemSpec => ({ kind: "unique", uniqueId: id as never });
const crafted: ItemSpec = {
  kind: "crafted",
  baseItemId: "FixBase" as never,
  rarity: "FixRare" as never,
  mods: [],
  socketables: [],
};
const text = [{ type: "text" as const, text: "Fits" }];
const entry = (slot: string, target: ItemSpec, acquisition: "trade" | "craft" = "trade") => ({
  slot,
  priority: "core" as const,
  target,
  acquisition,
  rationale: [{ reason: text }],
});
const lowChoice: GearChoice = {
  slots: [entry("SlotA", unique("FixU1")), entry("SlotB", crafted, "craft")],
};
const highChoice: GearChoice = {
  slots: [
    entry("SlotA", unique("FixU2")),
    entry("SlotB", crafted, "craft"),
    entry("SlotC", unique("FixU3")),
  ],
};
const baseState = BuildState.parse({
  classId: "FixClassA",
  level: 20,
  tree: { allocated: [] },
  skills: [],
  items: [],
});
const wearing = (choice: GearChoice): BuildState => ({
  ...baseState,
  items: choice.slots.map((s) => ({ slot: s.slot, item: s.target })),
});

const market = {
  kind: "market" as const,
  provider: "p",
  league: "L",
  fetchedAt: "2026-11-25T10:00:00.000Z",
  confidence: "high" as const,
};
const PRICES: Record<string, number> = { FixU1: 1, FixU2: 4 };
const priceOf: NextUpgradesInput["priceOf"] = (item) => {
  const amount = item.kind === "unique" ? PRICES[item.uniqueId] : undefined;
  return amount === undefined
    ? { status: "uncalibrated", reason: "no market price" }
    : { status: "ok", value: { amount, currencyItemId: "FixCurrency" as never }, source: market };
};

function fakeMeasure() {
  let n = 0;
  return vi.fn((state: BuildState): Promise<Measurement> => {
    n += 1;
    return Promise.resolve({
      stats: statsOf(state),
      source: {
        kind: "pob",
        pobVersion: "v0.0.0-calc-fake" as never,
        dataReleaseId: "poe2-1.0.0+r1" as never,
        calcProfile: "default" as never,
        calcId: `calc-${String(n)}` as never,
      },
    });
  });
}

/** Item-power fake: the slot's bonus difference, like a cheap batch would report it. */
function fakeItemPower(fail?: (req: ItemPowerRequest) => string | undefined): ItemPowerPort & {
  screen: ReturnType<typeof vi.fn>;
} {
  return {
    screen: vi.fn((req: ItemPowerRequest) => {
      const thrown = fail?.(req);
      if (thrown === "throw") return Promise.reject(new Error("worker crashed"));
      const base = statsOf(req.state);
      const current = req.state.items.find((i) => i.slot === req.slot);
      return Promise.resolve({
        baseStats: base,
        entries: req.candidates.map((c) => {
          if (thrown !== undefined) {
            return {
              key: c.key,
              ok: false as const,
              error: { kind: "calc_failed", detail: thrown },
            };
          }
          const d = bonusOf(c.item) - (current === undefined ? 0 : bonusOf(current.item));
          return {
            key: c.key,
            ok: true as const,
            deltas: Object.fromEntries(req.metrics.map((m) => [m, m === "N" ? d / 2 : d])),
            unsupportedLines: [],
          };
        }),
      });
    }),
  };
}

async function tiers(
  measure: NextUpgradesInput["measure"],
  low: GearChoice = lowChoice,
  high: GearChoice = highChoice,
): Promise<MeasuredTier[]> {
  return [
    { id: "low", choice: low, state: wearing(low), measured: await measure(wearing(low)) },
    { id: "high", choice: high, state: wearing(high), measured: await measure(wearing(high)) },
  ];
}

const config = {
  maxEntries: 5,
  tiers: { low: { weights: { M: 1 } }, high: { weights: { M: 1 } } },
};

async function listFor(
  opts: {
    index?: number;
    config?: NextUpgradesInput["config"];
    itemPower?: ItemPowerPort | null;
    measure?: NextUpgradesInput["measure"];
    low?: GearChoice;
    high?: GearChoice;
    slots?: NextUpgradesInput["slots"];
    priceOf?: NextUpgradesInput["priceOf"];
  } = {},
) {
  // One engine for the tiers and the candidates, unless a test watches the candidates' calls.
  const shared = fakeMeasure();
  const measure = opts.measure ?? shared;
  const list = await nextUpgradesOf({
    tiers: await tiers(shared, opts.low, opts.high),
    index: opts.index ?? 0,
    config: "config" in opts ? opts.config : config,
    slots: opts.slots ?? [],
    profile: "default" as never,
    itemPower: opts.itemPower === null ? undefined : (opts.itemPower ?? fakeItemPower()),
    measure,
    priceOf: opts.priceOf ?? priceOf,
  });
  // every list is a valid contract value
  expect(NextUpgrades.safeParse(list).error).toBeUndefined();
  return list;
}

describe("S7 next upgrades", () => {
  it("lists the next tier's changed items, gain per cost first, measured by full calculations", async () => {
    const list = await listFor();
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.metrics).toEqual(["M"]);
    // SlotB wears the same item in both tiers and is not a candidate.
    expect(list.entries.map((e) => e.slot)).toEqual(["SlotA", "SlotC"]);
    const [a, c] = list.entries;
    // low tier: M = 100 + 10 + 10 = 120; FixU2 adds 30 over FixU1, priced 4
    expect(a?.deltas).toMatchObject({ status: "ok", value: { M: 30 } });
    expect(a?.gain.status === "ok" ? a.gain.value : NaN).toBeCloseTo(30 / 120, 9);
    expect(a?.gainPerCost.status === "ok" ? a.gainPerCost.value : NaN).toBeCloseTo(30 / 120 / 4, 9);
    expect(a?.candidate).toEqual({
      kind: "item",
      item: unique("FixU2"),
      fromTier: "high",
      with: [],
    });
    // the deltas cite both full calculations by calcId, never an itemPower candidate id
    const source = a?.deltas.status === "ok" ? a.deltas.source : undefined;
    expect(source?.kind).toBe("derived");
    expect(source?.inputs.map((i) => (i.kind === "pob" ? i.calcId : i.kind))).toEqual([
      "calc-1",
      "calc-3",
    ]);
    // FixU3 has no price: a gain, but no gain per cost and never an estimate
    expect(c?.price.status).toBe("uncalibrated");
    expect(c?.gain.status).toBe("ok");
    expect(c?.gainPerCost.status).toBe("uncalibrated");
  });

  it("says why a tier has no list instead of returning an empty one", async () => {
    const highest = await listFor({ index: 1 });
    expect(highest).toMatchObject({ status: "unavailable" });
    expect(highest.status === "unavailable" ? highest.reason : "").toContain("highest");
    const noEngine = await listFor({ itemPower: null });
    expect(noEngine.status === "unavailable" ? noEngine.reason : "").toContain("calc.itemPower");
    const noConfig = await listFor({ config: undefined });
    expect(noConfig.status === "unavailable" ? noConfig.reason : "").toContain("s7.nextUpgrades");
    const noWeights = await listFor({ config: { maxEntries: 5, tiers: {} } });
    expect(noWeights.status === "unavailable" ? noWeights.reason : "").toContain("tier low");
  });

  it("keeps a candidate PoB could not value at the end, as a failure", async () => {
    const itemPower = fakeItemPower((req) => (req.slot === "SlotA" ? "unknown base" : undefined));
    const list = await listFor({ itemPower });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.map((e) => [e.slot, e.deltas.status])).toEqual([
      ["SlotC", "ok"],
      ["SlotA", "failed"],
    ]);
    const failed = list.entries[1];
    expect(failed?.gainPerCost.status).toBe("failed");
    // the market price stays visible next to the failure
    expect(failed?.price.status).toBe("ok");
  });

  it("reports a screen that throws as item_power_failed, not as a zero delta", async () => {
    const list = await listFor({ itemPower: fakeItemPower(() => "throw") });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.every((e) => e.deltas.status === "failed")).toBe(true);
    expect(list.entries[0]?.deltas).toMatchObject({ error: { code: "item_power_failed" } });
  });

  it("measures only the best maxEntries candidates fully", async () => {
    const measure = fakeMeasure();
    const list = await listFor({ config: { ...config, maxEntries: 1 }, measure });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.map((e) => e.slot)).toEqual(["SlotA"]);
    expect(measure).toHaveBeenCalledOnce();
    // the screened candidate below the cut is counted, not hidden
    expect(list.notMeasured).toBe(1);
  });

  it("turns a failed full calculation into a failed entry", async () => {
    const measure = vi.fn(() => Promise.reject(new Error("PoB gave no result")));
    const list = await listFor({ measure });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries[0]?.deltas).toMatchObject({
      status: "failed",
      error: { code: "calc_failed", message: "PoB gave no result" },
    });
  });

  it("swaps a slot and the slots that depend on it as one candidate", async () => {
    const slots = [{ id: "Weapon" }, { id: "OffHand", dependsOnSlot: "Weapon" }];
    const low: GearChoice = {
      slots: [entry("Weapon", unique("FixU1")), entry("OffHand", unique("FixU3"))],
    };
    // the higher tier takes a weapon that leaves the off-hand empty
    const high: GearChoice = { slots: [entry("Weapon", unique("FixU2"))] };
    const itemPower = fakeItemPower();
    const measure = fakeMeasure();
    const list = await listFor({ low, high, slots, itemPower, measure });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries).toHaveLength(1);
    const [weapon] = list.entries;
    expect(weapon?.slot).toBe("Weapon");
    expect(weapon?.candidate.with).toEqual([{ slot: "OffHand" }]);
    // PoB measured the weapon without the off-hand, never the weapon next to the old off-hand
    const measuredState = measure.mock.calls[0]?.[0];
    expect(measuredState?.items.map((i) => i.slot)).toEqual(["Weapon"]);
    // calc.itemPower changes one slot only, so the pair skips the screen
    expect(itemPower.screen).not.toHaveBeenCalled();
    // low: 100 + 10 + 20 = 130; high weapon alone: 140
    expect(weapon?.deltas).toMatchObject({ status: "ok", value: { M: 10 } });
  });

  it("changes a dependent slot together with an unchanged main slot", async () => {
    const slots = [{ id: "Weapon" }, { id: "OffHand", dependsOnSlot: "Weapon" }];
    const low: GearChoice = {
      slots: [entry("Weapon", unique("FixU1")), entry("OffHand", unique("FixU3"))],
    };
    const high: GearChoice = {
      slots: [entry("Weapon", unique("FixU1")), entry("OffHand", unique("FixU2"))],
    };
    const list = await listFor({ low, high, slots });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.map((e) => [e.slot, e.candidate.with.map((w) => w.slot)])).toEqual([
      ["Weapon", ["OffHand"]],
    ]);
    // only the off-hand is bought: its price alone
    expect(list.entries[0]?.price).toMatchObject({ status: "ok", value: { amount: 4 } });
  });

  it("lists dependent items without their main slot as uncalibrated, all of them", async () => {
    const slots = [
      { id: "Weapon" },
      { id: "OffHand", dependsOnSlot: "Weapon" },
      { id: "Quiver", dependsOnSlot: "Weapon" },
    ];
    const low: GearChoice = {
      slots: [entry("Weapon", unique("FixU1")), entry("OffHand", unique("FixU3"))],
    };
    const high: GearChoice = {
      slots: [entry("OffHand", unique("FixU2")), entry("Quiver", unique("FixU3"))],
    };
    const measure = fakeMeasure();
    const list = await listFor({ low, high, slots, measure });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries).toHaveLength(1);
    const [e] = list.entries;
    expect(e?.slot).toBe("Weapon");
    expect(e?.candidate.item).toBeUndefined();
    expect(e?.candidate.with).toEqual([
      { slot: "OffHand", item: unique("FixU2") },
      { slot: "Quiver", item: unique("FixU3") },
    ]);
    expect(e?.deltas.status).toBe("uncalibrated");
    expect(e?.gainPerCost).toMatchObject({
      status: "uncalibrated",
      reason: expect.stringContaining(
        "leaves Weapon empty, which OffHand, Quiver depend",
      ) as unknown,
    });
    expect(measure).not.toHaveBeenCalled();
  });

  it("lists a main slot the next tier leaves empty, instead of dropping it", async () => {
    const slots = [{ id: "Weapon" }, { id: "OffHand", dependsOnSlot: "Weapon" }];
    // the only change: weapon and off-hand are gone
    const low: GearChoice = {
      slots: [
        entry("Weapon", unique("FixU1")),
        entry("OffHand", unique("FixU3")),
        entry("SlotZ", crafted, "craft"),
      ],
    };
    const high: GearChoice = { slots: [entry("SlotZ", crafted, "craft")] };
    const list = await listFor({ low, high, slots });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.map((u) => [u.slot, u.candidate.item, u.candidate.with])).toEqual([
      ["Weapon", undefined, [{ slot: "OffHand" }]],
    ]);
    const first = list.entries[0];
    const reason = first?.deltas.status === "uncalibrated" ? first.deltas.reason : "";
    expect(reason).toContain("leaves Weapon empty");
    expect(reason).not.toContain("same items");
    expect(first?.price.status).toBe("uncalibrated");
  });

  it("sums the prices of several items only when all are measured in one currency", () => {
    const ok = (amount: number, currency = "FixCurrency") =>
      ({
        status: "ok",
        value: { amount, currencyItemId: currency as never },
        source: market,
      }) as const;
    expect(combinedPrice([ok(4), ok(1.5)])).toMatchObject({
      status: "ok",
      value: { amount: 5.5, currencyItemId: "FixCurrency" },
      source: { kind: "derived", formula: "gear.upgrade-price-sum", inputs: [market, market] },
    });
    // one item keeps its own price and source
    expect(combinedPrice([ok(4)])).toEqual(ok(4));
    expect(combinedPrice([ok(4), ok(1, "FixOtherCurrency")])).toMatchObject({
      status: "uncalibrated",
      reason: expect.stringContaining("different currencies") as unknown,
    });
    const failed = {
      status: "failed",
      error: { code: "price_fetch_failed", message: "offline" },
    } as const;
    expect(combinedPrice([ok(4), failed])).toEqual(failed);
    expect(combinedPrice([ok(4), { status: "uncalibrated", reason: "no quote" }])).toMatchObject({
      status: "uncalibrated",
      reason: expect.stringContaining("no quote") as unknown,
    });
    expect(combinedPrice([]).status).toBe("uncalibrated");
  });

  it("puts a candidate that does not improve the tier after every upgrade, flagged", async () => {
    // FixU0 has no bonus: it is worse than FixU1, though it has a price
    const high: GearChoice = {
      slots: [
        entry("SlotA", unique("FixU0")),
        entry("SlotB", crafted, "craft"),
        entry("SlotC", unique("FixU3")),
      ],
    };
    const prices = (item: ItemSpec) =>
      item.kind === "unique" && item.uniqueId === "FixU0"
        ? ({
            status: "ok",
            value: { amount: 2, currencyItemId: "FixCurrency" as never },
            source: market,
          } as const)
        : priceOf(item, "trade");
    const list = await listFor({ high, priceOf: prices });
    if (list.status !== "ok") throw new Error(list.reason);
    expect(list.entries.map((e) => [e.slot, e.notAnUpgrade])).toEqual([
      ["SlotC", false],
      ["SlotA", true],
    ]);
    expect(list.entries[1]?.gainPerCost.status).toBe("uncalibrated");
  });

  it("gives no gain per cost for a price below the configured minimum or confidence", async () => {
    const tiny =
      (confidence: "high" | "low", amount: number): NextUpgradesInput["priceOf"] =>
      (item) =>
        item.kind === "unique" && item.uniqueId === "FixU2"
          ? {
              status: "ok",
              value: { amount, currencyItemId: "FixCurrency" as never },
              source: { ...market, confidence },
            }
          : priceOf(item, "trade");
    const strict = { ...config, minPriceAmount: 0.1, minConfidence: "medium" as const };
    const low = await listFor({ config: strict, priceOf: tiny("high", 0.01) });
    const slotA = low.status === "ok" ? low.entries.find((e) => e.slot === "SlotA") : undefined;
    expect(slotA?.gain.status).toBe("ok");
    expect(slotA?.gainPerCost).toMatchObject({
      status: "uncalibrated",
      reason: expect.stringContaining("minPriceAmount") as unknown,
    });
    const thin = await listFor({ config: strict, priceOf: tiny("low", 4) });
    const thinA = thin.status === "ok" ? thin.entries.find((e) => e.slot === "SlotA") : undefined;
    expect(thinA?.gainPerCost).toMatchObject({
      status: "uncalibrated",
      reason: expect.stringContaining("minConfidence") as unknown,
    });
    const fine = await listFor({ config: strict, priceOf: tiny("high", 4) });
    const fineA = fine.status === "ok" ? fine.entries.find((e) => e.slot === "SlotA") : undefined;
    expect(fineA?.gainPerCost.status).toBe("ok");
  });

  it("is part of the S7 plan: every tier gets a list or a reason", async () => {
    const stored: Record<string, GearChoice> = {
      "S7.gear-low": lowChoice,
      "S7.gear-high": highChoice,
    };
    let n = 0;
    const results = new Map<string, Record<string, number>>();
    const calc = {
      engine: "fake" as const,
      calculate: (input: { state: BuildState }) => {
        n += 1;
        results.set(`calc-${String(n)}`, statsOf(input.state));
        return Promise.resolve({ default: { status: "ok", calcId: `calc-${String(n)}` } });
      },
      getResult: (id: string) =>
        Promise.resolve({
          calcId: id,
          pobVersion: "v0.0.0-calc-fake",
          dataReleaseId: "poe2-1.0.0+r1",
          calcProfile: "default",
          stats: results.get(id),
        }),
    };
    const ctx = {
      run: { request: { dataReleaseId: "poe2-1.0.0+r1" } },
      calc,
      itemPower: fakeItemPower(),
      result: (key: string) => stored[key],
    } as never as PipelineContext;
    const s7: S7Config = {
      slots: [{ id: "SlotA" }, { id: "SlotB" }, { id: "SlotC" }],
      requiredSlots: ["SlotA", "SlotB"],
      tiers: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      calcProfiles: ["default" as never],
      objective: { weights: { M: 1 }, calcProfile: "default" as never },
      nextUpgrades: config as never,
    };
    const target = { candidateKey: "a", state: baseState, calcs: {}, rationale: [] };
    const step = planJob(ctx, s7, s7.tiers, {} as never, target as unknown as TargetBuild);
    if (step.kind !== "job") throw new Error("expected a job");
    const plan = GearPlan.parse(await step.run(ctx));
    expect(plan.tiers.map((t) => t.nextUpgrades?.status)).toEqual(["ok", "unavailable"]);
    const first = plan.tiers[0]?.nextUpgrades;
    expect(first?.status === "ok" ? first.entries.map((e) => e.slot) : []).toEqual([
      "SlotA",
      "SlotC",
    ]);
    // without an economy service every price is uncalibrated, so no entry has a gain per cost
    expect(
      first?.status === "ok" ? first.entries.every((e) => e.gainPerCost.status !== "ok") : false,
    ).toBe(true);
  });
});
