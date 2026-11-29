import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BuildHandle, CalcResult } from "@astrolabe/contracts";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, install, startPobPool } from "./pob-setup.ts";

/*
 * Radius jewels against the real, pinned PoB: jewels whose mods act on the passives in their
 * radius. Every game fact is read from PoB's own files of the pinned version, never written
 * from memory:
 * - the jewel base: the first base with `subType = "Radius"` in src/Data/Bases/jewel.lua
 *   (PoB 0.23.1: "Time-Lost Ruby");
 * - its radius: the label PoB's own item crafting gives a new radius jewel
 *   (src/Classes/ItemsTab.lua, `item.jewelRadiusLabel`);
 * - the mod lines: the trade texts of "JewelRadiusArmour" (a Small Passive "also grant" line) and
 *   "JewelRadiusSmallNodeEffect" (increased effect of Small Passives in radius) in
 *   src/Data/ModJewel.lua.
 * The values are test inputs, not game values; every expected number is a PoB result of a
 * separate state.
 */

const FIXTURE = "pobb-ljOBlCON5WGB";
/** The stat the "also grant" line raises; the fixture has some. */
const METRIC = "Armour";
/** A sentence PoB cannot parse, granted by a radius line. Not a game fact. */
const UNREADABLE = "Astrolabe test line that Path of Building cannot parse";

/** The trade text of a jewel mod in PoB's ModJewel.lua, with each range "(a-b)" set to a. */
function jewelModLine(modJewel: string, modId: string, scale = 1): string {
  const entry = new RegExp(
    `\\["${modId}"\\] = \\{[^\\n]*tradeHashes = \\{ \\[\\d+\\] = \\{ "([^"]+)" \\}`,
  ).exec(modJewel)?.[1];
  if (entry === undefined) throw new Error(`${modId} not found in ModJewel.lua`);
  return entry.replace(/\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g, (_, lo: string) =>
    String(Number(lo) * scale),
  );
}

