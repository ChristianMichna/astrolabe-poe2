import { measureItemPower, type CalcRequester } from "@astrolabe/calc-client";
import type {
  BuildHandle,
  CalcResult,
  PobItemCheckSlot,
  PobItemCheckView,
} from "@astrolabe/contracts/calc";
import type { BaseItem, ItemSlot } from "@astrolabe/contracts/catalog";
import { ForgeError } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { CatalogPort } from "../ports/catalog.js";
import {
  REVIEW_DELTA_FORMULA,
  REVIEW_FORMULA_VERSION,
  REVIEW_GAIN_FORMULA,
  effectOf,
  measurementOf,
  messageOf,
  pobSource,
  slotsFor,
  weightsKey,
} from "./upgrades.js";
import type { UpgradeReviewConfig } from "./upgrade-config.js";

/*
 * One item copied in the game (Ctrl+C) against an imported build (F-29). The game's item text
 * names the base in its first block; the catalog maps the base to the slots of the release. PoB
 * reads the text itself: the item is put into each slot it fits and the build is calculated in
 * full, so every delta is a difference of two PoB calculations. Nothing here knows an item
 * class or a slot by name.
 */

export interface ItemCheckDeps {
  calc: CalcRequester;
  catalog: CatalogPort;
  config: UpgradeReviewConfig;
  logger: Logger;
}

/** The item as the game writes it: a header block (class, rarity, name, base) and the rest. */
export interface ReadItem {
  name: string;
  baseName: string;
  base: BaseItem;
}

const BLOCK_SEPARATOR = /^-{4,}$/;
const NOT_AN_ITEM = "That is not an item as the game copies it (Ctrl+C over an item).";

/** The header lines of the game's item text: the first block without the "Item Class" line. */
function headerOf(itemText: string): string[] {
  const header: string[] = [];
  for (const raw of itemText.split(/\r?\n/)) {
    const line = raw.trim();
    if (BLOCK_SEPARATOR.test(line)) break;
    if (line === "" || /^Item Class:/i.test(line)) continue;
    header.push(line);
  }
  return header;
}

/** Name and catalog base of the pasted item, or why it cannot be told. */
export function readItem(itemText: string, catalog: CatalogPort): ReadItem {
  const header = headerOf(itemText);
  const rarity = /^Rarity:\s*(\w+)/i.exec(header[0] ?? "")?.[1]?.toUpperCase();
  if (rarity === undefined) throw new ForgeError("invalid_request", NOT_AN_ITEM);
  const byName = new Map<string, BaseItem>();
  const ambiguous = new Set<string>();
  for (const entry of catalog.list("baseItem")) {
    const base = entry.entity as BaseItem;
    const known = byName.get(base.name);
    if (known !== undefined && known.id !== base.id) ambiguous.add(base.name);
    byName.set(base.name, base);
  }
  for (const name of ambiguous) byName.delete(name);
  const name = header[1] ?? "";
  let baseName: string | undefined;
  if (rarity === "RARE" || rarity === "UNIQUE") baseName = header[2];
  else if (rarity === "NORMAL") baseName = header[1];
  else if (rarity === "MAGIC") {
    // The longest base name inside the magic name; a shorter one may be part of it.
    for (const candidate of byName.keys()) {
      if (
        name.includes(candidate) &&
        (baseName === undefined || candidate.length > baseName.length)
      ) {
        baseName = candidate;
      }
    }
  }
  if (name === "" || baseName === undefined || baseName === "") {
    throw new ForgeError("invalid_request", NOT_AN_ITEM);
  }
  const base = byName.get(baseName);
  if (base === undefined) {
    throw new ForgeError(
      "invalid_request",
      `The base "${baseName}" is not in data release ${catalog.dataReleaseId} (or is not unique by name), so its slot cannot be told.`,
    );
  }
  return { name, baseName, base };
}

/**
 * The pasted item in every slot of the release it fits, measured against the build. A slot PoB
 * cannot calculate stays in the view with its reason. An item that is no item, a base the release
 * does not know or a build PoB cannot load fails the whole check.
 */
