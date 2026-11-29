/** The inputs do not fit together (e.g. index and catalog of different data releases). */
export class SynergyInputError extends Error {
  override readonly name = "SynergyInputError";
}

/** More candidates match than `maxCandidates` (config); reported instead of cutting silently. */
export class SynergyLimitError extends Error {
  override readonly name = "SynergyLimitError";
}
