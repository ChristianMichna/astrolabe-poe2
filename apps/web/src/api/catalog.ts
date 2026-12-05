import {
  AlternativesBrowseEntry,
  CatalogBrowseEntry,
  CatalogBrowseList,
} from "@astrolabe/contracts/guide";
import type { EntityKind } from "@astrolabe/contracts/common";
import { get } from "./guides";

/*
 * The catalog browser's two reads (F-05): search over the loaded data release and the card of
 * one entity. Both answers are checked against the contracts.
 */

export interface CatalogSearch {
  readonly q: string;
  readonly kind: EntityKind | undefined;
  /** Most hits to ask for. */
  readonly limit: number;
}

export const searchCatalog = (
  search: CatalogSearch,
  signal?: AbortSignal,
): Promise<CatalogBrowseList> => {
  const params = new URLSearchParams({ limit: String(search.limit) });
  if (search.q.trim() !== "") params.set("q", search.q.trim());
  if (search.kind !== undefined) params.set("kind", search.kind);
  return get(`/api/catalog/search?${params.toString()}`, CatalogBrowseList, signal);
};

export const loadCatalogEntry = (
  kind: string,
  id: string,
  signal?: AbortSignal,
): Promise<CatalogBrowseEntry> =>
  get(
    `/api/catalog/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`,
    CatalogBrowseEntry,
    signal,
  );

/** The alternatives page (F-27): what can take the place of a unique, gem or base. */
export const loadAlternatives = (
  ref: { kind: string; id: string },
  limit: number,
  signal?: AbortSignal,
): Promise<AlternativesBrowseEntry> =>
  get(
    `/api/alternatives/${encodeURIComponent(ref.kind)}/${encodeURIComponent(ref.id)}?limit=${String(limit)}`,
    AlternativesBrowseEntry,
    signal,
  );
