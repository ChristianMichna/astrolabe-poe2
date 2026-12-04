import { z } from "zod";
import { EconomyTools } from "@astrolabe/contracts/economy";
import type { BaseItemId, UniqueItemId } from "@astrolabe/contracts/common";
import { loadCatalogEntry } from "./catalog";
import { ApiError } from "./client";
import { UNREACHABLE } from "./pob-upgrades";

/*
 * Market price of one unique item (F-14) from the local server: POST /api/economy/price answers
 * like the economy.price tool. The answer is checked against the contract; a failed or missing
 * price stays visible as such, never as 0.
 */

type PriceAnswer = z.infer<(typeof EconomyTools)["economy.price"]["output"]>;

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

/** A unique's price with the name of the currency it is given in. */
export interface UniquePrice {
  readonly answer: PriceAnswer;
  /** Name of the currency item from the catalog; absent when the catalog has no name for it. */
  readonly currencyName: string | undefined;
}

async function askPrices(
  items: readonly { kind: "uniqueItem"; id: UniqueItemId }[],
  signal: AbortSignal | undefined,
): Promise<PriceAnswer> {
  let response: Response;
  try {
    response = await fetch("/api/economy/price", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new ApiError("Could not reach the local Astrolabe server.", UNREACHABLE, {
      cause: error,
    });
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = EconomyTools["economy.price"].output.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}

export async function loadUniquePrice(
  uniqueId: UniqueItemId,
  signal?: AbortSignal,
): Promise<UniquePrice> {
  const answer = await askPrices([{ kind: "uniqueItem", id: uniqueId }], signal);
  return { answer, currencyName: await currencyNameOf(answer.inCurrencyItemId, signal) };
}

/** The prices of several uniques in one request (at most the contract's limit per call). */
export async function loadUniquePrices(
  uniqueIds: readonly UniqueItemId[],
  signal?: AbortSignal,
): Promise<UniquePrice> {
  const answer = await askPrices(
    uniqueIds.map((id) => ({ kind: "uniqueItem" as const, id })),
    signal,
  );
  return { answer, currencyName: await currencyNameOf(answer.inCurrencyItemId, signal) };
}

/**
 * League of the trade links on rare items (F-28): the one the market prices are for. A failure
 * stays visible, so a link never points at a guessed league.
 */
export async function loadTradeLeague(signal?: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetch("/api/economy/league", signal ? { signal } : {});
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new ApiError("Could not reach the local Astrolabe server.", UNREACHABLE, {
      cause: error,
    });
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = z.object({ league: z.string().min(1) }).safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data.league;
}

async function currencyNameOf(
  id: BaseItemId,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const entry = await loadCatalogEntry("baseItem", id, signal).catch((error: unknown) => {
    if (signal?.aborted === true) throw error;
    // The price is still right without the currency's name; the view then says "reference currency".
    return undefined;
  });
  const card = entry?.card;
  if (card === undefined) return undefined;
  if (card.kind === "item") return card.item.name ?? card.item.baseName;
  return "name" in card ? card.name : undefined;
}
