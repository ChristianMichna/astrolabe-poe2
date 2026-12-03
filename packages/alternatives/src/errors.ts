/** The question names an entity the release does not have (or one that has no alternatives). */
export class AlternativesInputError extends Error {
  override readonly name = "AlternativesInputError";
}
