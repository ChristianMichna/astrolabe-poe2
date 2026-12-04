import { describe, expect, it } from "vitest";
import type { CalcRequester } from "@astrolabe/calc-client";
import {
  BuildHandle,
  PobUpgradeView,
  type CalcMethodName,
  type CalcParams,
  type CalcResult,
  type CalcResultOf,
} from "@astrolabe/contracts/calc";
import type { DataRelease } from "@astrolabe/contracts/catalog";
import { CalcId, DataReleaseId, type EntityKind } from "@astrolabe/contracts/common";
import type { CatalogEntry, CatalogPort } from "../src/ports/catalog.js";
import { UpgradeReviewConfig } from "../src/review/upgrade-config.js";
import { UpgradeReviewJobs } from "../src/review/upgrade-jobs.js";
import { reviewUpgrades, type UpgradeReviewDeps } from "../src/review/upgrades.js";
import type { EconomyPort } from "../src/tools/craft-economy.js";
import { createMemoryLogger } from "../src/logger.js";

/*
 * The upgrade review with a scripted engine and an invented catalog: candidates, order, weakness
 * guards, the path and the not-checked counts. All ids, names, stats and prices are fantasy
 * values (CLAUDE.md: no game knowledge from memory).
 */

const RELEASE = DataReleaseId.parse("poe2-9.8.7+r1");

const slots = [
  {
    id: "Fix Weapon",
    order: 1,
    label: "Weapon",
    weaponSet: 1,
    itemClasses: ["FixBow", "FixStaff"],
  },
  { id: "Fix Head", order: 2, label: "Head", itemClasses: ["FixHelm"] },
  { id: "Fix Ring 1", order: 3, label: "Ring", itemClasses: ["FixRing"] },
  { id: "Fix Ring 2", order: 4, label: "Ring", itemClasses: ["FixRing"] },
  { id: "Fix Weapon Swap", order: 5, label: "Weapon", weaponSet: 2, itemClasses: ["FixBow"] },
];
const bases = [
  { id: "fix-bow", name: "Fixture Bow", itemClass: "FixBow" },
  { id: "fix-staff", name: "Fixture Staff", itemClass: "FixStaff" },
  { id: "fix-helm", name: "Fixture Helm", itemClass: "FixHelm" },
  { id: "fix-ring", name: "Fixture Band", itemClass: "FixRing" },
  { id: "fix-jewel", name: "Fixture Jewel", itemClass: "FixJewel" },
];
const unique = (id: string, baseItemId: string, variants: string[] = []) => ({
  id,
  name: `Fixture ${id}`,
  baseItemId,
  mods: [],
  variants: variants.map((name, i) => ({ id: String(i + 1), name })),
});
const uniques = [
  unique("helm-good", "fix-helm"),
  unique("helm-opens", "fix-helm"),
  unique("helm-current", "fix-helm", ["Old", "Now"]),
  unique("helm-rolls", "fix-helm", ["Roll A", "Roll B"]),
  unique("helm-broken", "fix-helm"),
  unique("ring-fix", "fix-ring"),
  unique("ring-unpriced", "fix-ring"),
  unique("bow-good", "fix-bow"),
  unique("staff-other", "fix-staff"),
  unique("jewel", "fix-jewel"),
];

function catalog(): CatalogPort {
  const entries: Record<string, CatalogEntry[]> = {
    baseItem: bases.map((b) => ({
      kind: "baseItem" as EntityKind,
      id: b.id,
      name: b.name,
      entity: {
        ...b,
        tags: [],
        requirements: { attributes: {} },
        implicitModIds: [],
        properties: {},
      },
    })),
    uniqueItem: uniques.map((u) => ({
      kind: "uniqueItem" as EntityKind,
      id: u.id,
      name: u.name,
      entity: u,
    })),
  };
  return {
    dataReleaseId: RELEASE,
    release: { itemSlots: { slots, origin: "pob" } } as unknown as DataRelease,
    get: ({ kind, id }) => entries[kind]?.find((e) => e.id === id),
    search: () => [],
    list: (kind) => entries[kind] ?? [],
    hasStat: () => false,
  };
}

