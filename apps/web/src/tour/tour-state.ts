import { z } from "zod";

/** Where the browser keeps whether the tour was seen; bump the suffix to show a rebuilt tour again. */
export const TOUR_STORAGE_KEY = "astrolabe.tour.v1";

const savedSchema = z.union([
  z.object({ status: z.literal("running"), step: z.number().int().min(0) }),
  z.object({ status: z.enum(["finished", "skipped"]), at: z.string() }),
]);

/** What is remembered about the tour: still running at a step, or over (and how it ended). */
export type TourSaved = z.infer<typeof savedSchema>;

/**
 * Reads the remembered state. Nothing saved, or text that is not a saved state, reads as
 * undefined (the tour counts as unseen); a storage that cannot be read is reported, not hidden.
 */
export function readTourState(
  storage: Pick<Storage, "getItem"> | undefined,
): TourSaved | undefined {
  if (storage === undefined) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(TOUR_STORAGE_KEY);
  } catch (error) {
    console.warn("Astrolabe: the tour state could not be read; the tour starts as unseen.", error);
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    const parsed = savedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Text that is not JSON is treated like no saved state: the tour starts as unseen.
    return undefined;
  }
}

export function writeTourState(
  storage: Pick<Storage, "setItem"> | undefined,
  state: TourSaved,
): void {
  if (storage === undefined) return;
  try {
    storage.setItem(TOUR_STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn("Astrolabe: the tour state could not be saved; it may show again.", error);
  }
}

/** The browser's storage, or undefined where it is blocked (some privacy settings throw). */
export function tourStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    // Access itself throws where storage is blocked; the tour then simply is not remembered.
    return undefined;
  }
}
