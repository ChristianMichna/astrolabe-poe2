import type { BuildHandle, CalcResult, PatchOp } from "@astrolabe/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, readBuild, startPobPool } from "./pob-setup.ts";

/*
 * calc.itemPower against the real PoB. Slots, item texts and mod lines are read from the golden
 * build file, never written from memory; the expected deltas are PoB results of separate states
 * (with and without the line or item), not hand-written numbers.
 */

const FIXTURE = "pr2-synthetic-fixture";
const METRICS = ["Life", "CombinedDPS", "FireResist"];

/** PoB item text split into the lines up to the explicit mods and the explicit mod lines. */
function splitExplicits(itemText: string): { head: string[]; explicits: string[] } {
  const lines = itemText.split("\n").map((l) => l.trim());
  const at = lines.findIndex((l) => l.startsWith("Implicits:"));
  const implicits = Number(lines[at]?.slice("Implicits:".length));
  if (at < 0 || !Number.isInteger(implicits)) throw new Error("item text without Implicits line");
  const first = at + 1 + implicits;
  return { head: lines.slice(0, first), explicits: lines.slice(first).filter((l) => l !== "") };
}

describe.skipIf(!havePob)("calc.itemPower with a real build", () => {
  let pool: CalcPool;
  let base: BuildHandle;
  /** An equipped slot with at least one explicit mod line, read from the fixture. */
  let slot: {
    name: string;
    itemText: string;
    line: string;
    withoutLine: string;
    /** The item without any explicit mod line. */
    bare: string;
  };
  /** Empty slots of the fixture; which of them take an item is PoB's decision. */
  let emptySlots: string[];

  const stats = (handle: BuildHandle): Promise<CalcResult> =>
    pool.request("calc.stats", { handle, profile: "as-saved" });
  const patch = async (ops: PatchOp[]): Promise<BuildHandle> =>
    (await pool.request("build.applyPatch", { handle: base, ops })).handle;

  beforeAll(async () => {
    pool = await startPobPool(2);
    const xml = await golden(FIXTURE);
    const equipped = readBuild(xml).slots.find(
      (s) => splitExplicits(s.itemText).explicits.length > 0,
    );
    if (!equipped) throw new Error("fixture has no equipped item with explicit mods");
    const { head, explicits } = splitExplicits(equipped.itemText);
    const line = explicits[0] ?? "";
    slot = {
      name: equipped.name,
      itemText: equipped.itemText,
      line,
      withoutLine: [...head, ...explicits.slice(1)].join("\n"),
      bare: head.join("\n"),
    };
    emptySlots = [...xml.matchAll(/<Slot itemId="0"[^>]*name="([^"]+)"/g)].flatMap((m) =>
      m[1] ? [m[1]] : [],
    );
    base = (await pool.request("build.load", { format: "xml", payload: xml })).handle;
  });

  afterAll(async () => {
    await pool.close();
  });

  it("values a mod line in its slot like a separate state with and without the line", async () => {
    const without = await patch([{ op: "setItem", slot: slot.name, itemText: slot.withoutLine }]);
    const power = await pool.request("calc.itemPower", {
      handle: without,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [{ key: "line", kind: "mod", modLine: slot.line }],
    });
    const [entry] = power.results;
    if (!entry?.ok) throw new Error(`candidate failed: ${JSON.stringify(entry)}`);
    const before = await stats(without);
    const withLine = await stats(base);
    expect(power.base.stats).toEqual(before.stats);
    for (const m of METRICS) {
      expect(entry.deltas[m], m).toBe((withLine.stats[m] ?? NaN) - (before.stats[m] ?? NaN));
    }
    // the line changes something, so the test does not pass on a zero delta
    expect(Object.values(entry.deltas).some((d) => d !== 0)).toBe(true);
    expect(entry.unsupportedLines).toEqual([]);
    expect(entry.itemText).toContain(slot.line.replace(/^(\{[^}]*\})+/, ""));
    expect(entry.calcId).toMatch(/^calc-/);
  });

  it("values a whole item against the current one and fails single candidates", async () => {
    const removed = await patch([{ op: "removeItem", slot: slot.name }]);
    const power = await pool.request("calc.itemPower", {
      handle: removed,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [
        { key: "mod-on-empty", kind: "mod", modLine: slot.line },
        { key: "item", kind: "item", itemText: slot.itemText },
        { key: "not-an-item", kind: "item", itemText: "Fixture text that is no item" },
      ],
    });
    expect(power.results.map((r) => r.key)).toEqual(["mod-on-empty", "item", "not-an-item"]);
    const [onEmpty, item, notItem] = power.results;
    expect(onEmpty).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
    expect(notItem).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
    if (!item?.ok) throw new Error(`candidate failed: ${JSON.stringify(item)}`);
    const before = await stats(removed);
    const equipped = await stats(base);
    for (const m of METRICS) {
      expect(item.deltas[m], m).toBe((equipped.stats[m] ?? NaN) - (before.stats[m] ?? NaN));
    }
  });

  it("fails a mod line PoB does not calculate instead of giving it a zero delta", async () => {
    const power = await pool.request("calc.itemPower", {
      handle: base,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [
        { key: "unknown", kind: "mod", modLine: "Fixture line Path of Building cannot read" },
        { key: "known", kind: "mod", modLine: slot.line },
      ],
    });
    expect(power.results[0]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
    expect(power.results[1]).toMatchObject({ ok: true });
    // temporary candidate states are released
    expect(pool.status().builds).toBeLessThanOrEqual(3);
  });

  it("fails a mod line whose variant tag does not apply to the item", async () => {
    // an invented variant number the fixture item does not have
    const power = await pool.request("calc.itemPower", {
      handle: base,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [{ key: "other-variant", kind: "mod", modLine: `{variant:99}${slot.line}` }],
    });
    expect(power.results[0]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
  });

  it("fails an unreadable line on an item without explicit mods as not calculated", async () => {
    const bare = await patch([{ op: "setItem", slot: slot.name, itemText: slot.bare }]);
    const power = await pool.request("calc.itemPower", {
      handle: bare,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [
        { key: "unknown", kind: "mod", modLine: "Fixture line Path of Building cannot read" },
        { key: "known", kind: "mod", modLine: slot.line },
      ],
    });
    expect(power.results[0]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
    expect(power.results[1]).toMatchObject({ ok: true });
  });

  it("fails a line PoB merges into the unreadable line before it as not calculated", async () => {
    // The fixture's mod line split in two: alone, neither half is a mod PoB reads; PoB's item
    // parser joins an unreadable line with the next one, so the added second half disappears.
    const words = slot.line.replace(/^(\{[^}]*\})+/, "").split(" ");
    const cut = Math.ceil(words.length / 2);
    const first = words.slice(0, cut).join(" ");
    const second = words.slice(cut).join(" ");
    expect(second).not.toBe("");
    const halved = await patch([
      { op: "setItem", slot: slot.name, itemText: `${slot.withoutLine}\n${first}` },
    ]);
    const power = await pool.request("calc.itemPower", {
      handle: halved,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [{ key: "second-half", kind: "mod", modLine: second }],
    });
    expect(power.results[0]).toMatchObject({ ok: false, error: { kind: "calc_failed" } });
  });

  it("reports the unsupported lines of an item candidate and refuses an item for the wrong slot", async () => {
    const power = await pool.request("calc.itemPower", {
      handle: base,
      profile: "as-saved",
      metrics: METRICS,
      slot: slot.name,
      candidates: [
        {
          key: "with-unknown",
          kind: "item",
          itemText: `${slot.itemText}\nFixture line Path of Building cannot read`,
        },
      ],
    });
    const [entry] = power.results;
    if (!entry?.ok) throw new Error(`candidate failed: ${JSON.stringify(entry)}`);
    expect(entry.unsupportedLines).toEqual(["Fixture line Path of Building cannot read"]);
    // a slot PoB's own setItem refuses the item for must fail the candidate the same way
    let refused: string | undefined;
    for (const name of emptySlots) {
      const r = await pool
        .request("build.applyPatch", {
          handle: base,
          ops: [{ op: "setItem", slot: name, itemText: slot.itemText }],
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      if (r !== undefined) {
        expect(r).toMatchObject({ kind: "invalid_params" });
        refused = name;
        break;
      }
    }
    if (refused === undefined) throw new Error("no empty slot of the fixture refuses the item");
    const wrongSlot = await pool.request("calc.itemPower", {
      handle: base,
      profile: "as-saved",
      metrics: METRICS,
      slot: refused,
      candidates: [{ key: "elsewhere", kind: "item", itemText: slot.itemText }],
    });
    expect(wrongSlot.results[0]).toMatchObject({ ok: false, error: { kind: "invalid_params" } });
  });

  it("rejects an unknown slot and a metric the base does not have", async () => {
    const candidates = [{ key: "line", kind: "mod" as const, modLine: slot.line }];
    await expect(
      pool.request("calc.itemPower", {
        handle: base,
        profile: "as-saved",
        metrics: METRICS,
        slot: "Fixture slot that does not exist",
        candidates,
      }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
    await expect(
      pool.request("calc.itemPower", {
        handle: base,
        profile: "as-saved",
        metrics: ["FixtureMetricPoBDoesNotHave"],
        slot: slot.name,
        candidates,
      }),
    ).rejects.toMatchObject({ kind: "invalid_params" });
  });
});