/** What each fantasy item adds to the build's stats when worn. */
const EFFECTS: Record<string, Record<string, number>> = {
  "item:helm-good": { FixDps: 10 },
  "item:helm-opens": { FixDps: 30, FixFireGap: 5 },
  "item:helm-current:2": { FixDps: 4 },
  "item:ring-fix": { FixDps: -1, FixColdGap: -10 },
  "item:bow-good": { FixDps: 20 },
};
const BASE_STATS = { FixDps: 100, FixEhp: 1000, FixFireGap: 0, FixColdGap: 10, FixSpirit: 5 };
const BASE_XML = `<PathOfBuilding2><Items activeItemSet="1">
<Item id="1">
Rarity: RARE
Fixture Grip
Fixture Bow
</Item>
<ItemSet id="1"><Slot name="Fix Weapon" itemId="1"/><Slot name="Fix Head" itemId="0"/></ItemSet>
</Items></PathOfBuilding2>`;

/** A scripted PoB: a build is its items per slot, stats are the base plus the worn items' effects. */
class ScriptedPob implements CalcRequester {
  readonly states = new Map<string, Record<string, string>>();
  readonly released: string[] = [];
  private next = 0;

  protected stats(items: Record<string, string>): Record<string, number> {
    const out: Record<string, number> = { ...BASE_STATS };
    for (const text of Object.values(items)) {
      for (const [k, v] of Object.entries(EFFECTS[text] ?? {})) out[k] = (out[k] ?? 0) + v;
    }
    return out;
  }

  private result(handle: string, profile: string): CalcResult {
    const items = this.states.get(handle) ?? {};
    return {
      calcId: CalcId.parse(`calc-${handle}`),
      pobVersion: "v0.0.1-test",
      dataReleaseId: RELEASE,
      calcProfile: profile,
      inputHash: "a".repeat(64),
      computedAt: "2026-01-01T00:00:00Z",
      stats: this.stats(items),
      warnings: [],
      unsupportedMods: [],
    } as CalcResult;
  }

  private handle(items: Record<string, string>): BuildHandle {
    const h = `h${String(this.next++)}`;
    this.states.set(h, items);
    return BuildHandle.parse(h);
  }

  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>> {
    return Promise.resolve(this.answer(method, params) as CalcResultOf<M>);
  }

  /** How many builds are still loaded (released ones are gone). */
  get loaded(): number {
    return this.states.size;
  }

  private answer(method: CalcMethodName, raw: unknown): unknown {
    switch (method) {
      case "build.load":
        return { handle: this.handle({}), warnings: [] };
      case "build.export":
        return { payload: BASE_XML };
      case "build.release": {
        const p = raw as CalcParams<"build.release">;
        this.released.push(p.handle);
        this.states.delete(p.handle);
        return {};
      }
      case "calc.stats": {
        const p = raw as CalcParams<"calc.stats">;
        return this.result(p.handle, p.profile);
      }
      case "build.applyPatch": {
        const p = raw as CalcParams<"build.applyPatch">;
        const items = { ...(this.states.get(p.handle) ?? {}) };
        for (const op of p.ops) if (op.op === "setItem") items[op.slot] = op.itemText;
        return { handle: this.handle(items), warnings: [] };
      }
      case "calc.itemPower": {
        const p = raw as CalcParams<"calc.itemPower">;
        const base = this.result(p.handle, p.profile);
        const items = this.states.get(p.handle) ?? {};
        return {
          base,
          results: p.candidates.map((c) => {
            const text = c.kind === "item" ? c.itemText : c.modLine;
            if (text === "item:helm-broken") {
              return { key: c.key, ok: false, error: { kind: "invalid_params", detail: "no fit" } };
            }
            const after = this.stats({ ...items, [p.slot]: text });
            return {
              key: c.key,
              ok: true,
              calcId: CalcId.parse(`calc-cand-${c.key}`),
              deltas: Object.fromEntries(
                p.metrics.map((m) => [m, (after[m] ?? 0) - (base.stats[m] ?? 0)]),
              ),
              itemText: text,
              unsupportedLines: [],
            };
          }),
        };
      }
      default:
        throw new Error(`ScriptedPob does not answer ${method}`);
    }
  }
}

