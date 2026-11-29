import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { CalcPool as Pool, loadCalcProfiles, loadPoolConfig } from "../src/index.ts";
import { golden, havePob, install, repoRoot } from "./pob-setup.ts";

/*
 * The boss profiles of config/calc-profiles against the real, pinned PoB.
 * `uber` sets enemyIsBoss = "Uber"; the value and its effects come from PoB's
 * Modules/ConfigOptions.lua (option list line 1964, the "Uber" branch from line
 * 2079, which alone adds the enemy's "DamageTaken" MORE modifier). So for the
 * same build PoB reports less damage per second against an uber boss than
 * against a pinnacle boss; no number of ours is involved.
 */

const GOLDEN = "guide-boneshatter-endgame-pinnacle";

describe.skipIf(!havePob)("boss calc profiles (real PoB)", () => {
  let pool: CalcPool;

  beforeAll(async () => {
    pool = await Pool.start({
      install,
      profiles: await loadCalcProfiles(join(repoRoot, "config", "calc-profiles")),
      size: 1,
      config: await loadPoolConfig(join(repoRoot, "config", "calc", "pool.json")),
    });
  });

  afterAll(async () => {
    await pool.close();
  });

  it("accepts the uber profile and calculates against an uber boss", async () => {
    const { handle } = await pool.request("build.load", {
      format: "xml",
      payload: await golden(GOLDEN),
    });
    const pinnacle = await pool.request("calc.stats", { handle, profile: "pinnacle" });
    const uber = await pool.request("calc.stats", { handle, profile: "uber" });
    expect(uber.calcProfile).toBe("uber");
    expect(uber.calcId).not.toBe(pinnacle.calcId);
    const pinnacleDps = pinnacle.stats.CombinedDPS;
    if (pinnacleDps === undefined) throw new Error("PoB reported no CombinedDPS for pinnacle");
    expect(uber.stats.CombinedDPS).toBeGreaterThan(0);
    expect(uber.stats.CombinedDPS).toBeLessThan(pinnacleDps);
    await pool.request("build.release", { handle });
  });

  it("exports a build that opens in PoB with the uber numbers", async () => {
    const { handle } = await pool.request("build.load", {
      format: "xml",
      payload: await golden(GOLDEN),
    });
    const shown = await pool.request("calc.stats", { handle, profile: "uber" });
    const code = await pool.request("build.export", {
      handle,
      format: "code",
      profile: "uber",
      ...(shown.mainSkill === undefined ? {} : { mainSkill: shown.mainSkill }),
    });
    const opened = await pool.request("build.load", { format: "code", payload: code.payload });
    const inPob = await pool.request("calc.stats", { handle: opened.handle, profile: "as-saved" });
    expect(inPob.stats.CombinedDPS).toEqual(shown.stats.CombinedDPS);
    expect(inPob.stats.TotalEHP).toEqual(shown.stats.TotalEHP);
    for (const h of [handle, opened.handle]) await pool.request("build.release", { handle: h });
  });
});
