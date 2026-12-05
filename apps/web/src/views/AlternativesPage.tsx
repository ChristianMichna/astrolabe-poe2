import { useMemo, useState } from "react";
import { Badge, type BadgeTone, Button, Callout } from "@astrolabe/ui";
import {
  CATALOG_BROWSE_MAX_TEXT,
  type AlternativesBrowseEntry,
  type AlternativesBrowseMatch,
  type CatalogBrowseList,
  type GuideEntityCard,
} from "@astrolabe/contracts/guide";
import type { AlternativeKind } from "@astrolabe/contracts/alternatives";
import type { EntityKind } from "@astrolabe/contracts/common";
import { loadAlternatives, searchCatalog } from "../api/catalog";
import { useDebounced } from "../api/use-debounced";
import { useLoaded } from "../api/use-loaded";
import config from "../config/alternatives-browser.json";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import { EntityMention, MentionCardView } from "../guide/EntityMention";
import { mentionCard, type MentionSource } from "../guide/entity-card";
import { PageHeader } from "../shell/PageHeader";
import { alternativesHref, useAlternativesRef } from "../shell/route";

type Kind = AlternativeKind;
type Strength = "close" | "similar" | "loose";

const KINDS: readonly { kind: Kind; label: string }[] = config.kinds as {
  kind: Kind;
  label: string;
}[];
const STRENGTH: Readonly<Record<Kind, { close: number; similar: number }>> = config.strength;

const isKind = (kind: string): kind is Kind => KINDS.some((k) => k.kind === kind);

/** How close a match is, by the thresholds of its kind in the page config. */
export function strengthOf(kind: Kind, score: number): Strength {
  const t = STRENGTH[kind];
  return score >= t.close ? "close" : score >= t.similar ? "similar" : "loose";
}

const STRENGTH_BADGE: Readonly<Record<Strength, { label: string; tone: BadgeTone }>> = {
  close: { label: "Close match", tone: "success" },
  similar: { label: "Similar", tone: "info" },
  loose: { label: "Loose match", tone: "neutral" },
};

/** A release property id in words ("weapon.AttackRateBase" → "attack rate base"). */
export function propertyLabel(property: string): string {
  if (property.startsWith("requires:")) return `${property.slice("requires:".length)} requirement`;
  const last = property.split(".").pop() ?? property;
  return last
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
}

/** The name a card carries; a modifier has none. */
function cardName(card: GuideEntityCard): string | undefined {
  if (card.kind === "item") return card.item.name ?? card.item.baseName;
  return card.kind === "mod" ? undefined : card.name;
}

/** The cards of the page: the subject, every match and what they link to. */
function sourceOf(entry: AlternativesBrowseEntry): MentionSource {
  const entities: Record<string, GuideEntityCard> = {
    ...entry.linked,
    [`${entry.subject.ref.kind}:${entry.subject.ref.id}`]: entry.subject.card,
  };
  for (const m of entry.matches) entities[`${m.ref.kind}:${m.ref.id}`] = m.card;
  const names: Record<string, string> = {};
  for (const [key, card] of Object.entries(entities)) {
    const name = cardName(card);
    if (name !== undefined) names[key] = name;
  }
  return { entities, names, keywordForms: {}, catalogReleaseId: entry.dataReleaseId };
}

/**
 * The alternatives page (F-27, Christian 5.12.2026): pick a unique, gem or base item and see
 * what else can take its place, with what the two have in common. Same data as the planner's
 * alternatives lookup; a match is a lead, not a verdict on strength.
 */
export function AlternativesPage() {
  const desktop = useDesktopStatus();
  return (
    <div className="page">
      <PageHeader
        kicker="Alternatives"
        title="Find alternatives"
        subtitle="Pick a unique, gem or base item to see what else can take its place and what they have in common."
      />
      {desktop.kind === "browser" ? (
        <Callout tone="warning" title="Alternatives need the desktop app">
          This page runs in a normal browser. Open Astrolabe from its installer or the desktop
          shortcut to look up alternatives.
        </Callout>
      ) : (
        <AlternativesBrowser />
      )}
    </div>
  );
}

