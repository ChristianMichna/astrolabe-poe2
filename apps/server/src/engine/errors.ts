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
