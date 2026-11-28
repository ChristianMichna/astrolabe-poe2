/** The inputs do not fit together (e.g. index and catalog of different data releases). */
export class SynergyInputError extends Error {
  override readonly name = "SynergyInputError";
}
