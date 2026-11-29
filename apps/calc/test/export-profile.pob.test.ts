import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import {
  CalcPool as Pool,
  decodeBuildCode,
  loadCalcProfiles,
  loadPoolConfig,
} from "../src/index.ts";
import { golden, havePob, install, repoRoot } from "./pob-setup.ts";

/*
 * A guide stage's Path of Building code must open in PoB with the numbers the guide shows:
 * `build.export` with a profile writes the profile (and the player's overrides and the main
 * skill) into the build, so calculating the export as saved gives the stage's numbers.
 * Uses the calc profiles the guide uses (config/calc-profiles) and the stats the guide page
 * shows (config/web/guide-stats.json).
 */

const GOLDEN = ["pobb-ljOBlCON5WGB", "pr2-synthetic-fixture"];

async function guideStats(): Promise<{ profiles: string[]; stats: string[] }> {
  const raw = JSON.parse(
    await readFile(join(repoRoot, "config", "web", "guide-stats.json"), "utf8"),
  ) as { calcProfiles: string[]; stats: { stat: string }[] };
  return { profiles: raw.calcProfiles, stats: raw.stats.map((s) => s.stat) };
}

describe.skipIf(!havePob)("build.export with a calc profile (real PoB)", () => {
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

  it("opens in PoB with the key stats the guide shows for each profile", async () => {
    const { profiles, stats } = await guideStats();
    expect(profiles.length).toBeGreaterThan(0);
    for (const id of GOLDEN) {
      const { handle } = await pool.request("build.load", {
        format: "xml",
        payload: await golden(id),
      });
      for (const profile of profiles) {
        const shown = await pool.request("calc.stats", { handle, profile });
        const code = await pool.request("build.export", {
          handle,
          format: "code",
          profile,
          ...(shown.mainSkill === undefined ? {} : { mainSkill: shown.mainSkill }),
        });
        const opened = await pool.request("build.load", { format: "code", payload: code.payload });
        const inPob = await pool.request("calc.stats", {
          handle: opened.handle,
          profile: "as-saved",
        });
        for (const stat of stats) {
          expect(inPob.stats[stat], `${id} / ${profile} / ${stat}`).toEqual(shown.stats[stat]);
        }
        expect(inPob.mainSkill).toEqual(shown.mainSkill);
        await pool.request("build.release", { handle: opened.handle });
      }
      await pool.request("build.release", { handle });
    }
  });

  it("writes the player's overrides after the profile", async () => {
    const { handle } = await pool.request("build.load", {
      format: "xml",
      payload: await golden("pobb-ljOBlCON5WGB"),
    });
    const overrides = { enemyIsBoss: "Uber" };
    const shown = await pool.request("calc.stats", { handle, profile: "mapping", overrides });
    const profileOnly = await pool.request("calc.stats", { handle, profile: "mapping" });
    expect(shown.stats.CombinedDPS).not.toBe(profileOnly.stats.CombinedDPS);
    const xml = await pool.request("build.export", {
      handle,
      format: "xml",
      profile: "mapping",
      overrides,
    });
    const opened = await pool.request("build.load", { format: "xml", payload: xml.payload });
    const inPob = await pool.request("calc.stats", { handle: opened.handle, profile: "as-saved" });
    expect(inPob.stats.CombinedDPS).toEqual(shown.stats.CombinedDPS);
    expect(inPob.stats.TotalEHP).toEqual(shown.stats.TotalEHP);
    for (const h of [handle, opened.handle]) await pool.request("build.release", { handle: h });
  });

  it("still exports exactly the stored state without a profile, and refuses settings without one", async () => {
    const xml = await golden("pr2-synthetic-fixture");
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    const plain = await pool.request("build.export", { handle, format: "code" });
    expect(decodeBuildCode(plain.payload)).toBe(xml);
    await expect(
      pool.request("build.export", { handle, format: "xml", overrides: { enemyIsBoss: "Uber" } }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
    await expect(
      pool.request("build.export", { handle, format: "xml", profile: "no-such-profile" }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
    await pool.request("build.release", { handle });
  });
});