const PRICES: Record<string, number> = {
  "helm-good": 2,
  "helm-opens": 1,
  "helm-current": 1,
  "helm-broken": 1,
  "ring-fix": 3,
  "bow-good": 10,
  "staff-other": 1,
};

const economy: EconomyPort = (input) =>
  Promise.resolve({
    league: "Fixture League",
    inCurrencyItemId: "fix-currency",
    fetchedAt: "2026-01-01T00:00:00Z",
    freshness: "fresh",
    prices: input.items.map((item) => {
      const amount = PRICES[item.id];
      return {
        item,
        price:
          amount === undefined
            ? { status: "uncalibrated" as const, reason: "No quote." }
            : {
                status: "ok" as const,
                value: { amount, currencyItemId: "fix-currency" },
                source: {
                  kind: "market" as const,
                  provider: "fixture",
                  league: "Fixture League",
                  fetchedAt: "2026-01-01T00:00:00Z",
                  confidence: "high" as const,
                },
              },
      };
    }),
  } as Awaited<ReturnType<EconomyPort>>);

const config = UpgradeReviewConfig.parse({
  calcProfile: "fixture",
  weights: { FixDps: 1, FixEhp: 0.5 },
  guards: [
    { stat: "FixFireGap", when: "above-zero" },
    { stat: "FixColdGap", when: "above-zero" },
    { stat: "FixSpirit", when: "below-zero" },
    { stat: "FixUnreported", when: "above-zero" },
  ],
  currentVariantName: "Now",
  maxCandidates: 50,
  screenChunk: 2,
  maxMeasured: 10,
  maxPathSteps: 5,
  respecMaxSteps: 24,
});

const deps = (over: Partial<UpgradeReviewDeps> = {}): UpgradeReviewDeps & { calc: ScriptedPob } =>
  ({
    calc: new ScriptedPob(),
    catalog: catalog(),
    renderItem: (item) =>
      item.kind === "unique"
        ? `item:${item.uniqueId}${item.variantId === undefined ? "" : `:${item.variantId}`}`
        : "rare",
    price: economy,
    config,
    logger: createMemoryLogger(),
    ...over,
  }) as UpgradeReviewDeps & { calc: ScriptedPob };

const notChecked = (view: PobUpgradeView, code: string) =>
  view.notChecked.find((n) => n.code === code);

