import type {
  ArchivedGuide,
  GuideListError,
  GuideListItem,
  GuideListView,
} from "@astrolabe/contracts/guide";

/** What makes two stored guides "the same build": ascendancy, main skill and game mode. */
export function buildKeyOf(item: GuideListItem): string {
  // JSON, not a joined string: an id with a separator character cannot collide with another key.
  return JSON.stringify([
    item.ascendancyId,
    item.mainSkillId,
    item.mode.hardcore ? "hardcore" : "softcore",
    item.mode.ssf ? "ssf" : "trade",
  ]);
}

/** Counts for the main part: built with the running release, or confirmed for it by a patch check. */
function isUsable(item: GuideListItem): boolean {
  return item.current || item.carriedOver !== undefined;
}

/** Built with the running release beats confirmed by a patch check beats neither. */
function tier(item: GuideListItem): number {
  return item.current ? 2 : item.carriedOver === undefined ? 0 : 1;
}

/** Newer first; the same time keeps the order the store listed them in. */
function byNewest(a: GuideListItem, b: GuideListItem): number {
  return Date.parse(b.generatedAt) - Date.parse(a.generatedAt);
}

/**
 * Arranges the stored guides for the list (the origin does not rank: a guide file of a later
 * time replaces an older guide of a run, and the other way round, because only the build, the
 * game data and the time say which copy is the current one): one guide per build in the main part (the newest one
 * on the current game data or confirmed for it), everything else in `archived`. A guide that could not be read stays
 * in the main part, after the readable ones, so a damaged guide is never hidden. Nothing is
 * dropped: every input appears exactly once in the answer.
 */
export function arrangeGuideList(
  entries: readonly (GuideListItem | GuideListError)[],
): GuideListView {
  const readable: GuideListItem[] = [];
  const unreadable: GuideListError[] = [];
  for (const entry of entries) {
    if ("error" in entry) unreadable.push(entry);
    else readable.push(entry);
  }

  const groups = new Map<string, GuideListItem[]>();
  for (const item of readable) {
    const key = buildKeyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const shown: GuideListItem[] = [];
  const archived: ArchivedGuide[] = [];
  for (const group of groups.values()) {
    // Array.prototype.sort is stable: guides made at the same time keep their listed order.
    const ranked = [...group].sort((a, b) => tier(b) - tier(a) || byNewest(a, b));
    const [best, ...rest] = ranked;
    if (best === undefined) continue;
    if (isUsable(best)) shown.push(best);
    else archived.push({ ...best, reason: "older-data" });
    // The others are copies of the same build; when nothing of it is current, the newest one
    // (itself archived as `older-data`) is the one they were replaced by.
    for (const item of rest) {
      archived.push({ ...item, reason: "superseded", supersededBy: best.guideId });
    }
  }
  shown.sort(byNewest);
  archived.sort(byNewest);
  return { guides: [...shown, ...unreadable], archived };
}
