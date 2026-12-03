import type { GuideItemCard } from "@astrolabe/contracts/guide";
import { Callout } from "@astrolabe/ui";
import { loadUniquePrice } from "../api/economy";
import { useLoaded } from "../api/use-loaded";
import { uniqueTradeUrl } from "../guide/trade-link";
import { formatNumber } from "../guide/RichTextView";

/*
 * The market price of a unique item on its gear card (F-14): amount in the reference currency,
 * the league and when the price book was fetched, and a link to the trade search. A price the
 * market feed does not have says "No price yet" with its reason, never 0; a price from an older
 * book says so. Crafted items have no market price and show nothing.
 */

function fetchedText(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString("en-US");
}

export function GearUniquePrice({ card }: { card: GuideItemCard }) {
  if (card.kind !== "unique" || card.uniqueId === undefined) return null;
  return <UniquePriceLine card={card} uniqueId={card.uniqueId} />;
}

function UniquePriceLine({
  card,
  uniqueId,
}: {
  card: GuideItemCard;
  uniqueId: NonNullable<GuideItemCard["uniqueId"]>;
}) {
  const loaded = useLoaded((signal) => loadUniquePrice(uniqueId, signal), uniqueId);
  if (loaded.status === "loading") {
    return (
      <p className="gear-item__price" role="status">
        Looking up the market price …
      </p>
    );
  }
  if (loaded.status === "error") {
    return (
      <p className="gear-item__price" role="status">
        No price yet: {loaded.message}
      </p>
    );
  }
  const { answer, currencyName } = loaded.value;
  const entry = answer.prices[0];
  const tradeUrl = uniqueTradeUrl(answer.league, card.name ?? card.baseName, card.baseName);
  const link = (
    <a href={tradeUrl} target="_blank" rel="noreferrer">
      Search on the trade site
    </a>
  );
  const price = entry?.price;
  if (price === undefined || price.status !== "ok") {
    const reason =
      price === undefined
        ? "The answer holds no price for this item."
        : price.status === "uncalibrated"
          ? price.reason
          : price.error.message;
    return (
      <p className="gear-item__price" role="status">
        <strong>No price yet</strong> in the {answer.league} league. {reason} {link}
      </p>
    );
  }
  const { amount } = price.value;
  return (
    <div className="gear-item__price">
      <p>
        <strong>Market price: </strong>
        {formatNumber(amount)} {currencyName ?? "of the reference currency"} · {answer.league}{" "}
        league ·{" "}
        {price.source.kind === "market"
          ? `${price.source.confidence} confidence`
          : "converted price"}{" "}
        · <span title="When the price book was fetched">{fetchedText(answer.fetchedAt)}</span> ·{" "}
        {link}
      </p>
      {answer.freshness === "stale" ? (
        <Callout tone="warning" title="Older price book">
          The latest refresh failed, so this price is from an older fetch.
        </Callout>
      ) : null}
    </div>
  );
}