describe("reviewUpgrades", () => {
  it("answers a valid view and releases every build it loaded", async () => {
    const d = deps();
    const view = await reviewUpgrades(d, "fixture-code");
    expect(PobUpgradeView.safeParse(view).success).toBe(true);
    expect(d.calc.states.size).toBe(0);
    expect(view.base.stats).toEqual(BASE_STATS);
    // a guard PoB does not report is left out, not set to 0
    expect(view.guards.map((g) => g.stat)).not.toContain("FixUnreported");
  });

  it("orders clean upgrades by gain per cost, then weakness fixes, then items that open one", async () => {
    const view = await reviewUpgrades(deps(), "fixture-code");
    expect(view.upgrades.map((u) => `${u.uniqueId}@${u.slot}`)).toEqual([
      "helm-good@Fix Head", // 0.10 / 2
      "helm-current@Fix Head", // 0.04 / 1
      "bow-good@Fix Weapon", // 0.20 / 10
      "ring-fix@Fix Ring 1", // fixes the cold gap, small loss
      "ring-fix@Fix Ring 2",
      "helm-opens@Fix Head", // the largest gain, but opens the fire gap
    ]);
    const opens = view.upgrades.find((u) => u.uniqueId === "helm-opens");
    expect(opens?.opens).toEqual(["FixFireGap"]);
    const fix = view.upgrades.find((u) => u.uniqueId === "ring-fix");
    expect(fix?.fixes).toEqual(["FixColdGap"]);
    expect(fix?.notAnUpgrade).toBe(true);
    const current = view.upgrades.find((u) => u.uniqueId === "helm-current");
    expect(current?.variant).toBe("Now");
    expect(view.screened.measured).toBe(6);
  });

  it("derives gain per cost from two PoB calculations and the market price", async () => {
    const view = await reviewUpgrades(deps(), "fixture-code");
    const good = view.upgrades[0];
    expect(good?.gain.status === "ok" && good.gain.value).toBeCloseTo(0.1);
    expect(good?.gainPerCost.status === "ok" && good.gainPerCost.value).toBeCloseTo(0.05);
    if (good?.deltas.status !== "ok") throw new Error("deltas expected");
    expect(good.deltas.source.inputs.map((i) => i.kind === "pob" && i.calcId)).toEqual([
      view.base.source.calcId,
      expect.stringMatching(/^calc-h/),
    ]);
  });

  it("counts every unchecked candidate with its reason and never drops one", async () => {
    const view = await reviewUpgrades(deps(), "fixture-code");
    expect(notChecked(view, "no-gear-slot")?.count).toBe(1);
    expect(notChecked(view, "variant-unclear")?.examples[0]?.uniqueId).toBe("helm-rolls");
    expect(notChecked(view, "no-price")?.examples.map((e) => e.uniqueId)).toEqual([
      "ring-unpriced",
    ]);
    expect(notChecked(view, "other-weapon-kind")?.examples[0]?.uniqueId).toBe("staff-other");
    expect(notChecked(view, "screen-failed")?.examples[0]).toEqual({
      uniqueId: "helm-broken",
      name: "Fixture helm-broken",
      slot: "Fix Head",
    });
  });

  it("measures the path step by step and leaves out what no longer helps", async () => {
    const view = await reviewUpgrades(deps(), "fixture-code");
    if (view.path.status !== "ok") throw new Error(view.path.reason);
    expect(view.path.steps.map((s) => `${s.uniqueId}@${s.slot}`)).toEqual([
      "helm-good@Fix Head",
      "bow-good@Fix Weapon",
      "ring-fix@Fix Ring 1",
    ]);
    // the second ring fixes nothing any more once the first one closed the gap
    expect(view.path.skipped.map((s) => `${s.uniqueId}@${s.slot}`)).toEqual([
      "ring-fix@Fix Ring 2",
    ]);
    const last = view.path.steps[2];
    expect(last?.after.status === "ok" && last.after.measurement.stats).toMatchObject({
      FixDps: 129,
      FixColdGap: 0,
    });
    expect(last?.totalPrice.status === "ok" && last.totalPrice.value.amount).toBe(15);
    expect(last?.totalPrice.status === "ok" && last.totalPrice.source.kind).toBe("derived");
  });

  it("checks nothing without a price book and says why", async () => {
    const view = await reviewUpgrades(deps({ price: undefined }), "fixture-code");
    expect(view.market).toEqual({
      status: "unavailable",
      reason: "No economy service is configured.",
    });
    expect(view.upgrades).toEqual([]);
    expect(view.path.status).toBe("unavailable");
    expect(notChecked(view, "no-market")?.count).toBeGreaterThan(0);
    expect(PobUpgradeView.safeParse(view).success).toBe(true);
  });

  it("fails when a weighted output is zero for the build instead of finding no upgrade", async () => {
    const d = deps({ config: { ...config, weights: { FixFireGap: 1 } } });
    await expect(reviewUpgrades(d, "fixture-code")).rejects.toThrow(/FixFireGap as zero/);
    expect(d.calc.states.size).toBe(0);
  });

  it("keeps the view when PoB cannot release a build, and logs it", async () => {
    class NoRelease extends ScriptedPob {
      override request<M extends CalcMethodName>(
        method: M,
        params: CalcParams<M>,
      ): Promise<CalcResultOf<M>> {
        if (method === "build.release") return Promise.reject(new Error("worker restarted"));
        return super.request(method, params);
      }
    }
    const logger = createMemoryLogger();
    const view = await reviewUpgrades(deps({ calc: new NoRelease(), logger }), "fixture-code");
    expect(PobUpgradeView.safeParse(view).success).toBe(true);
    expect(view.path.status).toBe("ok");
    expect(logger.entries.some((e) => e.message.includes("not released"))).toBe(true);
  });

  it("ends the path with a failed step when PoB stops reporting an output", async () => {
    class LosesEhp extends ScriptedPob {
      protected override stats(items: Record<string, string>): Record<string, number> {
        const out = super.stats(items);
        if (Object.keys(items).length < 2) return out;
        return Object.fromEntries(Object.entries(out).filter(([k]) => k !== "FixEhp"));
      }
    }
    const d = deps({ calc: new LosesEhp() });
    const view = await reviewUpgrades(d, "fixture-code");
    expect(PobUpgradeView.safeParse(view).success).toBe(true);
    if (view.path.status !== "ok") throw new Error(view.path.reason);
    expect(view.path.steps.map((s) => s.after.status)).toEqual(["ok", "failed"]);
    const failed = view.path.steps[1]?.after;
    expect(failed?.status === "failed" && failed.error.code).toBe("metric_missing");
    expect(d.calc.loaded).toBe(0);
  });

  it("releases every build when cancelled while measuring in full", async () => {
    const controller = new AbortController();
    const d = deps();
    await expect(
      reviewUpgrades(d, "fixture-code", {
        signal: controller.signal,
        onProgress: (phase, done) => {
          if (phase === "measure" && done === 2) controller.abort(new Error("stop"));
        },
      }),
    ).rejects.toThrow("stop");
    expect(d.calc.loaded).toBe(0);
  });

  it("fails when PoB does not report a weighted output", async () => {
    const d = deps({ config: { ...config, weights: { FixMissing: 1 } } });
    await expect(reviewUpgrades(d, "fixture-code")).rejects.toThrow(/FixMissing/);
    expect(d.calc.states.size).toBe(0);
  });

  it("reports progress per chunk and stops when cancelled", async () => {
    const seen: string[] = [];
    const controller = new AbortController();
    const d = deps();
    await expect(
      reviewUpgrades(d, "fixture-code", {
        signal: controller.signal,
        onProgress: (phase, done, total) => {
          seen.push(`${phase}:${String(done)}/${String(total)}`);
          if (phase === "screen" && done > 0) controller.abort(new Error("stop"));
        },
      }),
    ).rejects.toThrow("stop");
    expect(seen.slice(0, 3)).toEqual(["prices:0/1", "screen:0/7", "screen:1/7"]);
    expect(d.calc.states.size).toBe(0);
  });
});

