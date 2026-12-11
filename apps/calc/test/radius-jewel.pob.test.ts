import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BuildHandle, CalcResult } from "@astrolabe/contracts";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, install, startPobPool } from "./pob-setup.ts";

/*
 * Radius jewels against the real, pinned PoB: jewels whose mods act on the passives in their
 * radius. Every game fact is read at run time from PoB's own files of the pinned version, never
 * written from memory:
 * - the jewel base: the first base with `subType = "Radius"` in src/Data/Bases/jewel.lua;
 * - its radius: the label PoB's own item crafting gives a new radius jewel
 *   (src/Classes/ItemsTab.lua, `item.jewelRadiusLabel`);
 * - the mod lines: the trade texts of the mod ids RADIUS_MOD and SMALL_EFFECT_MOD in
 *   src/Data/ModJewel.lua;
 * - for the data-driven check, every "... Passive Skills in Radius also grant ..." line of PoB's
 *   mod tables and uniques with the result of PoB's own jewel function for it
 *   (test/fixtures/radius-grant-lines.lua).
 * The values are test inputs, not game values; every expected number is a PoB result of a
 * separate state.
 */

const execFileAsync = promisify(execFile);
const FIXTURE = "pobb-ljOBlCON5WGB";
/** ModJewel.lua id of the "also grant" mod the stat checks use. */
const RADIUS_MOD = "JewelRadiusArmour";
/** ModJewel.lua id of the mod for increased effect of the Small Passives in radius. */
const SMALL_EFFECT_MOD = "JewelRadiusSmallNodeEffect";
/** PoB's calc.stats output key compared for RADIUS_MOD; the socket is chosen where it changes. */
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

// The script and one calc.validate per batch of lines; slow Windows runners need the headroom.
const DATA_TEST_TIMEOUT_MS = 300_000;

