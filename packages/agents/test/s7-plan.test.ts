import { describe, expect, it, vi } from "vitest";
import { BuildState, type ItemSpec, type TargetBuild } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { S7Config } from "../src/stages/s7-gear.js";
import { planJob } from "../src/stages/s7-plan.js";

const s7: S7Config = {
  slots: [{ id: "SlotA" }, { id: "SlotB" }],
  requiredSlots: ["SlotA", "SlotB"],
  tiers: [{ id: "low", label: "Low" }],
  calcProfiles: ["default"],
  objective: { weights: { M: 1 }, calcProfile: "default" },
};
const unique: ItemSpec = { kind: "unique", uniqueId: "FixUnique" as never };
const crafted: ItemSpec = {
  kind: "crafted",
  baseItemId: "FixBase" as never,
  rarity: "FixRare" as never,
  mods: [],
  socketables: [],
};
const text = [{ type: "text" as const, text: "Fits" }];
const entry = (slot: string, target: ItemSpec, acquisition = "trade") => ({
  slot,
  priority: "core",
  target,
  acquisition,
  rationale: [{ reason: text }],
});
const target = {
  candidateKey: "a",
  state: BuildState.parse({
    classId: "FixClassA",
    level: 20,
    tree: { allocated: [] },
    skills: [],
    items: [],
  }),
  calcs: {},
  rationale: [],
} as unknown as TargetBuild;

const marketPrice = {
  status: "ok" as const,
  value: { amount: 4, currencyItemId: "FixCurrency" },
  source: {
    kind: "market" as const,
    provider: "p",
    league: "L",
    fetchedAt: "2026-11-25T10:00:00.000Z",
    confidence: "high" as const,
  },
};

/** A calc where each equipped item adds 10 to M on top of 100. */
function fakeCalc() {
  const results = new Map<string, { stats: Record<string, number> }>();
  let n = 0;
  return {
    engine: "fake" as const,
    calculate: vi.fn((input: { state: BuildState }) => {
      n += 1;
      const calcId = `calc-${n}`;
      results.set(calcId, {
        stats: {
          M: 100 + 10 * input.state.items.length,
          N: 50 + 5 * input.state.items.length,
        },
      });
      return Promise.resolve({ default: { status: "ok", calcId } });
    }),
    getResult: (id: string) => {
      const r = results.get(id);
      return Promise.resolve(
        r === undefined
          ? undefined
          : {
              calcId: id,
              pobVersion: "0.23.1",
              dataReleaseId: "poe2-1.0.0+r1",
              calcProfile: "default",
              stats: r.stats,
            },
      );
    },
  };
}

const run = async (
  opts: {
    economy?: unknown;
    choice?: unknown[];
    weights?: Record<string, number>;
    nextUpgrades?: S7Config["nextUpgrades"];
  } = {},
) => {
  const stored = { slots: opts.choice ?? [entry("SlotA", unique), entry("SlotB", crafted)] };
  const ctx = {
    run: { request: { dataReleaseId: "poe2-1.0.0+r1" } },
    calc: fakeCalc(),
    economy: opts.economy,
    result: () => stored,
  } as never as PipelineContext;
  const cfg: S7Config = {
    ...s7,
    objective: { weights: opts.weights ?? s7.objective.weights, calcProfile: "default" },
    ...(opts.nextUpgrades === undefined ? {} : { nextUpgrades: opts.nextUpgrades }),
  };
  const step = planJob(ctx, cfg, s7.tiers, {} as never, target);
  if (step.kind !== "job") throw new Error("expected a job");
  return (await step.run(ctx)) as {
    tiers: {
      slots: { slot: string; cost: { status: string; reason?: string } }[];
      upgradeOrder: {
        slot: string;
        gainPerCost: { status: string; value?: number; reason?: string };
      }[];
    }[];
  };
};

