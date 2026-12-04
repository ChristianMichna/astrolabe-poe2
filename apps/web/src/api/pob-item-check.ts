import { z } from "zod";
import { PobItemCheckView } from "@astrolabe/contracts/calc";
import { ApiError } from "./client";
import { UNREACHABLE } from "./pob-upgrades";

/*
 * One item copied in the game against an imported build (F-29): POST /api/pob/item-check answers
 * directly with a `PobItemCheckView`, checked against the contract.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

export async function checkPastedItem(
  code: string,
  itemText: string,
  signal?: AbortSignal,
): Promise<PobItemCheckView> {
  let response: Response;
  try {
    response = await fetch("/api/pob/item-check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, itemText }),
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
      parsed.success && parsed.data.error.code !== undefined
        ? { code: parsed.data.error.code }
        : {},
    );
  }
  const view = PobItemCheckView.safeParse(body);
  if (!view.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: view.error,
    });
  }
  return view.data;
}
