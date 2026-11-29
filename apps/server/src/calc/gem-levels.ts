import { highestUsableGemLevel, type AttributeTotals } from "@astrolabe/agents";
import { Gem } from "@astrolabe/contracts/catalog";
import type { BuildState, GemRef } from "@astrolabe/contracts/build";
import type { CatalogPort } from "../ports/catalog.js";

function gemOf(catalog: CatalogPort, gemId: string): Gem {
  const entry = catalog.get({ kind: "gem", id: gemId });
  if (entry === undefined) throw new Error(`Gem ${gemId} is not in the catalog`);
  return Gem.parse(entry.entity);
}

/** The state with `level` applied to every skill and support gem. */
function mapGems(state: BuildState, level: (ref: GemRef) => number): BuildState {
  const set = <T extends GemRef>(ref: T): T => ({ ...ref, level: level(ref) });
  return {
    ...state,
    skills: state.skills.map((s) => ({ ...s, gem: set(s.gem), supports: s.supports.map(set) })),
  };
}

/**
 * The state with every skill and support gem at the highest level its catalog requirement allows
 * at the given character level, never above the gem's current level (the level the build aims for).
 * A gem that cannot be used yet keeps its lowest level, so a gate can name it. Gems the catalog
 * does not know are an error: nothing is guessed.
 */
export function scaleGemLevels(
  state: BuildState,
  characterLevel: number,
  catalog: CatalogPort,
): BuildState {
  return mapGems(state, (ref) =>
    highestUsableGemLevel(gemOf(catalog, ref.gemId), characterLevel, ref.level),
  );
}

/**
 * The state with every gem lowered to the highest level (at most its current one) whose catalog
 * attribute requirements fit the totals Path of Building measured for the build.
 */
export function fitGemLevelsToAttributes(
  state: BuildState,
  attributes: AttributeTotals,
  catalog: CatalogPort,
): BuildState {
  return mapGems(state, (ref) =>
    highestUsableGemLevel(gemOf(catalog, ref.gemId), state.level, ref.level, attributes),
  );
}

/**
 * The state with every gem that asks for one of `attributes` at its current level one catalog
 * level lower. For a requirement PoB reports although the catalog levels already fit (PoB may
 * apply more than the bare gem requirement); a gem at its lowest level stays.
 */
export function lowerGemsAskingFor(
  state: BuildState,
  attributes: readonly string[],
  catalog: CatalogPort,
): BuildState {
  return mapGems(state, (ref) => {
    const gem = gemOf(catalog, ref.gemId);
    const current = gem.levels.find((l) => l.level === ref.level);
    if (current === undefined) {
      throw new Error(`Gem ${ref.gemId} has no level ${String(ref.level)} in the catalog`);
    }
    const asks = attributes.some((id) => (current.requirements.attributes[id] ?? 0) > 0);
    if (!asks) return ref.level;
    const lower = gem.levels.map((l) => l.level).filter((l) => l < ref.level);
    return lower.length > 0 ? Math.max(...lower) : ref.level;
  });
}

/** The state with every gem at its lowest catalog level. */
export function lowestGemLevels(state: BuildState, catalog: CatalogPort): BuildState {
  return mapGems(state, (ref) => Math.min(...gemOf(catalog, ref.gemId).levels.map((l) => l.level)));
}

/** How many catalog levels the state's gems have below their current level, all gems together. */
export function countLowerableLevels(state: BuildState, catalog: CatalogPort): number {
  return state.skills
    .flatMap((s) => [s.gem, ...s.supports])
    .reduce(
      (sum, ref) =>
        sum + gemOf(catalog, ref.gemId).levels.filter((l) => l.level < ref.level).length,
      0,
    );
}