describe.skipIf(!havePob)("radius jewels with headless Path of Building", () => {
  let pool: CalcPool;
  let xml: string;
  let jewelOf: (lines: string[]) => string;
  let armourLine: (scale: number) => string;
  let smallEffectLine: string;
  /** The radius "also grant" prefix of the armour line, as PoB's data writes it. */
  let grantPrefix: string;
  const handles: BuildHandle[] = [];

  const withJewel = async (slot: string, itemText: string): Promise<BuildHandle> => {
    const { handle } = await pool.request("build.load", { format: "xml", payload: xml });
    handles.push(handle);
    const patched = await pool.request("build.applyPatch", {
      handle,
      ops: [{ op: "setItem", slot, itemText }] as never,
    });
    handles.push(patched.handle);
    return patched.handle;
  };
  const stats = (handle: BuildHandle): Promise<CalcResult> =>
    pool.request("calc.stats", { handle, profile: "as-saved" });
  const sourcesOf = (res: CalcResult, line: string): unknown[] | undefined =>
    res.unsupportedModSources?.find((m) => m.line === line)?.sources;

  beforeAll(async () => {
    pool = await startPobPool(2);
    xml = await golden(FIXTURE);
    const bases = await readFile(join(install.srcDir, "Data", "Bases", "jewel.lua"), "utf8");
    const base = /itemBases\["([^"]+)"\] = \{\s*type = "Jewel",\s*subType = "Radius",/.exec(
      bases,
    )?.[1];
    const itemsTab = await readFile(join(install.srcDir, "Classes", "ItemsTab.lua"), "utf8");
    const radius = /subType == "Radius" then\s*item\.jewelRadiusLabel = "([^"]+)"/.exec(
      itemsTab,
    )?.[1];
    if (base === undefined || radius === undefined) {
      throw new Error(`radius jewel base or label not found in PoB ${pool.meta.pobVersion}`);
    }
    jewelOf = (lines) =>
      [
        "Rarity: Magic",
        "Astrolabe Test Radius Jewel",
        base,
        `Radius: ${radius}`,
        "LevelReq: 1",
        "Implicits: 0",
        ...lines,
      ].join("\n");
    const modJewel = await readFile(join(install.srcDir, "Data", "ModJewel.lua"), "utf8");
    armourLine = (scale) => jewelModLine(modJewel, "JewelRadiusArmour", scale);
    smallEffectLine = jewelModLine(modJewel, "JewelRadiusSmallNodeEffect");
    grantPrefix = /^(.* also grant )/i.exec(armourLine(1))?.[1] ?? "";
    expect(grantPrefix).not.toBe("");
  });

  afterAll(async () => {
    for (const handle of handles) await pool.request("build.release", { handle });
    await pool.close();
  });

  /** A socket of the fixture where the armour line changes the metric: Small Passives with it in radius. */
  async function socketWithPassivesInRadius(): Promise<{
    slot: string;
    bare: CalcResult;
    one: CalcResult;
  }> {
    const sockets = [...xml.matchAll(/<SocketIdURL name="(Jewel \d+)"/g)].map((m) => m[1] ?? "");
    expect(sockets.length).toBeGreaterThan(0);
    for (const slot of sockets) {
      const bare = await stats(await withJewel(slot, jewelOf([])));
      const one = await stats(await withJewel(slot, jewelOf([armourLine(1)])));
      if (one.stats[METRIC] !== bare.stats[METRIC]) return { slot, bare, one };
    }
    throw new Error(`no socket of ${FIXTURE} changes ${METRIC} with the radius line`);
  }

  it("takes the radius effects PoB calculates and reports none of them as unsupported", async () => {
    const { slot, bare, one } = await socketWithPassivesInRadius();
    const base = bare.stats[METRIC] ?? NaN;
    const once = (one.stats[METRIC] ?? NaN) - base;
    expect(once).toBeGreaterThan(0);
    // PoB adds the line once per Small Passive in radius, as increased armour: twice the value
    // gives twice the gain (PoB rounds the armour to whole numbers).
    const two = await stats(await withJewel(slot, jewelOf([armourLine(2)])));
    expect(Math.abs((two.stats[METRIC] ?? NaN) - base - 2 * once)).toBeLessThanOrEqual(1);
    // Increased effect of Small Passives in radius changes PoB's numbers too.
    const effect = await stats(await withJewel(slot, jewelOf([armourLine(1), smallEffectLine])));
    expect(effect.stats).not.toEqual(one.stats);
    // None of these lines is reported as not calculated, in calc.stats or calc.validate.
    for (const res of [one, two, effect]) {
      const lines = res.unsupportedModSources?.map((m) => m.line) ?? [];
      expect(res.unsupportedModSources).toBeDefined();
      expect(lines.filter((l) => /radius/i.test(l))).toEqual([]);
      for (const m of res.unsupportedModSources ?? []) {
        expect(m.sources).not.toContainEqual({ kind: "item", slot });
      }
    }
    // The radius jewel survives export and reload: the same numbers from the stored build.
    const patched = await withJewel(slot, jewelOf([armourLine(1), smallEffectLine]));
    const exported = await pool.request("build.export", { handle: patched, format: "xml" });
    const reloaded = await pool.request("build.load", { format: "xml", payload: exported.payload });
    handles.push(reloaded.handle);
    expect((await stats(reloaded.handle)).stats).toEqual(effect.stats);
  });

  it("reports a radius line whose granted mod PoB cannot read, with its jewel socket", async () => {
    const { slot, bare } = await socketWithPassivesInRadius();
    const unreadable = `${grantPrefix}${UNREADABLE}`;
    const handle = await withJewel(slot, jewelOf([armourLine(1), unreadable]));
    const res = await stats(handle);
    // PoB parses the outer line and silently adds nothing for the granted part ...
    const known = await stats(await withJewel(slot, jewelOf([armourLine(1)])));
    expect(res.stats).toEqual(known.stats);
    expect(res.stats).not.toEqual(bare.stats);
    // ... so the bridge reports it as not calculated, named by the socket "Jewel <nodeId>".
    expect(res.unsupportedMods).toContain(unreadable);
    expect(sourcesOf(res, unreadable)).toEqual([{ kind: "item", slot }]);
    expect(sourcesOf(res, armourLine(1))).toBeUndefined();
    const validated = await pool.request("calc.validate", { handle });
    expect(validated.ok).toBe(false);
    expect(validated.unsupportedMods).toEqual(res.unsupportedModSources);
    // calc.itemPower: the line as a mod candidate fails instead of giving a zero delta; an item
    // candidate lists it under unsupportedLines.
    const power = await pool.request("calc.itemPower", {
      handle: await withJewel(slot, jewelOf([armourLine(1)])),
      profile: "as-saved",
      metrics: [METRIC],
      slot,
      candidates: [
        { key: "unreadable", kind: "mod", modLine: unreadable },
        { key: "known", kind: "mod", modLine: smallEffectLine },
        { key: "item", kind: "item", itemText: jewelOf([unreadable]) },
      ],
    });
    const [asMod, asKnown, asItem] = power.results;
    expect(asMod).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
    expect(asKnown).toMatchObject({ ok: true });
    expect(asItem).toMatchObject({ ok: true, unsupportedLines: [unreadable] });
  });
});
