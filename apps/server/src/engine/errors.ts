import type { GuideRemeasureErrorCode, GuideRevalidateErrorCode } from "@astrolabe/contracts";

/** Error codes Claude or the frontend can act on; messages are short and in English. */
export type ForgeErrorCode =
  | "unknown_run"
  | "unknown_session_code"
  | "session_code_expired"
  | "too_many_attempts"
  | "stale_task"
  | "no_open_task"
  | "unknown_ask"
  | "run_finished"
  | "invalid_intervention"
  | "invalid_request"
  | "economy_failed"
  | "calc_unavailable"
  /** No mechanics index or no candidate generation (ADR-0008); the message says which. */
  | "synergy_unavailable"
  /** The app runs without the alternatives config (F-27), so there is no alternatives catalog. */
  | "alternatives_unavailable"
  /**
   * Data the server stored itself (guide, PoB result, its data release) is damaged or does not
   * fit together; not the caller's fault, so HTTP answers 500 with this code.
   */
  | "stored_data_invalid"
  | GuideRevalidateErrorCode
  | GuideRemeasureErrorCode;

/** Expected failure of a forge operation (bad input or state), not a bug. */
export class ForgeError extends Error {
  constructor(
    readonly code: ForgeErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ForgeError";
  }
}

/** Error messages returned to callers are cut to this length. */
export const MAX_ERROR_MESSAGE_CHARS = 2000;

/** A `stored_data_invalid` error with the message cut to `MAX_ERROR_MESSAGE_CHARS`. */
export function storedDataError(message: string, cause?: unknown): ForgeError {
  return new ForgeError(
    "stored_data_invalid",
    message.slice(0, MAX_ERROR_MESSAGE_CHARS),
    cause === undefined ? undefined : { cause },
  );
}
