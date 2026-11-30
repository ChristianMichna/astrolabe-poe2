/*
 * A data release id reads "poe2-<game patch>+r<number>": the game patch the data was built from and
 * the number of the data release for that patch. The page shows them apart, so that the patch is
 * not mistaken for an Astrolabe version.
 */
const RELEASE_ID = /^poe2-(?<patch>[0-9][0-9.]*)\+r(?<revision>[0-9]+)$/;

export interface ReleaseParts {
  readonly gamePatch: string;
  readonly dataRelease: string;
}

/** The parts of a release id, or undefined for an id of another shape (shown as it is). */
export function splitReleaseId(id: string): ReleaseParts | undefined {
  const groups = RELEASE_ID.exec(id)?.groups;
  const patch = groups?.["patch"];
  const revision = groups?.["revision"];
  return patch === undefined || revision === undefined
    ? undefined
    : { gamePatch: patch, dataRelease: `r${revision}` };
}