describe("UpgradeReviewJobs", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("runs a review in the background and keeps its result", async () => {
    let n = 0;
    const jobs = new UpgradeReviewJobs(
      (code, run) => reviewUpgrades(deps(), code, run),
      createMemoryLogger(),
      () => `job-${String(n++)}`,
    );
    const started = jobs.start("fixture-code");
    expect(started).toMatchObject({ jobId: "job-0", status: "running" });
    for (let i = 0; i < 50 && jobs.get("job-0")?.status === "running"; i++) await settle();
    expect(jobs.get("job-0")?.status).toBe("done");
  });

  it("cancels a running review when a newer one starts", async () => {
    let n = 0;
    const jobs = new UpgradeReviewJobs(
      (code, run) => reviewUpgrades(deps(), code, run),
      createMemoryLogger(),
      () => `job-${String(n++)}`,
    );
    jobs.start("fixture-code");
    jobs.start("fixture-code");
    for (let i = 0; i < 50 && jobs.get("job-1")?.status === "running"; i++) await settle();
    expect(jobs.get("job-0")).toMatchObject({ status: "failed", error: { code: "cancelled" } });
    expect(jobs.get("job-1")?.status).toBe("done");
  });

  it("says what failed, with PoB's reason for a code it cannot load", async () => {
    const jobs = new UpgradeReviewJobs(
      () => Promise.reject(Object.assign(new Error("bad code"), { kind: "build_load_failed" })),
      createMemoryLogger(),
      () => "job-x",
    );
    jobs.start("x");
    await settle();
    expect(jobs.get("job-x")).toEqual({
      jobId: "job-x",
      status: "failed",
      error: {
        code: "invalid_request",
        message: "Path of Building could not load this build: bad code",
      },
    });
  });
});
