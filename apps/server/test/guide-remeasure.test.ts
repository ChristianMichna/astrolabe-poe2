import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BuildState, CalcOutcome } from "@astrolabe/contracts/build";
import type { CalcResult } from "@astrolabe/contracts/calc";
import { CalcId, type CalcProfileId } from "@astrolabe/contracts/common";
import type { RemeasureSettings } from "@astrolabe/contracts";
import { ForgeError } from "../src/engine/errors.js";
import { createMemoryLogger } from "../src/logger.js";
import type { CalcPort } from "../src/ports/calc.js";
import { loadRemeasureSettings } from "../src/config/remeasure-config.js";
import {
  RemeasureStoppedError,
  compareStats,
  createGuideRemeasure,
} from "../src/tools/guide-remeasure.js";
import { guide } from "./guide-fixture.js";

const NEW_POB = "v10.0.0";
const PROFILE = "fixture-profile";
const SETTINGS: RemeasureSettings = {
  version: "test-1",
  compareStats: ["fake.alpha", "fake.beta", "fake.gamma"],
  tolerance: { relative: 0.1, absolute: 1 },
};
const now = () => new Date("2026-11-29T08:00:00Z");

function result(
  calcId: string,
  stats: Record<string, number>,
  pobVersion: string,
  overrides?: CalcResult["overrides"],
): CalcResult {
  return {
    calcId: CalcId.parse(calcId),
    pobVersion,
    dataReleaseId: guide.metadata.dataReleaseId,
    calcProfile: PROFILE,
    inputHash: "0".repeat(64),
    computedAt: "2026-11-29T08:00:00.000Z",
    ...(overrides === undefined ? {} : { overrides }),
    stats,
    warnings: [],
    unsupportedMods: [],
  } as unknown as CalcResult;
}

/**
 * calc-fake in the role of the new PoB: answers each stage (by its level) with the stats the
 * test gives, and remembers what it was asked. Stored results stand for the old PoB.
 */
class ScriptedCalc implements CalcPort {
  readonly engine = "fake" as const;
  readonly asked: { state: BuildState; overrides: unknown }[] = [];
  private readonly results = new Map<string, CalcResult>();
  private n = 0;

  constructor(
    stored: CalcResult[],
    private readonly answer: (state: BuildState) => Record<string, number> | string,
    private readonly pobVersion = NEW_POB,
  ) {
    for (const r of stored) this.results.set(r.calcId, r);
  }

  async calculate(input: {
    state: BuildState;
    profiles: readonly CalcProfileId[];
    overrides?: Record<string, unknown>;
  }): Promise<Record<CalcProfileId, CalcOutcome>> {
    this.asked.push({ state: input.state, overrides: input.overrides });
    const answer = this.answer(input.state);
    const out: Record<CalcProfileId, CalcOutcome> = {};
    for (const profile of input.profiles) {
      if (typeof answer === "string") {
        out[profile] = { status: "failed", error: { code: "calc_failed", message: answer } };
        continue;
      }
      this.n += 1;
      const id = `new-${this.n}`;
      this.results.set(id, result(id, answer, this.pobVersion));
      out[profile] = { status: "ok", calcId: CalcId.parse(id) };
    }
    return out;
  }

  async getResult(calcId: CalcId): Promise<CalcResult | undefined> {
    return this.results.get(calcId);
  }
}

/** The fixture guide with stages of the given levels; stage i refers to stored result `old-i`. */
function guideWith(levels: number[], calcs?: (i: number) => Record<string, unknown>): unknown {
  const [stage] = guide.progression.stages;
  if (stage === undefined) throw new Error("the fixture guide has a stage");
  return {
    ...guide,
    progression: {
      stages: levels.map((level, i) => ({
        ...stage,
        key: `stage-${i}`,
        order: i,
        state: { ...stage.state, level },
        calcs: calcs?.(i) ?? { [PROFILE]: { status: "ok", calcId: `old-${i}` } },
      })),
    },
  };
}

function remeasure(stored: unknown, calc: CalcPort | { unavailable: string }) {
  return createGuideRemeasure({
    findGuide: (id) => (id === guide.metadata.guideId ? stored : undefined),
    engine: "unavailable" in calc ? calc : { calc },
    pobVersion: NEW_POB,
    settings: SETTINGS,
    now,
    logger: createMemoryLogger(),
  });
}