export async function checkItem(
  deps: ItemCheckDeps,
  code: string,
  itemText: string,
  signal?: AbortSignal,
): Promise<PobItemCheckView> {
  const { calc, catalog, config } = deps;
  const item = readItem(itemText, catalog);
  const releaseSlots = [...(catalog.release?.itemSlots?.slots ?? [])]
    .filter((s: ItemSlot) => s.optional !== true)
    .sort((a, b) => a.order - b.order);
  const slots = slotsFor(item.base, releaseSlots);
  if (slots.length === 0) {
    throw new ForgeError(
      "invalid_request",
      `${item.baseName} does not fit a gear slot of data release ${catalog.dataReleaseId}.`,
    );
  }
  const profile = config.calcProfile;
  const release = async (handle: BuildHandle): Promise<void> => {
    try {
      await calc.request("build.release", { handle });
    } catch (error) {
      deps.logger.warn("item check: build handle not released", {
        handle,
        cause: messageOf(error),
      });
    }
  };
  signal?.throwIfAborted();
  const loaded = await calc.request("build.load", { format: "code", payload: code });
  try {
    const base = await calc.request("calc.stats", { handle: loaded.handle, profile });
    const missing = Object.keys(config.weights).filter((m) => base.stats[m] === undefined);
    if (missing.length > 0) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building did not report ${missing.join(", ")} for this build, so the item cannot be weighed.`,
      );
    }
    const guards = config.guards.filter((g) => base.stats[g.stat] !== undefined);
    const metrics = [...new Set([...Object.keys(config.weights), ...guards.map((g) => g.stat)])];
    const measured: PobItemCheckSlot[] = [];
    for (const slot of slots) {
      signal?.throwIfAborted();
      measured.push(
        await measureSlot(
          calc,
          release,
          loaded.handle,
          slot.id,
          itemText,
          base,
          metrics,
          guards,
          config,
        ),
      );
    }
    return {
      pobVersion: base.pobVersion,
      dataReleaseId: base.dataReleaseId,
      calcProfile: base.calcProfile,
      weights: config.weights,
      guards,
      base: measurementOf(base, metrics),
      item: { name: item.name, base: item.baseName },
      slots: measured,
    };
  } finally {
    await release(loaded.handle);
  }
}

async function measureSlot(
  calc: CalcRequester,
  release: (handle: BuildHandle) => Promise<void>,
  handle: BuildHandle,
  slot: string,
  itemText: string,
  base: CalcResult,
  metrics: readonly string[],
  guards: UpgradeReviewConfig["guards"],
  config: UpgradeReviewConfig,
): Promise<PobItemCheckSlot> {
  const failed = (code: string, message: string): PobItemCheckSlot => {
    const status = { status: "failed" as const, error: { code, message } };
    return {
      slot,
      deltas: status,
      gain: status,
      unsupportedLines: [],
      notAnUpgrade: false,
      fixes: [],
      opens: [],
    };
  };
  let after: CalcResult;
  let unsupported: string[];
  try {
    // PoB's own reading of the item first: it names the lines the calculation leaves out.
    const screen = await measureItemPower(calc, {
      handle,
      profile: config.calcProfile,
      metrics: [...metrics],
      slot,
      candidates: [{ key: "pasted", kind: "item", itemText }],
    });
    const entry = screen.entries[0];
    if (entry === undefined || !entry.ok) {
      return failed(
        entry === undefined ? "calc_failed" : entry.error.kind,
        entry?.ok === false
          ? (entry.error.detail ?? "Path of Building could not read the item in this slot.")
          : "Path of Building gave no answer for the item.",
      );
    }
    unsupported = [...entry.unsupportedLines];
    const patched = await calc.request("build.applyPatch", {
      handle,
      ops: [{ op: "setItem", slot, itemText: entry.itemText }],
    });
    try {
      if (patched.warnings.length > 0) {
        throw new Error(
          `Path of Building did not apply the item as given: ${patched.warnings.join("; ")}`,
        );
      }
      after = await calc.request("calc.stats", {
        handle: patched.handle,
        profile: config.calcProfile,
      });
    } finally {
      await release(patched.handle);
    }
  } catch (error) {
    return failed("calc_failed", messageOf(error));
  }
  const deltas: Record<string, number> = {};
  for (const m of metrics) {
    const a = after.stats[m];
    const b = base.stats[m];
    if (a === undefined || b === undefined) {
      return failed("metric_missing", `Path of Building did not report ${m} with this item.`);
    }
    deltas[m] = a - b;
  }
  const inputs = [pobSource(base), pobSource(after)];
  const effect = effectOf(config, guards, base.stats, deltas);
  const measuredDeltas = {
    status: "ok" as const,
    value: deltas,
    source: {
      kind: "derived" as const,
      formula: REVIEW_DELTA_FORMULA,
      formulaVersion: REVIEW_FORMULA_VERSION,
      inputs,
    },
  };
  if (!("value" in effect.gain)) {
    return {
      slot,
      deltas: measuredDeltas,
      unsupportedLines: unsupported,
      gain: {
        status: "uncalibrated",
        reason: `The weighted gain is incomplete: ${effect.gain.reason}.`,
      },
      notAnUpgrade: false,
      fixes: effect.fixes,
      opens: effect.opens,
    };
  }
  const gain = effect.gain.value;
  return {
    slot,
    deltas: measuredDeltas,
    unsupportedLines: unsupported,
    gain: {
      status: "ok",
      value: gain,
      source: {
        kind: "derived",
        formula: REVIEW_GAIN_FORMULA,
        formulaVersion: `${REVIEW_FORMULA_VERSION}:${weightsKey(config.weights)}`,
        inputs,
      },
    },
    notAnUpgrade: gain <= 0,
    fixes: effect.fixes,
    opens: effect.opens,
  };
}
