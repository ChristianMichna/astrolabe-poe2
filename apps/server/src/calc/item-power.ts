import { createHash } from "node:crypto";
import {
  ItemPowerFake,
  measureItemPower,
  type CalcRequester,
  type ItemTextRenderer,
} from "@astrolabe/calc-client";
import type { BuildState } from "@astrolabe/contracts/build";
import { BuildHandle } from "@astrolabe/contracts/calc";
import type { DataReleaseId } from "@astrolabe/contracts/common";
import type {
  ItemPowerPort,
  ItemPowerRequest,
  ItemPowerScreen,
  ItemPowerScreenEntry,
} from "@astrolabe/agents";
import { stableJson } from "./calc-fake.js";

export interface ItemPowerServiceOptions {
  /** The calc service answering `calc.itemPower` (the PoB pool, or `ItemPowerFake`). */
  requester: CalcRequester;
  /** Runs `fn` with a handle of exactly `state` and releases it (`PobCalc.withBuild`). */
  withBuild: <T>(state: BuildState, fn: (handle: BuildHandle) => Promise<T>) => Promise<T>;
  /** Item specs as PoB item text for the slot; throws when an item cannot be expressed. */
  renderItem: ItemTextRenderer;
}

/**
 * The S7 item-power screen (`ItemPowerPort`) on `calc.itemPower`: renders the candidate items,
 * loads the build once and measures all candidates of the slot in one request. A failed
 * candidate stays a failure with PoB's reason; a wrong answer (`ItemPowerError`), a render error
 * or a failed request throws, so the stage reports it per slot instead of a zero delta.
 */
export class ItemPowerService implements ItemPowerPort {
  constructor(private readonly options: ItemPowerServiceOptions) {}

  async screen(input: ItemPowerRequest): Promise<ItemPowerScreen> {
    const candidates = input.candidates.map((c) => ({
      key: c.key,
      kind: "item" as const,
      itemText: this.options.renderItem(c.item, input.slot),
    }));
    return this.options.withBuild(input.state, async (handle) => {
      const report = await measureItemPower(this.options.requester, {
        handle,
        profile: input.profile,
        ...(input.overrides === undefined || Object.keys(input.overrides).length === 0
          ? {}
          : { overrides: input.overrides }),
        metrics: [...input.metrics],
        slot: input.slot,
        candidates,
      });
      return {
        baseStats: report.base.stats,
        entries: report.entries.map((e): ItemPowerScreenEntry => {
          if (e.ok) {
            return { key: e.key, ok: true, deltas: e.deltas, unsupportedLines: e.unsupportedLines };
          }
          const { kind, detail } = e.error;
          return {
            key: e.key,
            ok: false,
            error: detail === undefined ? { kind } : { kind, detail },
          };
        }),
      };
    });
  }
}

/**
 * The screen for the calc-fake engine: `ItemPowerFake` with a handle named after the state and
 * the item spec as its "item text". Fantasy values only (stat names start with "fake."), for
 * logic tests and the PoC loop.
 */
export function fakeItemPower(dataReleaseId: DataReleaseId): ItemPowerService {
  return new ItemPowerService({
    requester: new ItemPowerFake({ dataReleaseId }),
    withBuild: (state, fn) =>
      fn(
        BuildHandle.parse(
          `fake-${createHash("sha256").update(stableJson(state)).digest("hex").slice(0, 16)}`,
        ),
      ),
    renderItem: (item) => stableJson(item),
  });
}