describe("compareStats", () => {
  it("flags stats beyond max(absolute, relative * |before|) and stats in only one result", () => {
    expect(
      compareStats(
        { "fake.alpha": 100, "fake.beta": 5 },
        { "fake.alpha": 109, "fake.beta": 5.9 },
        SETTINGS,
      ),
    ).toEqual({ kind: "compared", compared: 2, drifts: [] });
    expect(
      compareStats(
        { "fake.alpha": 100, "fake.beta": 5, "fake.gamma": 1 },
        { "fake.alpha": 111, "fake.beta": 6.5, other: 3 },
        SETTINGS,
      ),
    ).toEqual({
      kind: "compared",
      compared: 3,
      drifts: [
        { stat: "fake.alpha", kind: "moved" },
        { stat: "fake.beta", kind: "moved" },
        { stat: "fake.gamma", kind: "onlyBefore" },
      ],
    });
    expect(compareStats({}, { "fake.alpha": 0 }, SETTINGS)).toEqual({
      kind: "compared",
      compared: 1,
      drifts: [{ stat: "fake.alpha", kind: "onlyAfter" }],
    });
  });

  it("counts no stat it could not compare and refuses non-finite values", () => {
    expect(compareStats({ other: 1 }, { other: 2 }, SETTINGS)).toEqual({
      kind: "compared",
      compared: 0,
      drifts: [],
    });
    expect(compareStats({ "fake.beta": Number.NaN }, { "fake.beta": 1 }, SETTINGS)).toEqual({
      kind: "nonFinite",
      stat: "fake.beta",
    });
    expect(
      compareStats({ "fake.alpha": 1 }, { "fake.alpha": Number.POSITIVE_INFINITY }, SETTINGS),
    ).toEqual({ kind: "nonFinite", stat: "fake.alpha" });
  });
});

