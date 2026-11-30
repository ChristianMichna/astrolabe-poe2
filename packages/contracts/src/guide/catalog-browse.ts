import { z } from "zod";
import { EntityKind } from "../common/ids.js";
import { DataReleaseId } from "../common/version.js";
import { GuideEntityCard } from "./view.js";

/** Most hits one catalog search returns. */
export const CATALOG_BROWSE_MAX_LIMIT = 100;
/** Hits returned when a search names no limit. */
export const CATALOG_BROWSE_DEFAULT_LIMIT = 50;
/** Longest search text the server reads. */
export const CATALOG_BROWSE_MAX_TEXT = 100;

/**
 * Query of the catalog browser (server: GET /api/catalog/search). `q` matches the name or the
 * text lines of an entity, without regard to case; without `q` the entities of `kind` are listed
 * in name order.
 */
export const CatalogBrowseQuery = z.object({
  q: z.string().trim().max(CATALOG_BROWSE_MAX_TEXT).optional(),
  kind: EntityKind.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CATALOG_BROWSE_MAX_LIMIT)
    .default(CATALOG_BROWSE_DEFAULT_LIMIT),
});
export type CatalogBrowseQuery = z.infer<typeof CatalogBrowseQuery>;

/** One entity in the list: what the app prints before the reader opens its card. */
export const CatalogBrowseHit = z.object({
  kind: EntityKind,
  id: z.string().min(1),
  /**
   * The name the release gives, or for an entity without a name (a modifier) its first text line.
   * Absent when the release has neither, never replaced by the id.
   */
  label: z.string().min(1).optional(),
});
export type CatalogBrowseHit = z.infer<typeof CatalogBrowseHit>;

/** How many entities of a kind the catalog holds (the kinds the browser can show a card for). */
export const CatalogBrowseKind = z.object({
  kind: EntityKind,
  count: z.int().nonnegative(),
});
export type CatalogBrowseKind = z.infer<typeof CatalogBrowseKind>;

/** The answer of GET /api/catalog/search (contracts 0.49.0). */
export const CatalogBrowseList = z.object({
  /** The data release the catalog behind the answer belongs to. */
  dataReleaseId: DataReleaseId,
  /** Entities of every browsable kind in the release, to offer as filters. */
  kinds: z.array(CatalogBrowseKind),
  hits: z.array(CatalogBrowseHit),
  /** More entities match than `hits` lists. */
  truncated: z.boolean(),
});
export type CatalogBrowseList = z.infer<typeof CatalogBrowseList>;

/**
 * The answer of GET /api/catalog/:kind/:id: the card of the entity as the guide's hover cards
 * show it, plus the cards it points at (the nodes of an ascendancy), keyed `<kind>:<id>` like
 * `GuideView.entities`. Gem cards show the gem's first level and carry no guide level.
 */
export const CatalogBrowseEntry = z.object({
  dataReleaseId: DataReleaseId,
  kind: EntityKind,
  id: z.string().min(1),
  card: GuideEntityCard,
  linked: z.record(z.string().min(1), GuideEntityCard).default({}),
});
export type CatalogBrowseEntry = z.infer<typeof CatalogBrowseEntry>;
