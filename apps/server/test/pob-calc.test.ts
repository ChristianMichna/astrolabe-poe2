import { describe, expect, it } from "vitest";
import { BuildState } from "@astrolabe/contracts/build";
import type { CalcMethodName, CalcParams, CalcResult } from "@astrolabe/contracts/calc";
import { CalcId, PobVersion, Sha256 } from "@astrolabe/contracts/common";
import { PobCalc, type CalcRequester } from "../src/calc/pob-calc.js";
import { createMemoryLogger } from "../src/logger.js";
import { RELEASE } from "./fixtures.js";

const base = BuildState.parse({
  classId: "FixClassA",
  level: 1,
  tree: { allocated: [] },
  skills: [],
  items: [],
});
const wanted = BuildState.parse({ ...base, level: 20 });

/** Records calls; answers like the pool would. Values are test placeholders, not game data. */
function fakePool(
  options: {
    failStats?: boolean;
    failKind?: string;
    patchWarnings?: string[];
    failFirstLoad?: boolean;
    loadWarnings?: string[];
  } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  let handles = 0;
  const pool: CalcRequester = {
    async request<M extends CalcMethodName>(method: M, params: CalcParams<M>) {
      calls.push({ method, params });
      const answer = (v: unknown) => v as never;
      switch (method) {
        case "build.load":
          if (options.failFirstLoad && !calls.slice(0, -1).some((c) => c.method === "build.load")) {
            throw Object.assign(new Error("load failed"), { kind: "build_load_failed" });
          }
          return answer({ handle: `h${++handles}`, warnings: options.loadWarnings ?? [] });
        case "build.applyPatch":
          return answer({ handle: `h${++handles}`, warnings: options.patchWarnings ?? [] });
        case "meta.version":
          return answer({
            protocolVersion: 1,
            pobVersion: PobVersion.parse("v0.0.1-test"),
            gameVersion: "0.0",
            dataReleaseId: RELEASE,
            dataHash: Sha256.parse("b".repeat(64)),
          });
        case "build.release":
          return answer({});
        case "build.export":
          return answer({ payload: `code-of-${(params as { handle: string }).handle}` });
        case "calc.stats": {
          if (options.failStats)
            throw Object.assign(new Error("boom"), { kind: options.failKind ?? "calc_failed" });
          const result: CalcResult = {
            calcId: CalcId.parse(`calc-${(params as { handle: string }).handle}`),
            pobVersion: PobVersion.parse("v0.0.1-test"),
            dataReleaseId: RELEASE,
            calcProfile: (params as { profile: string }).profile,
            inputHash: Sha256.parse("a".repeat(64)),
            computedAt: "2026-01-01T00:00:00Z",
            stats: {},
            warnings: [],
            unsupportedMods: [],
          } as CalcResult;
          return answer(result);
        }
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return { pool, calls };
}

const bases = {
  baseFor: () => Promise.resolve({ format: "xml" as const, payload: "<x/>", state: base }),
};

describe("PobCalc", () => {
  it("sends only the player's overrides; the state's own config does not choose the enemy", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const state = { ...wanted, config: { enemyIsBoss: "Boss" } };
    await calc.calculate({ state, profiles: ["as-saved"], overrides: { enemyLevel: 80 } });
    const stats = calls.find((c) => c.method === "calc.stats");
    expect((stats?.params as { overrides?: unknown }).overrides).toEqual({ enemyLevel: 80 });
    calls.length = 0;
    await calc.calculate({ state, profiles: ["as-saved"] });
    expect(JSON.stringify(calls.find((c) => c.method === "calc.stats"))).not.toContain("overrides");
  });

  it("patches the base to the wanted state, calculates per profile and releases the patched handle", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const out = await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    expect(out["as-saved"]).toMatchObject({ status: "ok" });
    expect(calls.map((c) => c.method)).toEqual([
      "build.load",
      "build.applyPatch",
      "calc.stats",
      "build.release",
    ]);
    const ok = out["as-saved"];
    if (ok?.status !== "ok") throw new Error();
    expect((await calc.getResult(ok.calcId))?.calcProfile).toBe("as-saved");
  });

  it("keeps only the newest results when asked to", async () => {
    const { pool } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger(), maxResults: 1 });
    const first = await calc.calculate({ state: base, profiles: ["as-saved"] });
    const second = await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    const idOf = (o: (typeof first)[string] | undefined) =>
      o?.status === "ok" ? o.calcId : undefined;
    const [a, b] = [idOf(first["as-saved"]), idOf(second["as-saved"])];
    if (a === undefined || b === undefined || a === b) throw new Error("fixture: two results");
    expect(await calc.getResult(a)).toBeUndefined();
    expect(await calc.getResult(b)).toBeDefined();
  });

  it("calculates the base directly when nothing differs and loads each base once", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    await calc.calculate({ state: base, profiles: ["as-saved"] });
    await calc.calculate({ state: base, profiles: ["as-saved"] });
    expect(calls.filter((c) => c.method === "build.load")).toHaveLength(1);
    expect(calls.some((c) => c.method === "build.applyPatch")).toBe(false);
  });

  it("reports failures as failed outcomes with the cause, never as values", async () => {
    const { pool } = fakePool({ failStats: true });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const out = await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    expect(out["as-saved"]).toEqual({
      status: "failed",
      error: { code: "calc_failed", message: "boom" },
    });
  });

  it("falls back to calc_failed when the worker error has an empty kind", async () => {
    const { pool } = fakePool({ failStats: true, failKind: "" });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const out = await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    expect(out["as-saved"]).toEqual({
      status: "failed",
      error: { code: "calc_failed", message: "boom" },
    });
  });

  it("fails every profile with patch_plan when the state needs an item renderer it lacks", async () => {
    const { pool } = fakePool();
    const withItem = BuildState.parse({
      ...base,
      items: [{ slot: "Weapon 1", item: { kind: "unique", uniqueId: "FixUnique" } }],
    });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const out = await calc.calculate({ state: withItem, profiles: ["as-saved", "other"] });
    expect(out["as-saved"]).toMatchObject({ status: "failed", error: { code: "patch_plan" } });
    expect(out["other"]).toMatchObject({ status: "failed", error: { code: "patch_plan" } });
  });

  it("fails when PoB reports patch warnings and still releases the patched handle", async () => {
    const { pool, calls } = fakePool({ patchWarnings: ["dropped node"] });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const out = await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    expect(out["as-saved"]).toMatchObject({ status: "failed", error: { code: "patch_diverged" } });
    expect(calls.map((c) => c.method)).not.toContain("calc.stats");
    expect(calls.map((c) => c.method)).toContain("build.release");
  });

  it("releases the patched handle when calc.stats fails", async () => {
    const { pool, calls } = fakePool({ failStats: true });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    await calc.calculate({ state: wanted, profiles: ["as-saved"] });
    expect(calls.at(-1)?.method).toBe("build.release");
  });

  it("does not cache a failed base load", async () => {
    const { pool, calls } = fakePool({ failFirstLoad: true });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const first = await calc.calculate({ state: base, profiles: ["as-saved"] });
    expect(first["as-saved"]).toMatchObject({
      status: "failed",
      error: { code: "build_load_failed" },
    });
    const second = await calc.calculate({ state: base, profiles: ["as-saved"] });
    expect(second["as-saved"]).toMatchObject({ status: "ok" });
    expect(calls.filter((c) => c.method === "build.load")).toHaveLength(2);
  });

  it("loads the base once for parallel calculations and refuses work after close", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    await Promise.all([
      calc.calculate({ state: base, profiles: ["as-saved"] }),
      calc.calculate({ state: base, profiles: ["as-saved"] }),
    ]);
    expect(calls.filter((c) => c.method === "build.load")).toHaveLength(1);
    await calc.close();
    expect(calls.at(-1)?.method).toBe("build.release");
    await expect(calc.calculate({ state: base, profiles: ["as-saved"] })).rejects.toThrow(/closed/);
  });

  it("exports the PoB code of exactly the wanted state and releases the patched handle", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const { code, calcId } = await calc.exportCode(wanted);
    expect(calcId).toBeUndefined();
    const exported = calls.find((c) => c.method === "build.export");
    expect(exported?.params).toEqual({ handle: "h2", format: "code" });
    expect(code).toBe("code-of-h2");
    expect(calls.map((c) => c.method)).toEqual([
      "build.load",
      "build.applyPatch",
      "build.export",
      "build.release",
    ]);
  });

  it("refuses to export a state PoB did not apply as planned", async () => {
    const { pool, calls } = fakePool({ patchWarnings: ["item dropped"] });
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    await expect(calc.exportCode(wanted)).rejects.toThrow(/did not apply the patch/);
    expect(calls.some((c) => c.method === "build.export")).toBe(false);
  });

  it("passes the result's profile, overrides and main skill to the export", async () => {
    const { pool, calls } = fakePool();
    const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
    const { calcId } = await calc.exportCode(wanted, {
      profile: "mapping",
      overrides: {},
      mainSkill: "Group",
    });
    const exported = calls.find((c) => c.method === "build.export");
    // PoB calculates the exported build with the same settings to compare with the stored result.
    expect(calls.find((c) => c.method === "calc.stats")?.params).toEqual({
      handle: "h2",
      profile: "mapping",
      mainSkill: "Group",
    });
    expect(calcId).toBe("calc-h2");
    // Empty overrides are the profile alone and are not sent.
    expect(exported?.params).toEqual({
      handle: "h2",
      format: "code",
      profile: "mapping",
      mainSkill: "Group",
    });
  });

  describe("importCode", () => {
    it("loads the pasted code, calculates each profile and releases the handle", async () => {
      const { pool, calls } = fakePool();
      const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
      const view = await calc.importCode("fixture-code", ["default", "uber"]);
      expect(view.pobVersion).toBe("v0.0.1-test");
      expect(view.dataReleaseId).toBe(RELEASE);
      expect(view.profiles.map((p) => [p.profile, p.outcome.status])).toEqual([
        ["default", "ok"],
        ["uber", "ok"],
      ]);
      const load = calls.find((c) => c.method === "build.load");
      expect(load?.params).toEqual({ format: "code", payload: "fixture-code" });
      expect(calls.at(-1)?.method).toBe("build.release");
    });

    it("lists a profile PoB cannot calculate as failed and still releases the handle", async () => {
      const { pool, calls } = fakePool({ failStats: true });
      const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
      const view = await calc.importCode("fixture-code", ["default"]);
      expect(view.profiles).toEqual([
        {
          profile: "default",
          outcome: { status: "failed", error: { code: "calc_failed", message: "boom" } },
        },
      ]);
      expect(calls.at(-1)?.method).toBe("build.release");
    });

    it("stops asking after a crash or timeout and lists the other profiles with the same cause", async () => {
      const { pool, calls } = fakePool({ failStats: true, failKind: "timeout" });
      const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
      const view = await calc.importCode("fixture-code", ["default", "uber", "pinnacle"]);
      expect(view.profiles.map((p) => p.outcome.status)).toEqual(["failed", "failed", "failed"]);
      expect(
        view.profiles.map((p) => (p.outcome.status === "failed" ? p.outcome.error.code : "")),
      ).toEqual(["timeout", "timeout", "timeout"]);
      expect(calls.filter((c) => c.method === "calc.stats")).toHaveLength(1);
    });

    it("cuts a flood of notices and says so", async () => {
      const { pool } = fakePool({
        loadWarnings: Array.from({ length: 80 }, (_, i) => `notice ${String(i)}`),
      });
      const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
      const view = await calc.importCode("fixture-code", ["default"]);
      expect(view.loadWarnings).toHaveLength(51);
      expect(view.loadWarnings.at(-1)).toBe("30 more notices left out");
    });

    it("throws when PoB cannot load the code", async () => {
      const { pool } = fakePool({ failFirstLoad: true });
      const calc = new PobCalc({ pool, bases, logger: createMemoryLogger() });
      await expect(calc.importCode("bad", ["default"])).rejects.toMatchObject({
        kind: "build_load_failed",
      });
    });
  });
});
