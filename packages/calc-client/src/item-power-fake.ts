import { createHash } from "node:crypto";
import {
  parseCalcParams,
  type CalcMethodName,
  type CalcParams,
  type CalcResult,
  type CalcResultOf,
  type ItemPowerCandidate,
} from "@astrolabe/contracts/calc";
import { CalcId, type DataReleaseId } from "@astrolabe/contracts/common";
import type { CalcRequester } from "./item-power.ts";

/** Marker version so fake results can never pass as a real PoB release (same as calc-fake). */
export const ITEM_POWER_FAKE_POB_VERSION = "v0.0.0-calc-fake";

export interface ItemPowerFakeOptions {
  dataReleaseId: DataReleaseId;
  /** Returns an error detail to make one candidate fail (tests of the failure path). */
  failWhen?: (candidate: ItemPowerCandidate, slot: string) => string | undefined;
  now?: () => Date;
}

/**
 * calc-fake for `calc.itemPower`: deterministic fantasy values for logic tests of gear priorities.
 * Stat names start with "fake." so nothing downstream can mistake them for PoB output; the same
 * candidate in the same slot always gives the same deltas. Only `calc.itemPower` is answered.
 */
export class ItemPowerFake implements CalcRequester {
  /** Every request the fake answered, for assertions. */
  readonly requests: CalcParams<"calc.itemPower">[] = [];

  constructor(private readonly options: ItemPowerFakeOptions) {}

  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>> {
    if (method !== "calc.itemPower") {
      return Promise.reject(new Error(`ItemPowerFake answers only calc.itemPower, not ${method}`));
    }
    // a failing answer is a rejected promise, as with the real pool
    return Promise.resolve().then(() => {
      // the same checks as the real pool: the contract's params, then unique candidate keys
      const p = parseCalcParams("calc.itemPower", params);
      const keys = p.candidates.map((c) => c.key);
      const dup = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
      if (dup.length > 0) throw new Error(`Candidate keys must be unique: ${dup.join(", ")}`);
      this.requests.push(p);
      return this.answer(p) as CalcResultOf<M>;
    });
  }

  private answer(p: CalcParams<"calc.itemPower">): CalcResultOf<"calc.itemPower"> {
    const base = this.baseResult(p);
    const missing = p.metrics.filter((m) => !Object.hasOwn(base.stats, m));
    if (missing.length > 0) {
      throw new Error(`Metrics missing in the fake base: ${missing.join(", ")}`);
    }
    const results = p.candidates.map((c): CalcResultOf<"calc.itemPower">["results"][number] => {
      const failure = this.options.failWhen?.(c, p.slot);
      if (failure !== undefined) {
        return { key: c.key, ok: false, error: { kind: "calc_failed", detail: failure } };
      }
      const text = c.kind === "mod" ? c.modLine : c.itemText;
      const hash = sha(`${p.slot}\n${c.kind}\n${text}`);
      const seed = Number.parseInt(hash.slice(0, 8), 16);
      const fantasy: Record<string, number> = {
        "fake.alpha": seed % 1000,
        "fake.beta": (seed >>> 10) % 1000,
      };
      return {
        key: c.key,
        ok: true,
        calcId: CalcId.parse(`fake-${hash.slice(0, 16)}-${p.profile}`),
        deltas: Object.fromEntries(p.metrics.map((m) => [m, fantasyValue(fantasy, m)])),
        itemText: c.kind === "mod" ? `Fake item\n${c.modLine}` : c.itemText,
        unsupportedLines: [],
      };
    });
    return { base, results };
  }

  private baseResult(p: CalcParams<"calc.itemPower">): CalcResult {
    const inputHash = sha(`${p.handle}\n${JSON.stringify(p.overrides ?? {})}`);
    return {
      calcId: CalcId.parse(`fake-${inputHash.slice(0, 16)}-${p.profile}`),
      pobVersion: ITEM_POWER_FAKE_POB_VERSION,
      dataReleaseId: this.options.dataReleaseId,
      calcProfile: p.profile,
      inputHash,
      computedAt: (this.options.now?.() ?? new Date()).toISOString(),
      ...(p.overrides === undefined || Object.keys(p.overrides).length === 0
        ? {}
        : { overrides: p.overrides }),
      stats: { "fake.alpha": 500, "fake.beta": 500 },
      warnings: [],
      unsupportedMods: [],
    };
  }
}

/** The base check guarantees the metric; a missing one is a bug, never a stand-in zero. */
function fantasyValue(values: Readonly<Record<string, number>>, metric: string): number {
  const value = values[metric];
  if (value === undefined) throw new Error(`ItemPowerFake has no value for ${metric}`);
  return value;
}

function sha(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}
