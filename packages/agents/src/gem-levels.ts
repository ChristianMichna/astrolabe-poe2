import type { Gem } from "@astrolabe/contracts/catalog";

/**
 * Attribute totals of a build as Path of Building measures them, keyed by the release's attribute
 * ids (the keys of `Requirements.attributes`). Never estimated: absent means "not checked".
 */
export type AttributeTotals = Readonly<Record<string, number>>;

/** Whether a gem level's catalog requirements fit the character level and, if given, the attributes. */
export function gemLevelFits(
  level: Gem["levels"][number],
  characterLevel: number,
  attributes?: AttributeTotals,
): boolean {
  if ((level.requirements.level ?? 0) > characterLevel) return false;
  if (attributes === undefined) return true;
  return Object.entries(level.requirements.attributes).every(
    ([id, need]) => need === 0 || (attributes[id] !== undefined && need <= attributes[id]),
  );
}

/**
 * The highest level of `gem` at most `cap` whose catalog requirements the character meets: its
 * character level and, when `attributes` are given, every attribute requirement. A gem none of whose
 * levels fits keeps its lowest level, so a gate can name it. The requirements come from the catalog
 * of the data release, never from a rule here.
 */
export function highestUsableGemLevel(
  gem: Gem,
  characterLevel: number,
  cap: number,
  attributes?: AttributeTotals,
): number {
  const usable = gem.levels
    .filter((l) => l.level <= cap && gemLevelFits(l, characterLevel, attributes))
    .map((l) => l.level);
  return usable.length > 0 ? Math.max(...usable) : Math.min(...gem.levels.map((l) => l.level));
}