function AlternativesBrowser() {
  const selected = useAlternativesRef();
  const selectedKind = selected !== undefined && isKind(selected.kind) ? selected.kind : undefined;
  const [kind, setKind] = useState<Kind>(selectedKind ?? KINDS[0]?.kind ?? "uniqueItem");
  // A route to another kind (back button, a link) brings its tab along with it.
  const [routeKind, setRouteKind] = useState(selectedKind);
  if (selectedKind !== routeKind) {
    setRouteKind(selectedKind);
    if (selectedKind !== undefined) setKind(selectedKind);
  }
  const [text, setText] = useState("");
  const q = useDebounced(text, config.searchDelayMs).trim();
  const list = useLoaded(
    (signal) => searchCatalog({ q, kind: kind as EntityKind, limit: config.searchLimit }, signal),
    `alt-search-${kind}-${q}`,
  );
  // The last list stays while the next one loads, so the page does not flicker.
  const [shown, setShown] = useState<CatalogBrowseList | undefined>(undefined);
  if (list.status === "ready" && list.value !== shown) setShown(list.value);
  const data = list.status === "ready" ? list.value : shown;
  return (
    <div className="catalog alternatives">
      <section className="catalog__search" aria-label="Pick an item or gem">
        <div className="catalog__kinds" role="group" aria-label="What to look up">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="catalog__kind"
              aria-pressed={kind === k.kind}
              onClick={() => setKind(k.kind)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <label className="catalog__label" htmlFor="alternatives-search">
          Search
        </label>
        <input
          id="alternatives-search"
          className="catalog__input"
          type="search"
          value={text}
          maxLength={CATALOG_BROWSE_MAX_TEXT}
          placeholder="Name or text"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        {list.status === "error" ? (
          <Callout tone="danger" title="The search failed" live>
            {list.message}
          </Callout>
        ) : null}
        <p className="catalog__note" role="status">
          {list.status === "loading"
            ? "Searching …"
            : list.status === "ready" && list.value.hits.length === 0
              ? "Nothing found."
              : ""}
        </p>
        {data === undefined ? null : (
          <>
            <ul
              className="catalog__hits"
              aria-busy={list.status === "loading"}
              data-stale={list.status === "ready" ? undefined : "true"}
            >
              {data.hits.map((hit) => (
                <li key={`${hit.kind}:${hit.id}`}>
                  <a
                    className="catalog__hit"
                    href={alternativesHref(hit)}
                    aria-current={
                      selected?.kind === hit.kind && selected.id === hit.id ? "page" : undefined
                    }
                  >
                    <span className="catalog__hit-label">
                      {hit.label ?? "(no name in this release)"}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            {data.truncated ? (
              <p className="catalog__note">More match. Type more of the name to narrow it down.</p>
            ) : null}
          </>
        )}
      </section>
      <section className="alternatives__detail" aria-label="Alternatives">
        {selected === undefined ? (
          <p className="catalog__note">Pick an entry to see its alternatives.</p>
        ) : selectedKind === undefined ? (
          <Callout tone="warning" title="No alternatives for this kind">
            Alternatives exist for uniques, gems and base items.
          </Callout>
        ) : (
          <AlternativesDetail kind={selectedKind} id={selected.id} />
        )}
      </section>
    </div>
  );
}

function AlternativesDetail({ kind, id }: { kind: Kind; id: string }) {
  const entry = useLoaded(
    (signal) => loadAlternatives({ kind, id }, config.limit, signal),
    `alternatives-${kind}-${id}`,
  );
  const [weakerFor, setWeakerFor] = useState<string | undefined>(undefined);
  const source = useMemo(
    () => (entry.status === "ready" ? sourceOf(entry.value) : undefined),
    [entry],
  );
  if (entry.status === "loading") return <p className="catalog__note">Loading …</p>;
  if (entry.status === "error") {
    return (
      <Callout tone="danger" title="The alternatives could not be loaded" live>
        {entry.message}
      </Callout>
    );
  }
  if (source === undefined) return null;
  const { subject, matches } = entry.value;
  const subjectCard = mentionCard(source, subject.ref);
  const strong = matches.filter((m) => strengthOf(kind, m.score) !== "loose");
  const weaker = matches.filter((m) => strengthOf(kind, m.score) === "loose");
  const showWeaker = weakerFor === `${kind}:${id}`;
  return (
    <div className="alternatives__result">
      <div className="alternatives__subject">
        {subjectCard === undefined ? null : (
          <MentionCardView view={source} entity={subject.ref} card={subjectCard} />
        )}
      </div>
      <div className="alternatives__matches">
        <h2 className="alternatives__heading">Alternatives to {subject.name}</h2>
        {strong.length === 0 ? (
          <p className="catalog__note">
            {matches.length === 0
              ? "Nothing in this game data release is similar enough to count as an alternative."
              : "No close alternatives in this game data release, only loose matches."}
          </p>
        ) : (
          <MatchList kind={kind} source={source} matches={strong} />
        )}
        {weaker.length === 0 ? null : showWeaker ? (
          <MatchList kind={kind} source={source} matches={weaker} />
        ) : (
          <Button variant="secondary" size="sm" onClick={() => setWeakerFor(`${kind}:${id}`)}>
            Show {weaker.length} loose {weaker.length === 1 ? "match" : "matches"}
          </Button>
        )}
        {entry.value.nextOffset === undefined ? null : (
          <p className="catalog__note">
            The release has more, weaker matches than this page lists.
          </p>
        )}
        <p className="catalog__note">
          A match shares stats, tags or mechanics with {subject.name}. Whether it is as strong
          depends on the build.
          {entry.value.mechanics === "unavailable"
            ? " This game data release has no mechanics index, so matches rest on stats and tags only."
            : ""}
        </p>
      </div>
    </div>
  );
}

function MatchList({
  kind,
  source,
  matches,
}: {
  kind: Kind;
  source: MentionSource;
  matches: readonly AlternativesBrowseMatch[];
}) {
  return (
    <ul className="alternatives__list">
      {matches.map((m) => (
        <li key={`${m.ref.kind}:${m.ref.id}`} className="alternatives__match">
          <Match kind={kind} source={source} match={m} />
        </li>
      ))}
    </ul>
  );
}

function Match({
  kind,
  source,
  match: m,
}: {
  kind: Kind;
  source: MentionSource;
  match: AlternativesBrowseMatch;
}) {
  const badge = STRENGTH_BADGE[strengthOf(kind, m.score)];
  const facts: string[] = [];
  if (m.sameBase) facts.push("Same base item");
  if (m.levelGap !== undefined && m.levelGap !== 0) {
    const n = Math.abs(m.levelGap);
    facts.push(
      m.levelGap < 0
        ? `Usable ${String(n)} ${n === 1 ? "level" : "levels"} earlier`
        : `Needs ${String(n)} more ${n === 1 ? "level" : "levels"}`,
    );
  }
  // Item tags are internal groupings of the release; only gem tags read like the game.
  if (kind === "gem" && m.sharedTags.length > 0)
    facts.push(`Shared tags: ${m.sharedTags.join(", ")}`);
  if (m.sharedProperties.length > 0) {
    facts.push(`Shared base values: ${m.sharedProperties.map(propertyLabel).join(", ")}`);
  }
  if (m.sharedLines.length === 0 && m.sharedMechanics > 0) {
    facts.push(
      `Shares ${String(m.sharedMechanics)} ${m.sharedMechanics === 1 ? "mechanic" : "mechanics"}`,
    );
  }
  // Items only match within their item class; say so when nothing more readable is left.
  if (kind !== "gem" && m.sharedLines.length === 0 && facts.length === 0) {
    facts.push("Same kind of item");
  }
  return (
    <>
      <div className="alternatives__match-head">
        <EntityMention view={source} entity={m.ref} />
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <a
          className="alternatives__next"
          href={alternativesHref(m.ref)}
          aria-label={`Alternatives of ${m.name}`}
        >
          Its alternatives
        </a>
      </div>
      {m.sharedLines.length === 0 ? null : (
        <ul className="alternatives__lines" aria-label="Lines with a stat in common">
          {m.sharedLines.map((line, i) => (
            <li key={`${String(i)}:${line}`}>{line}</li>
          ))}
        </ul>
      )}
      {facts.length === 0 ? null : <p className="alternatives__facts">{facts.join(" · ")}</p>}
    </>
  );
}
