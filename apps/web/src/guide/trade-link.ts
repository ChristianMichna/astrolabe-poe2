import type { GuideItemCard, GuideItemLine } from "@astrolabe/contracts/guide";

/** Address of the official trade site's PoE2 search; the league is a path segment, the query a JSON parameter. */
const TRADE_SEARCH_BASE = "https://www.pathofexile.com/trade2/search/poe2";

/**
 * Link to the trade search for one unique item in a league: the unique's name and its base type,
 * as the trade site's own links carry them. The league is the one the price book was fetched for.
 */
export function uniqueTradeUrl(league: string, name: string, baseName: string): string {
  const query = JSON.stringify({ query: { name, type: baseName } });
  return `${TRADE_SEARCH_BASE}/${encodeURIComponent(league)}?q=${encodeURIComponent(query)}`;
}

/** What a trade search for a rare item holds: the filters it sets and the mods it had to leave out. */
export interface RareTradeSearch {
  readonly filters: readonly { id: string; min?: number }[];
  /** Texts of the wanted mods the trade site has no stat for; the link does not filter by them. */
  readonly leftOut: readonly string[];
}

/**
 * The trade search for a crafted item: its base plus the stats it needs. `requiredModIds` are the
 * mods the guide marks as required; where none of them is on the card, all explicit mods count.
 * A mod without trade-site stats is left out and reported, never guessed.
 */
export function rareTradeSearch(
  card: GuideItemCard,
  requiredModIds: readonly string[],
): RareTradeSearch {
  const required = card.explicits.filter(
    (l) => l.modId !== undefined && requiredModIds.includes(l.modId),
  );
  const wanted: readonly GuideItemLine[] = required.length > 0 ? required : card.explicits;
  const filters: { id: string; min?: number }[] = [];
  const leftOut: string[] = [];
  const seen = new Set<string>();
  for (const line of wanted) {
    const groups = line.tradeFilters ?? [];
    if (groups.length === 0) {
      leftOut.push(line.text ?? line.modId ?? "an unnamed mod");
      continue;
    }
    for (const group of groups) {
      const id = `explicit.stat_${group.hash}`;
      if (seen.has(id)) continue;
      seen.add(id);
      filters.push({ id, ...(group.min === undefined ? {} : { min: group.min }) });
    }
  }
  return { filters, leftOut };
}

/** Link to the trade search for a rare item: its base type, non-unique, and the stat filters. */
export function rareTradeUrl(
  league: string,
  baseName: string,
  filters: RareTradeSearch["filters"],
): string {
  const query = {
    query: {
      status: { option: "online" },
      type: baseName,
      stats: [
        {
          type: "and",
          filters: filters.map((f) => ({
            id: f.id,
            ...(f.min === undefined ? {} : { value: { min: f.min } }),
            disabled: false,
          })),
        },
      ],
      filters: { type_filters: { filters: { rarity: { option: "nonunique" } } } },
    },
    sort: { price: "asc" },
  };
  return `${TRADE_SEARCH_BASE}/${encodeURIComponent(league)}?q=${encodeURIComponent(JSON.stringify(query))}`;
}
