import { readFile } from "node:fs/promises";
import { z } from "zod";
import { RemeasureSettings } from "@astrolabe/contracts";

/** Reads config/calc/remeasure.json (F-19: which stats count, and the tolerances). Throws with the path as context. */
export async function loadRemeasureSettings(path: string): Promise<RemeasureSettings> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read remeasure config ${path}`, { cause: error });
  }
  const parsed = RemeasureSettings.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid remeasure config ${path}: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