/** A calc-fake that answers every requested profile; `failing` profiles fail with a code. */
function profileCalc(failing: Record<string, "failed" | "missing" | "throw" | "throwEmpty"> = {}) {
  let n = 0;
  const calculate = vi.fn((input: { profiles: readonly string[] }) => {
    if (input.profiles.some((p) => failing[p] === "throw")) {
      return Promise.reject(new Error("Worker crashed"));
    }
    if (input.profiles.some((p) => failing[p] === "throwEmpty")) {
      return Promise.reject(new Error(""));
    }
    const out: Record<string, unknown> = {};
    for (const p of input.profiles) {
      n += 1;
      if (failing[p] === "missing") continue;
      out[p] =
        failing[p] === "failed"
          ? { status: "failed", error: { code: "pob_error", message: "Engine down" } }
          : { status: "ok", calcId: `calc-${String(n)}` };
    }
    return Promise.resolve(out);
  });
  return {
    engine: "fake" as const,
    calculate,
    getResult: (calcId: string) =>
      Promise.resolve({
        calcId,
        pobVersion: "0.0.0-calc-fake",
        dataReleaseId: "poe2-1.0.0+r1",
        calcProfile: "default",
        stats: { M: 1 },
      }),
  };
}

const twoTiers = [
  { id: "low", label: "Low" },
  { id: "high", label: "High" },
];

async function runExtra(calc: ReturnType<typeof profileCalc>, extra = ["uber", "default"]) {
  const ctx = {
    run: { request: { dataReleaseId: "poe2-1.0.0+r1" } },
    calc,
    result: () => ({ slots: [entry("SlotB", crafted, "craft")] }),
  } as never as PipelineContext;
  const cfg: S7Config = { ...s7, tiers: twoTiers, extraCalcProfiles: { endgame: extra } };
  const step = planJob(ctx, cfg, twoTiers, {} as never, target);
  if (step.kind !== "job") throw new Error("expected a job");
  return (await step.run(ctx)) as { tiers: { calcs: Record<string, unknown> }[] };
}

describe("S7 plan job: extra endgame profiles", () => {
  it("measures only the last tier (endgame gear) with them, the ranking profile once", async () => {
    const calc = profileCalc();
    const plan = await runExtra(calc);
    expect(Object.keys(plan.tiers[0]?.calcs ?? {})).toEqual(["default"]);
    expect(plan.tiers[1]?.calcs).toMatchObject({
      default: { status: "ok" },
      uber: { status: "ok" },
    });
    const withUber = calc.calculate.mock.calls.filter(([i]) => i.profiles.includes("uber"));
    expect(withUber.map(([i]) => i.profiles)).toEqual([["uber"]]);
  });

  it("stores a failed, missing or crashed uber calculation as failed and keeps the plan", async () => {
    for (const [mode, code] of [
      ["failed", "pob_error"],
      ["missing", "calc_missing"],
      ["throw", "calc_error"],
    ] as const) {
      const plan = await runExtra(profileCalc({ uber: mode }));
      expect(plan.tiers[1]?.calcs.uber).toMatchObject({ status: "failed", error: { code } });
      expect(plan.tiers[1]?.calcs.default).toMatchObject({ status: "ok" });
    }
  });

  it("still says what failed when the calculation throws without a message", async () => {
    const plan = await runExtra(profileCalc({ uber: "throwEmpty" }));
    const uber = plan.tiers[1]?.calcs.uber as {
      status: string;
      error: { code: string; message: string };
    };
    expect(uber).toMatchObject({ status: "failed", error: { code: "calc_error" } });
    expect(uber.error.message.trim()).not.toBe("");
  });

  it("measures nothing extra without the config block", async () => {
    const calc = profileCalc();
    const ctx = {
      run: { request: { dataReleaseId: "poe2-1.0.0+r1" } },
      calc,
      result: () => ({ slots: [entry("SlotB", crafted, "craft")] }),
    } as never as PipelineContext;
    const step = planJob(ctx, { ...s7, tiers: twoTiers }, twoTiers, {} as never, target);
    if (step.kind !== "job") throw new Error("expected a job");
    const plan = (await step.run(ctx)) as { tiers: { calcs: Record<string, unknown> }[] };
    expect(plan.tiers.map((t) => Object.keys(t.calcs))).toEqual([["default"], ["default"]]);
  });
});

