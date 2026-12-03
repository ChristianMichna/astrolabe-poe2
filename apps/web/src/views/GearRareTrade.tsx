import type { GuideItemCard } from "@astrolabe/contracts/guide";
import { loadTradeLeague } from "../api/economy";
import { useLoaded } from "../api/use-loaded";
import { rareTradeSearch, rareTradeUrl } from "../guide/trade-link";

/*
 * One-click trade search for a crafted item (F-28): the base plus the mods the guide marks as
 * required, opened on the official trade site. The app only builds the link; nothing is sent from
 * here. Rare items get no price (the market has no stable one); a mod the trade site has no stat
 * for is named as left out, never silently dropped. A card without any usable filter shows no
 * link, since a search by base alone would not find the item.
 */

export function GearRareTrade({
  card,
  requiredModIds,
}: {
  card: GuideItemCard;
  requiredModIds: readonly string[];
}) {
  if (card.kind !== "crafted") return null;
  const search = rareTradeSearch(card, requiredModIds);
  return <RareTradeLine card={card} search={search} />;
}

function RareTradeLine({
  card,
  search,
}: {
  card: GuideItemCard;
  search: ReturnType<typeof rareTradeSearch>;
}) {
  const loaded = useLoaded((signal) => loadTradeLeague(signal), card.baseName);
  const leftOut =
    search.leftOut.length === 0 ? null : (
      <span> Not in the search (no trade-site stat): {search.leftOut.join("; ")}.</span>
    );
  if (search.filters.length === 0) {
    return (
      <p className="gear-item__price" role="status">
        <strong>No trade search</strong>: the trade site has no stat for these mods.
        {leftOut}
      </p>
    );
  }
  if (loaded.status === "loading") {
    return (
      <p className="gear-item__price" role="status">
        Preparing the trade search …
      </p>
    );
  }
  if (loaded.status === "error") {
    return (
      <p className="gear-item__price" role="status">
        <strong>No trade link</strong>: {loaded.message}
      </p>
    );
  }
  const url = rareTradeUrl(loaded.value, card.baseName, search.filters);
  return (
    <p className="gear-item__price">
      <a href={url} target="_blank" rel="noreferrer">
        Search this item on the trade site
      </a>
      <span> · {loaded.value} league, cheapest first.</span>
      {leftOut}
    </p>
  );
}