describe("createGuideRemeasure", () => {
  it("recalculates each stage with its stored overrides and names the stats that moved", async () => {
    const stored = [
      result("old-0", { "fake.alpha": 100 }, "v9.9.9", { enemyIsBoss: true }),
      result("old-1", { "fake.alpha": 100, "fake.beta": 50 }, "v9.9.9"),
    ];
    const calc = new ScriptedCalc(stored, (state) =>
      state.level === 10 ? { "fake.alpha": 105 } : { "fake.alpha": 100, "fake.beta": 80 },
    );
    const r = await remeasure(guideWith([10, 20]), calc)(guide.metadata.guideId);
    expect(r.verdict).toBe("outdated");
    expect(r.fromPobVersion).toBe("v9.9.9");
    expect(r.toPobVersion).toBe(NEW_POB);
    expect(r.settings).toEqual(SETTINGS);
    expect(r.stages).toEqual([
      {
        status: "unchanged",
        stageKey: "stage-0",
        calcProfile: PROFILE,
        beforeCalcId: "old-0",
        afterCalcId: "new-1",
      },
      {
        status: "moved",
        stageKey: "stage-1",
        calcProfile: PROFILE,
        beforeCalcId: "old-1",
        afterCalcId: "new-2",
        drifts: [{ stat: "fake.beta", kind: "moved" }],
      },
    ]);
    expect(calc.asked.map((a) => a.overrides)).toEqual([{ enemyIsBoss: true }, undefined]);
  });

  it("says current when nothing moved", async () => {
    const calc = new ScriptedCalc([result("old-0", { "fake.alpha": 100 }, "v9.9.9")], () => ({
      "fake.alpha": 100,
    }));
    const r = await remeasure(guideWith([10]), calc)(guide.metadata.guideId);
    expect(r.verdict).toBe("current");
  });

  it("marks a failed recalculation, a missing stored result and a stored failure as failed, never unchanged", async () => {
    const stored = [result("old-0", { "fake.alpha": 100 }, "v9.9.9")];
    const calc = new ScriptedCalc(stored, (state) =>
      state.level === 10 ? "PoB crashed" : { "fake.alpha": 100 },
    );
    const g = guideWith([10, 20, 30], (i) =>
      i === 2
        ? { [PROFILE]: { status: "failed", error: { code: "calc_failed", message: "x" } } }
        : { [PROFILE]: { status: "ok", calcId: `old-${i}` } },
    );
    const r = await remeasure(g, calc)(guide.metadata.guideId);
    expect(r.verdict).toBe("failed");
    expect(
      r.stages.map((s) => [s.stageKey, s.status, s.status === "failed" ? s.error.code : ""]),
    ).toEqual([
      ["stage-0", "failed", "calc_failed"],
      ["stage-1", "failed", "stored_result_missing"],
      ["stage-2", "failed", "no_stored_result"],
    ]);
    // Without a stored number there is nothing to compare: no recalculation for those stages.
    expect(calc.asked).toHaveLength(1);
  });

  it("fails a stage when the engine throws or answers with another PoB version", async () => {
    const stored = [result("old-0", { "fake.alpha": 100 }, "v9.9.9")];
    const wrong = new ScriptedCalc(stored, () => ({ "fake.alpha": 100 }), "v9.9.9");
    const r1 = await remeasure(guideWith([10]), wrong)(guide.metadata.guideId);
    expect(r1.stages[0]).toMatchObject({
      status: "failed",
      error: { code: "engine_version_mismatch" },
    });
    const throwing = new ScriptedCalc(stored, () => {
      throw new ForgeError("calc_unavailable", "Catalog only.");
    });
    const r2 = await remeasure(guideWith([10]), throwing)(guide.metadata.guideId);
    expect(r2.stages[0]).toMatchObject({
      status: "failed",
      beforeCalcId: "old-0",
      error: { code: "calc_unavailable", message: "Catalog only." },
    });
  });

  it("fails a stage without any compared stat or with a non-finite one, never unchanged", async () => {
    const stored = [
      result("old-0", { renamed: 100 }, "v9.9.9"),
      result("old-1", { "fake.alpha": 100 }, "v9.9.9"),
    ];
    const calc = new ScriptedCalc(stored, (state) =>
      state.level === 10 ? { renamedAgain: 100 } : { "fake.alpha": Number.NaN },
    );
    const r = await remeasure(guideWith([10, 20]), calc)(guide.metadata.guideId);
    expect(r.verdict).toBe("failed");
    expect(r.stages.map((s) => (s.status === "failed" ? s.error.code : s.status))).toEqual([
      "no_comparable_stats",
      "non_finite_stat",
    ]);
  });

  it("fails a stage whose stored result names another PoB than the guide, or cannot be read", async () => {
    const stored = [result("old-0", { "fake.alpha": 100 }, "v9.9.8")];
    const calc = new ScriptedCalc(stored, () => ({ "fake.alpha": 100 }));
    const r1 = await remeasure(guideWith([10]), calc)(guide.metadata.guideId);
    expect(r1.stages[0]).toMatchObject({ error: { code: "stored_version_mismatch" } });
    expect(calc.asked).toHaveLength(0);
    const broken = new ScriptedCalc([], () => ({}));
    broken.getResult = () => Promise.reject(new Error("database is locked"));
    const r2 = await remeasure(guideWith([10]), broken)(guide.metadata.guideId);
    expect(r2.stages[0]).toMatchObject({ status: "failed", error: { code: "calc_failed" } });
  });

  it("ends between stages when the sweep stops", async () => {
    const stored = [
      result("old-0", { "fake.alpha": 100 }, "v9.9.9"),
      result("old-1", { "fake.alpha": 100 }, "v9.9.9"),
    ];
    const calc = new ScriptedCalc(stored, () => ({ "fake.alpha": 100 }));
    const run = remeasure(guideWith([10, 20]), calc);
    await expect(
      run(guide.metadata.guideId, { stopped: () => calc.asked.length > 0 }),
    ).rejects.toBeInstanceOf(RemeasureStoppedError);
    expect(calc.asked).toHaveLength(1);
  });

  it("refuses with a known code when it cannot measure at all", async () => {
    const calc = new ScriptedCalc([], () => ({}));
    const code = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (error) {
        return error instanceof ForgeError ? error.code : "other";
      }
      return "none";
    };
    expect(
      await code(remeasure(guideWith([10]), calc)("00000000-0000-4000-8000-000000000009")),
    ).toBe("guide_not_found");
    expect(await code(remeasure({ metadata: {} }, calc)(guide.metadata.guideId))).toBe(
      "guide_invalid",
    );
    expect(
      await code(
        remeasure(guideWith([10]), { unavailable: "Catalog only." })(guide.metadata.guideId),
      ),
    ).toBe("calc_unavailable");
    expect(
      await code(
        remeasure(
          guideWith([10], () => ({})),
          calc,
        )(guide.metadata.guideId),
      ),
    ).toBe("no_measurements");
  });
});

describe("config/calc/remeasure.json", () => {
  it("is valid and loads", async () => {
    const path = new URL("../../../config/calc/remeasure.json", import.meta.url);
    const settings = await loadRemeasureSettings(fileURLToPath(path));
    expect(settings.compareStats.length).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(path, "utf8"))).toHaveProperty("version", settings.version);
  });
});