describe("S7 plan job", () => {
  it("carries the alternatives of each slot into the plan, and none for an older answer", async () => {
    const alternative = { kind: "unique", uniqueId: "FixOther" };
    const plan = await run({
      choice: [{ ...entry("SlotA", unique), alternatives: [alternative] }, entry("SlotB", crafted)],
    });
    const slots = plan.tiers[0]?.slots as unknown as { slot: string; alternatives: unknown[] }[];
    expect(slots.map((x) => [x.slot, x.alternatives])).toEqual([
      ["SlotA", [alternative]],
      ["SlotB", []],
    ]);
  });

  it("prices unique items from the market and ranks them by measured gain per cost", async () => {
    const economy = {
      price: vi.fn(() =>
        Promise.resolve({
          league: "L",
          prices: [{ item: { kind: "uniqueItem", id: "FixUnique" }, price: marketPrice }],
        }),
      ),
    };
    const plan = await run({ economy });
    const tier = plan.tiers[0];
    expect(economy.price).toHaveBeenCalledOnce();
    expect(tier?.slots.map((s) => [s.slot, s.cost.status])).toEqual([
      ["SlotA", "ok"],
      ["SlotB", "uncalibrated"],
    ]);
    // A bought rare must not claim that a crafting plan sets its cost.
    const rareCost = tier?.slots.find((x) => x.slot === "SlotB")?.cost;
    expect(rareCost?.reason).toContain("buy or find");
    expect(rareCost?.reason).not.toContain("crafting plan");
    // Removing the unique drops M from 120 to 110: gain 10/120 per price 4.
    expect(tier?.upgradeOrder[0]).toMatchObject({ slot: "SlotA", gainPerCost: { status: "ok" } });
    expect(tier?.upgradeOrder[0]?.gainPerCost.value).toBeCloseTo(10 / 120 / 4, 6);
    expect(tier?.upgradeOrder[1]).toMatchObject({
      slot: "SlotB",
      gainPerCost: { status: "uncalibrated" },
    });
  });

  it("points a self-crafted rare to its crafting plan and never claims a price", async () => {
    const plan = await run({ choice: [entry("SlotB", crafted, "craft")] });
    const cost = plan.tiers[0]?.slots[0]?.cost;
    expect(cost?.status).toBe("uncalibrated");
    expect(cost?.reason).toContain("crafting plan");
  });

  it("marks every price uncalibrated without an economy service, never zero", async () => {
    const plan = await run({ choice: [entry("SlotA", unique), entry("SlotB", unique)] });
    const costs = plan.tiers[0]?.slots.map((s) => s.cost.status);
    expect(costs).toEqual(["uncalibrated", "uncalibrated"]);
    expect(plan.tiers[0]?.upgradeOrder.every((u) => u.gainPerCost.status === "uncalibrated")).toBe(
      true,
    );
  });

  it("reports a failed price fetch as failed, not as a price", async () => {
    const economy = { price: () => Promise.reject(new Error("offline")) };
    const plan = await run({ economy });
    expect(plan.tiers[0]?.slots[0]?.cost).toMatchObject({
      status: "failed",
      error: { code: "price_fetch_failed" },
    });
  });

  it("treats a stale price book as uncalibrated and a failed fetch as failed in the ranking", async () => {
    const stale = {
      price: () =>
        Promise.resolve({
          league: "L",
          inCurrencyItemId: "FixCurrency",
          freshness: "stale",
          prices: [{ item: { kind: "uniqueItem", id: "FixUnique" }, price: marketPrice }],
        }),
    };
    const a = await run({ economy: stale });
    expect(a.tiers[0]?.slots[0]?.cost.status).toBe("uncalibrated");
    const failing = { price: () => Promise.reject(new Error("offline")) };
    const b = await run({ economy: failing });
    expect(b.tiers[0]?.upgradeOrder.find((u) => u.slot === "SlotA")?.gainPerCost.status).toBe(
      "failed",
    );
  });

  it("reports an incomplete objective instead of ranking a partial gain", async () => {
    const economy = {
      price: () =>
        Promise.resolve({
          league: "L",
          inCurrencyItemId: "FixCurrency",
          freshness: "fresh",
          prices: [{ item: { kind: "uniqueItem", id: "FixUnique" }, price: marketPrice }],
        }),
    };
    const plan = await run({ economy, weights: { M: 1, Missing: 1 } });
    const ratio = plan.tiers[0]?.upgradeOrder.find((u) => u.slot === "SlotA")?.gainPerCost;
    expect(ratio?.status).toBe("uncalibrated");
  });

  it("adds the weights of several stats and keeps them in the formula version", async () => {
    const economy = {
      price: () =>
        Promise.resolve({
          league: "L",
          inCurrencyItemId: "FixCurrency",
          freshness: "fresh",
          prices: [{ item: { kind: "uniqueItem", id: "FixUnique" }, price: marketPrice }],
        }),
    };
    const plan = await run({ economy, weights: { M: 1, N: 2 } });
    const ratio = plan.tiers[0]?.upgradeOrder[0]?.gainPerCost as unknown as {
      value: number;
      source: { formulaVersion: string };
    };
    // M: 10/120, N: 2 * 5/60 per price 4
    expect(ratio.value).toBeCloseTo((10 / 120 + (2 * 5) / 60) / 4, 6);
    expect(ratio.source.formulaVersion).toContain("M=1,N=2");
  });

  describe("minimum price and confidence (s7.nextUpgrades)", () => {
    const cheapUnique: ItemSpec = { kind: "unique", uniqueId: "FixUniqueCheap" as never };
    const priced = (amounts: Record<string, { amount: number; confidence?: string }>) => ({
      price: () =>
        Promise.resolve({
          league: "L",
          inCurrencyItemId: "FixCurrency",
          freshness: "fresh",
          prices: Object.entries(amounts).map(([id, p]) => ({
            item: { kind: "uniqueItem", id },
            price: {
              ...marketPrice,
              value: { ...marketPrice.value, amount: p.amount },
              source: { ...marketPrice.source, confidence: p.confidence ?? "high" },
            },
          })),
        }),
    });
    const floor: S7Config["nextUpgrades"] = {
      maxEntries: 5,
      minPriceAmount: 0.1,
      minConfidence: "medium",
      tiers: {},
    };
    const choice = [entry("SlotA", cheapUnique), entry("SlotB", unique)];

    it("ranks a price below the minimum as uncalibrated after the ok entries, never as 0", async () => {
      const economy = priced({ FixUniqueCheap: { amount: 0.01 }, FixUnique: { amount: 4 } });
      const plan = await run({ economy, choice, nextUpgrades: floor });
      const order = plan.tiers[0]?.upgradeOrder ?? [];
      expect(order.map((u) => [u.slot, u.gainPerCost.status])).toEqual([
        ["SlotB", "ok"],
        ["SlotA", "uncalibrated"],
      ]);
      expect(order[1]?.gainPerCost.value).toBeUndefined();
      expect(order[1]?.gainPerCost.reason).toContain("s7.nextUpgrades.minPriceAmount");
      // the slot keeps its measured price; only the ratio is withheld
      expect(plan.tiers[0]?.slots.find((s) => s.slot === "SlotA")?.cost.status).toBe("ok");
    });

    it("ranks a price below the confidence floor as uncalibrated with the reason", async () => {
      const economy = priced({
        FixUniqueCheap: { amount: 4, confidence: "low" },
        FixUnique: { amount: 4 },
      });
      const plan = await run({ economy, choice, nextUpgrades: floor });
      const order = plan.tiers[0]?.upgradeOrder ?? [];
      expect(order.map((u) => [u.slot, u.gainPerCost.status])).toEqual([
        ["SlotB", "ok"],
        ["SlotA", "uncalibrated"],
      ]);
      expect(order[1]?.gainPerCost.reason).toContain("s7.nextUpgrades.minConfidence");
    });

    it("keeps prices at the minimum and ranks them as before without the config block", async () => {
      const economy = priced({ FixUniqueCheap: { amount: 0.01 }, FixUnique: { amount: 4 } });
      const plain = await run({ economy, choice });
      expect(plain.tiers[0]?.upgradeOrder.map((u) => [u.slot, u.gainPerCost.status])).toEqual([
        ["SlotA", "ok"],
        ["SlotB", "ok"],
      ]);
      const atFloor = priced({ FixUniqueCheap: { amount: 0.1 }, FixUnique: { amount: 4 } });
      const kept = await run({ economy: atFloor, choice, nextUpgrades: floor });
      expect(kept.tiers[0]?.upgradeOrder.map((u) => u.gainPerCost.status)).toEqual(["ok", "ok"]);
    });
  });
});
