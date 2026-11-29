import type {
  CalcMethodName,
  CalcParams,
  CalcResult,
  CalcResultOf,
  ItemPowerCandidate,
} from "@astrolabe/contracts/calc";

/** What the item-power helpers need from the calc service (`CalcPool` from apps/calc fits). */
export interface CalcRequester {
  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>>;
}

export type ItemPowerRequest = CalcParams<"calc.itemPower">;

type RawEntry = CalcResultOf<"calc.itemPower">["results"][number];

/** One candidate's answer, with the candidate it belongs to. */
export type ItemPowerEntry = RawEntry & { candidate: ItemPowerCandidate };
export type ItemPowerSuccess = Extract<ItemPowerEntry, { ok: true }>;
export type ItemPowerFailure = Extract<ItemPowerEntry, { ok: false }>;

export interface ItemPowerReport {
  /** The full calculation of the current build the deltas are measured against. */
  base: CalcResult;
  /** One entry per candidate, in the order of the request. */
  entries: ItemPowerEntry[];
}

/** The calc service answered something that does not belong to the request; never patched up. */
export class ItemPowerError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ItemPowerError";
  }
}

/**
 * Measures mod lines or items in one slot with `calc.itemPower` and pairs every answer with its
 * candidate. Failed candidates stay in the report as failures; an answer that does not match the
 * candidates (count, order, keys, a metric missing in a success) throws `ItemPowerError`.
 */
export async function measureItemPower(
  calc: CalcRequester,
  request: ItemPowerRequest,
): Promise<ItemPowerReport> {
  const result = await calc.request("calc.itemPower", request);
  if (result.results.length !== request.candidates.length) {
    throw new ItemPowerError(
      `calc.itemPower answered ${String(result.results.length)} results for ${String(request.candidates.length)} candidates`,
    );
  }
  const entries = result.results.map((entry, i): ItemPowerEntry => {
    const candidate = request.candidates[i] as ItemPowerCandidate;
    if (entry.key !== candidate.key) {
      throw new ItemPowerError(
        `calc.itemPower result ${String(i)} is for "${entry.key}", not "${candidate.key}"`,
      );
    }
    if (entry.ok) {
      const missing = request.metrics.filter((m) => !Object.hasOwn(entry.deltas, m));
      if (missing.length > 0) {
        throw new ItemPowerError(
          `calc.itemPower result "${entry.key}" lacks metrics: ${missing.join(", ")}`,
        );
      }
    }
    return { ...entry, candidate };
  });
  return { base: result.base, entries };
}

export interface ItemPowerRanking {
  /** Successful candidates, largest delta of the metric first; ties keep the request order. */
  ranked: ItemPowerSuccess[];
  /** Candidates PoB could not value; they are not ranked anywhere, not even last. */
  failed: ItemPowerFailure[];
}

/**
 * Orders the measured candidates by their delta in one metric (a gear priority). Only numbers
 * from the report are compared; nothing is computed beyond the order.
 */
export function rankItemPower(report: ItemPowerReport, metric: string): ItemPowerRanking {
  const ranked: ItemPowerSuccess[] = [];
  const failed: ItemPowerFailure[] = [];
  for (const entry of report.entries) {
    if (!entry.ok) {
      failed.push(entry);
      continue;
    }
    if (!Object.hasOwn(entry.deltas, metric)) {
      throw new ItemPowerError(`Metric "${metric}" was not measured for "${entry.key}"`);
    }
    ranked.push(entry);
  }
  const delta = (e: ItemPowerSuccess): number => e.deltas[metric] as number;
  // Array.prototype.sort is stable, so equal deltas keep the request order.
  ranked.sort((a, b) => delta(b) - delta(a));
  return { ranked, failed };
}