describe.skipIf(!havePob)("radius jewels with headless Path of Building", () => {
  let pool: CalcPool;
  let xml: string;
  let jewelOf: (lines: string[]) => string;
  let radiusLine: (scale: number) => string;
  let smallEffectLine: string;
  /** The radius "also grant" prefix of RADIUS_MOD's line, as PoB's data writes it. */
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
    const base =
      /itemBases\["([^"]+)"\] = \{\s*(?:name = "([^"]+)",\s*)?type = "Jewel",\s*subType = "Radius",/
        .exec(bases)
        ?.slice(1)
        .filter(Boolean)
        .pop();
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
    radiusLine = (scale) => jewelModLine(modJewel, RADIUS_MOD, scale);
    smallEffectLine = jewelModLine(modJewel, SMALL_EFFECT_MOD);
    grantPrefix = /^(.* also grant )/i.exec(radiusLine(1))?.[1] ?? "";
    expect(grantPrefix).not.toBe("");
  });

  afterAll(async () => {
    for (const handle of handles) await pool.request("build.release", { handle });
    await pool.close();
  });

  /** A socket of the fixture where the RADIUS_MOD line changes METRIC, i.e. PoB applies it to passives in radius. */
  async function socketWithPassivesInRadius(): Promise<{
    slot: string;
    bare: CalcResult;
    one: CalcResult;
  }> {
    const sockets = [...xml.matchAll(/<SocketIdURL name="(Jewel \d+)"/g)].map((m) => m[1] ?? "");
    expect(sockets.length).toBeGreaterThan(0);
    for (const slot of sockets) {
      const bare = await stats(await withJewel(slot, jewelOf([])));
      const one = await stats(await withJewel(slot, jewelOf([radiusLine(1)])));
      if (one.stats[METRIC] !== bare.stats[METRIC]) return { slot, bare, one };
    }
    throw new Error(`no socket of ${FIXTURE} changes ${METRIC} with the radius line`);
  }

  it("takes the radius effects PoB calculates and reports none of them as unsupported", async () => {
    const { slot, bare, one } = await socketWithPassivesInRadius();
    const base = bare.stats[METRIC] ?? NaN;
    const once = (one.stats[METRIC] ?? NaN) - base;
    expect(once).toBeGreaterThan(0);
    // The bridge passes PoB's per-passive sum through: twice the value gives twice PoB's gain
    // (±1 for PoB rounding the output to whole numbers).
    const twoHandle = await withJewel(slot, jewelOf([radiusLine(2)]));
    const two = await stats(twoHandle);
    expect(Math.abs((two.stats[METRIC] ?? NaN) - base - 2 * once)).toBeLessThanOrEqual(1);
    // The SMALL_EFFECT_MOD line changes PoB's numbers too.
    const effectHandle = await withJewel(slot, jewelOf([radiusLine(1), smallEffectLine]));
    const effect = await stats(effectHandle);
    expect(effect.stats).not.toEqual(one.stats);
    // None of these lines is reported as not calculated: nothing names the jewel's socket, in
    // calc.stats or in calc.validate.
    for (const res of [one, two, effect]) {
      const lines = res.unsupportedModSources?.map((m) => m.line) ?? [];
      expect(res.unsupportedModSources).toBeDefined();
      expect(lines.filter((l) => /radius/i.test(l))).toEqual([]);
      for (const m of res.unsupportedModSources ?? []) {
        expect(m.sources).not.toContainEqual({ kind: "item", slot });
      }
    }
    for (const handle of [twoHandle, effectHandle]) {
      const validated = await pool.request("calc.validate", { handle });
      const named = validated.unsupportedMods.filter((m) =>
        m.sources.some((s) => s.kind === "item" && s.slot === slot),
      );
      expect(named).toEqual([]);
    }
    // The radius jewel survives export and reload: the same numbers from the stored build.
    const patched = await withJewel(slot, jewelOf([radiusLine(1), smallEffectLine]));
    const exported = await pool.request("build.export", { handle: patched, format: "xml" });
    const reloaded = await pool.request("build.load", { format: "xml", payload: exported.payload });
    handles.push(reloaded.handle);
    expect((await stats(reloaded.handle)).stats).toEqual(effect.stats);
  });

  it("reports a radius line whose granted mod PoB cannot read, with its jewel socket", async () => {
    const { slot, bare } = await socketWithPassivesInRadius();
    const unreadable = `${grantPrefix}${UNREADABLE}`;
    const handle = await withJewel(slot, jewelOf([radiusLine(1), unreadable]));
    const res = await stats(handle);
    // PoB parses the outer line and silently adds nothing for the granted part ...
    const known = await stats(await withJewel(slot, jewelOf([radiusLine(1)])));
    expect(res.stats).toEqual(known.stats);
    expect(res.stats).not.toEqual(bare.stats);
    // ... so the bridge reports it as not calculated, named by the socket "Jewel <nodeId>".
    expect(res.unsupportedMods).toContain(unreadable);
    expect(sourcesOf(res, unreadable)).toEqual([{ kind: "item", slot }]);
    expect(sourcesOf(res, radiusLine(1))).toBeUndefined();
    const validated = await pool.request("calc.validate", { handle });
    expect(validated.ok).toBe(false);
    expect(validated.unsupportedMods).toEqual(res.unsupportedModSources);
    // calc.itemPower: the line as a mod candidate fails instead of giving a zero delta; an item
    // candidate lists it under unsupportedLines.
    const power = await pool.request("calc.itemPower", {
      handle: await withJewel(slot, jewelOf([radiusLine(1)])),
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

  it(
    "reports exactly the radius lines of PoB's data that PoB's jewel function drops",
    async () => {
      const truth = await radiusGrantLines();
      expect(truth.length).toBeGreaterThan(0);
      // At least one line of the pinned data is dropped by PoB, otherwise the check proves nothing.
      expect(truth.some((t) => !t.calculated)).toBe(true);
      const { slot } = await socketWithPassivesInRadius();
      const reported = new Set<string>();
      for (const chunk of chunksOf(truth.map((t) => t.line))) {
        const validated = await pool.request("calc.validate", {
          handle: await withJewel(slot, jewelOf(chunk)),
        });
        for (const m of validated.unsupportedMods) {
          if (m.sources.some((s) => s.kind === "item" && s.slot === slot)) reported.add(m.line);
        }
      }
      const mismatches = truth.filter((t) => reported.has(t.line) === t.calculated);
      expect(mismatches).toEqual([]);
    },
    DATA_TEST_TIMEOUT_MS,
  );
});

/** Radius jewel lines per item, so each jewel stays well below the contract's item text limit. */
const LINES_PER_JEWEL = 60;

function chunksOf(lines: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_JEWEL)
    out.push(lines.slice(i, i + LINES_PER_JEWEL));
  return out;
}

const TRUTH_MARKER = "@@RADIUS_LINES@@";
const TRUTH_TIMEOUT_MS = 120_000;
const RadiusGrantLines = z.array(z.object({ line: z.string().min(1), calculated: z.boolean() }));

/** Every radius "also grant" line of PoB's data with PoB's own verdict (fixtures/radius-grant-lines.lua). */
async function radiusGrantLines(): Promise<z.infer<typeof RadiusGrantLines>> {
  const script = fileURLToPath(new URL("./fixtures/radius-grant-lines.lua", import.meta.url));
  const env = { ...process.env };
  if (install.cpath) env.LUA_CPATH = `${install.cpath};${env.LUA_CPATH ?? ";;"}`;
  const { stdout } = await execFileAsync(install.luajit, [script], {
    cwd: install.srcDir,
    env,
    timeout: TRUTH_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const line = stdout.split("\n").find((l) => l.startsWith(TRUTH_MARKER));
  if (line === undefined) throw new Error("radius-grant-lines.lua printed no result");
  return RadiusGrantLines.parse(JSON.parse(line.slice(TRUTH_MARKER.length)));
}
