import { z } from "zod";
import { PobImportView } from "@astrolabe/contracts/calc";
import { ApiError } from "./client";

/*
 * A build pasted as Path of Building code, loaded and calculated by the local server
 * (POST /api/pob/import, `PobImportView`). The answer is checked against the contract; PoB's
 * reason for a code it cannot load comes back as the error text.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

export async function importPobCode(code: string, signal?: AbortSignal): Promise<PobImportView> {
  const response = await fetch("/api/pob/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
    ...(signal ? { signal } : {}),
  });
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
  const view = PobImportView.safeParse(body);
  if (!view.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: view.error,
    });
  }
  return view.data;
}
