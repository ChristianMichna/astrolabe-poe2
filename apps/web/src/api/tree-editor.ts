import { z } from "zod";
import { TreeEditorView, type TreeEditorRequest } from "@astrolabe/contracts/calc";
import { ApiError } from "./client";

/*
 * The free tree editor (POST /api/tree-editor/calc, `TreeEditorView`): the local Path of Building
 * calculates a build code with a changed tree and, when asked, measures every passive (PoB's power
 * report). PoB's reason for a tree it refuses comes back as the error text.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

export async function calcTree(
  request: z.input<typeof TreeEditorRequest>,
  signal?: AbortSignal,
): Promise<TreeEditorView> {
  const response = await fetch("/api/tree-editor/calc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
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
  const view = TreeEditorView.safeParse(body);
  if (!view.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: view.error,
    });
  }
  return view.data;
}
