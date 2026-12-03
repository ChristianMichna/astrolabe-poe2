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
