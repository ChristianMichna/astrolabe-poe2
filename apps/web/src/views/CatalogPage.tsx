import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Callout } from "@astrolabe/ui";
import type { EntityKind } from "@astrolabe/contracts/common";
import {
  CATALOG_BROWSE_MAX_TEXT,
  type CatalogBrowseEntry,
  type CatalogBrowseList,
  type GuideEntityCard,
} from "@astrolabe/contracts/guide";
import { loadCatalogEntry, searchCatalog } from "../api/catalog";
import { useLoaded } from "../api/use-loaded";
import config from "../config/catalog-browser.json";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import { MentionCardView } from "../guide/EntityMention";
import { mentionCard, type MentionSource } from "../guide/entity-card";
import { PageHeader } from "../shell/PageHeader";
import { useCatalogRef } from "../shell/route";

const KIND_LABELS: Readonly<Record<string, string>> = config.kindLabels;
/** The label of a kind; every kind the catalog can list has one (checked by a test). */
export const kindLabel = (kind: string): string => KIND_LABELS[kind] ?? kind;

/** The name a card carries; a modifier has none. */
function cardName(card: GuideEntityCard): string | undefined {
  if (card.kind === "item") return card.item.name ?? card.item.baseName;
  return card.kind === "mod" ? undefined : card.name;
}

/** What the cards of one entry are made from: its own card and the cards it links to. */
function sourceOf(entry: CatalogBrowseEntry): MentionSource {
  const entities: Record<string, GuideEntityCard> = {
    ...entry.linked,
    [`${entry.kind}:${entry.id}`]: entry.card,
  };
  const names: Record<string, string> = {};
  for (const [key, card] of Object.entries(entities)) {
    const name = cardName(card);
    if (name !== undefined) names[key] = name;
  }
  // The server sends no list of mechanics' wordings here, so mechanics are not linked in a card.
  return { entities, names, keywordForms: {}, catalogReleaseId: entry.dataReleaseId };
}

/** The text after a pause in typing, so the search does not run on every key. */
function useDebounced(value: string, delayMs: number): string {
  const [later, setLater] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setLater(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return later;
}

/**
 * The catalog of the loaded data release (F-05): search by name or text, filter by kind and open
 * an entry as the card the guide shows on hover. Names, texts and counts come from the release;
 * what it has no name or text for is shown as such, never as its id.
 */
export function CatalogPage() {
  const desktop = useDesktopStatus();
  return (
    <div className="page">
      <PageHeader
        kicker="Catalog"
        title="Game data catalog"
        subtitle="Everything in the loaded game data release: gems, items, passives, modifiers and mechanics."
      />
      {desktop.kind === "browser" ? (
        <Callout tone="warning" title="The catalog needs the desktop app">
          This page runs in a normal browser. Open Astrolabe from its installer or the desktop
          shortcut to browse the catalog.
        </Callout>
      ) : (
        <CatalogBrowser />
      )}
    </div>
  );
}

function CatalogBrowser() {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<EntityKind | undefined>(undefined);
  const q = useDebounced(text, config.searchDelayMs).trim();
  const list = useLoaded(
    (signal) => searchCatalog({ q, kind, limit: config.limit }, signal),
    `search-${q}-${kind ?? "all"}`,
  );
  // The last answer stays on the page while the next one loads or after it failed, so the
  // filters keep their place (and keyboard focus) and the list does not flicker.
  const [shown, setShown] = useState<CatalogBrowseList | undefined>(undefined);
  if (list.status === "ready" && list.value !== shown) setShown(list.value);
  const data = list.status === "ready" ? list.value : shown;
  const selected = useCatalogRef();
  const detail = useRef<HTMLElement>(null);
  const selectedKey = selected === undefined ? undefined : `${selected.kind}:${selected.id}`;
  useEffect(() => {
    // One column on a narrow window: the card sits below the list, so bring it into view.
    if (selectedKey !== undefined) detail.current?.scrollIntoView?.({ block: "nearest" });
  }, [selectedKey]);
  return (
    <div className="catalog">
      <section className="catalog__search" aria-label="Search the catalog">
        <label className="catalog__label" htmlFor="catalog-search">
          Search
        </label>
        <input
          id="catalog-search"
          className="catalog__input"
          type="search"
          value={text}
          maxLength={CATALOG_BROWSE_MAX_TEXT}
          placeholder="Name or text of an entry"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        {data === undefined ? null : (
          <div className="catalog__kinds" role="group" aria-label="Filter by kind">
            <KindButton active={kind === undefined} onClick={() => setKind(undefined)}>
              All
            </KindButton>
            {data.kinds.map((k) => (
              <KindButton key={k.kind} active={kind === k.kind} onClick={() => setKind(k.kind)}>
                {kindLabel(k.kind)} <span className="catalog__count">{k.count}</span>
              </KindButton>
            ))}
          </div>
        )}
        {list.status === "error" ? (
          <Callout tone="danger" title="The catalog could not be searched" live>
            {list.message}
          </Callout>
        ) : null}
        <p className="catalog__note" role="status">
          {list.status === "loading"
            ? "Searching …"
            : list.status === "ready"
              ? `Game data ${list.value.dataReleaseId}${list.value.hits.length === 0 ? " · nothing found" : ""}`
              : ""}
        </p>
        {data === undefined ? null : (
          <>
            <ul
              className="catalog__hits"
              aria-busy={list.status === "loading"}
              data-stale={list.status === "ready" ? undefined : "true"}
            >
              {data.hits.map((hit) => {
                const current = selected?.kind === hit.kind && selected.id === hit.id;
                return (
                  <li key={`${hit.kind}:${hit.id}`}>
                    <a
                      className="catalog__hit"
                      href={`#/catalog/${hit.kind}/${encodeURIComponent(hit.id)}`}
                      aria-current={current ? "page" : undefined}
                    >
                      <span className="catalog__hit-label">
                        {hit.label ?? "(no text in this release)"}
                      </span>
                      <Badge>{kindLabel(hit.kind)}</Badge>
                    </a>
                  </li>
                );
              })}
            </ul>
            {data.truncated ? (
              <p className="catalog__note">
                More entries match. Type more of the name or pick a kind to narrow it down.
              </p>
            ) : null}
          </>
        )}
      </section>
      <section className="catalog__detail" aria-label="Entry" ref={detail}>
        {selected === undefined ? (
          <p className="catalog__note">Pick an entry to see its card.</p>
        ) : (
          <EntryCard kind={selected.kind} id={selected.id} />
        )}
      </section>
    </div>
  );
}

function KindButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="catalog__kind" aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  );
}

function EntryCard({ kind, id }: { kind: string; id: string }) {
  const entry = useLoaded((signal) => loadCatalogEntry(kind, id, signal), `entry-${kind}-${id}`);
  const shown = useMemo(() => {
    if (entry.status !== "ready") return undefined;
    const source = sourceOf(entry.value);
    const card = mentionCard(source, { kind, id });
    return card === undefined ? undefined : { source, card };
  }, [entry, kind, id]);
  if (entry.status === "loading") return <p className="catalog__note">Loading …</p>;
  if (entry.status === "error") {
    return (
      <Callout tone="danger" title="This entry could not be shown" live>
        {entry.message}
      </Callout>
    );
  }
  if (shown === undefined) {
    return (
      <Callout tone="warning" title="No card for this entry" live>
        The catalog has this entry, but this app version cannot show its card.
      </Callout>
    );
  }
  return (
    <div className="catalog__card">
      <MentionCardView view={shown.source} entity={{ kind, id }} card={shown.card} />
    </div>
  );
}
