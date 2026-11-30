import { Gem, Mod, PassiveNode } from "@astrolabe/contracts/catalog";
import type { EntityKind } from "@astrolabe/contracts/common";
import type {
  CatalogBrowseEntry,
  CatalogBrowseHit,
  CatalogBrowseKind,
  CatalogBrowseList,
  CatalogBrowseQuery,
  GuideEntityCard,
} from "@astrolabe/contracts/guide";
import type { CatalogEntry, CatalogPort } from "../ports/catalog.js";
import { CARD_KIND_LIST, entityCard, linkedRefs, plainCardContext } from "./entity-cards.js";

/*
 * The catalog browser (F-05): search over the entities of the loaded data release and their
 * cards. Nothing here is written by hand; a name or text the release does not have stays absent.
 */

interface Indexed {
  readonly hit: CatalogBrowseHit;
  /** Lower-cased text a search looks in: the label and the text lines of the entity. */
  readonly haystack: string;
}

const firstLine = (text: string | undefined): string | undefined =>
  text
    ?.split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");

/** The label of an entry and the text lines a search also reads. */
function describe(entry: CatalogEntry): { label?: string; lines: string[] } {
  const named = entry.name !== undefined && entry.name !== "" ? entry.name : undefined;
  if (entry.kind === "mod") {
    const mod = Mod.safeParse(entry.entity);
    const text = mod.success ? mod.data.text : undefined;
    const label = firstLine(text);
    return { ...(label === undefined ? {} : { label }), lines: text === undefined ? [] : [text] };
  }
  if (entry.kind === "passiveNode") {
    const node = PassiveNode.safeParse(entry.entity);
    return {
      ...(named === undefined ? {} : { label: named }),
      lines: node.success ? node.data.stats.map((s) => s.text) : [],
    };
  }
  if (entry.kind === "gem") {
    const gem = Gem.safeParse(entry.entity);
    return {
      ...(named === undefined ? {} : { label: named }),
      lines: gem.success && gem.data.description !== undefined ? [gem.data.description] : [],
    };
  }
  return named === undefined ? { lines: [] } : { label: named, lines: [] };
}

/** How well a hit matches the search text: lower is better. */
function rank(hit: Indexed, needle: string): number {
  const label = hit.hit.label?.toLowerCase();
  if (label === needle) return 0;
  if (label?.startsWith(needle) === true) return 1;
  if (label?.includes(needle) === true) return 2;
  return 3;
}

/** Name order; entries without a label (nothing to show) come last, never first. */
const byLabel = (a: Indexed, b: Indexed): number => {
  const [x, y] = [a.hit.label, b.hit.label];
  if (x === undefined || y === undefined) {
    return x === y ? a.hit.id.localeCompare(b.hit.id) : x === undefined ? 1 : -1;
  }
  return x.localeCompare(y, "en") || a.hit.id.localeCompare(b.hit.id);
};

/** Search and cards of one catalog; the catalog of a release does not change, so the index is kept. */
export class CatalogBrowser {
  private readonly index = new Map<EntityKind, Indexed[]>();

  /**
   * @param onUnresolved called with the references a card needed but the catalog could not read
   *   (the card is still shown without them), so a broken catalog does not pass unseen.
   */
  constructor(
    private readonly catalog: CatalogPort,
    private readonly onUnresolved: (entry: string, unresolved: readonly string[]) => void = () =>
      undefined,
  ) {}

  private entries(kind: EntityKind): Indexed[] {
    let entries = this.index.get(kind);
    if (entries === undefined) {
      entries = this.catalog
        .list(kind)
        .map((entry) => {
          const { label, lines } = describe(entry);
          return {
            hit: { kind, id: entry.id, ...(label === undefined ? {} : { label }) },
            haystack: [label ?? "", ...lines].join("\n").toLowerCase(),
          };
        })
        .sort(byLabel);
      this.index.set(kind, entries);
    }
    return entries;
  }

  /** The kinds the browser shows with their counts; a kind the release has none of is left out. */
  kinds(): CatalogBrowseKind[] {
    return CARD_KIND_LIST.flatMap((kind) => {
      const count = this.entries(kind).length;
      return count > 0 ? [{ kind, count }] : [];
    });
  }

  search(query: CatalogBrowseQuery): CatalogBrowseList {
    const needle = (query.q ?? "").toLowerCase();
    const kinds =
      query.kind === undefined ? CARD_KIND_LIST : CARD_KIND_LIST.filter((k) => k === query.kind);
    const matches = kinds
      .flatMap((kind) => this.entries(kind))
      .filter((e) => needle === "" || e.haystack.includes(needle));
    // Best match first; the stable sort keeps the name order (and with it the kind order) inside a rank.
    const ordered =
      needle === ""
        ? matches
        : matches
            .map((e) => ({ e, r: rank(e, needle) }))
            .sort((a, b) => a.r - b.r)
            .map(({ e }) => e);
    return {
      dataReleaseId: this.catalog.dataReleaseId,
      kinds: this.kinds(),
      hits: ordered.slice(0, query.limit).map((e) => e.hit),
      truncated: ordered.length > query.limit,
    };
  }

  /**
   * The card of an entity and the cards it links to. Undefined when the catalog has no such
   * entity or its kind has no card; throws when the catalog has the entity but cannot read it.
   */
  entry(kind: EntityKind, id: string): CatalogBrowseEntry | undefined {
    if (!CARD_KIND_LIST.includes(kind) || this.catalog.get({ kind, id }) === undefined) {
      return undefined;
    }
    const unresolved = new Set<string>();
    const context = plainCardContext(this.catalog, unresolved);
    const card = entityCard(this.catalog, kind, id, context);
    if (card === undefined) {
      throw new Error(
        `The catalog of ${this.catalog.dataReleaseId} has ${kind} ${id} but its card cannot be built (unreadable: ${[...unresolved].join(", ")}).`,
      );
    }
    const linked: Record<string, GuideEntityCard> = {};
    for (const ref of linkedRefs(card)) {
      const key = `${ref.kind}:${ref.id}`;
      const linkedCard = entityCard(this.catalog, ref.kind, ref.id, context);
      if (linkedCard !== undefined) linked[key] = linkedCard;
    }
    if (unresolved.size > 0) this.onUnresolved(`${kind}:${id}`, [...unresolved]);
    return { dataReleaseId: this.catalog.dataReleaseId, kind, id, card, linked };
  }
}
