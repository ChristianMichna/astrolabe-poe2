import type { UnsupportedMod, UnsupportedModFrom } from "@astrolabe/contracts/calc";
import { describeUnsupportedSources } from "@astrolabe/agents";
import type { CatalogPort } from "../ports/catalog.js";

/**
 * The sources of each line in the wording of the G2 finding ("the item in X, the passive Y and
 * the jewel in socket Z"), names from the catalog, same order as the engine's list. The wording
 * itself lives in @astrolabe/agents so G2 and calc_evaluate cannot drift apart.
 */
export function unsupportedModsFrom(
  catalog: CatalogPort,
  mods: readonly UnsupportedMod[],
): UnsupportedModFrom[] {
  return mods.map(({ line, sources }) => ({
    line,
    from: describeUnsupportedSources(catalog, sources),
  }));
}
