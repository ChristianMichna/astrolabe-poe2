import { useSyncExternalStore } from "react";

// Hash routing: the Electron shell loads the build from file://, where
// path-based routing has no server to fall back on.

export type RouteId =
  | "tree"
  | "editor"
  | "compare"
  | "design"
  | "plan"
  | "guide"
  | "about"
  | "catalog"
  | "alternatives"
  | "import"
  | "setup";

export interface NavLinkEntry {
  readonly id: RouteId;
  readonly label: string;
  readonly href: string;
  /** Needs the desktop shell (local server); hidden in a plain browser. */
  readonly desktopOnly?: boolean;
}

/** A drop-down of related pages; the bar shows one button instead of each page. */
export interface NavGroup {
  readonly group: string;
  readonly label: string;
  readonly items: readonly NavLinkEntry[];
}

export type NavEntry = NavLinkEntry | NavGroup;

export function isNavGroup(entry: NavEntry): entry is NavGroup {
  return "group" in entry;
}

/**
 * The top bar: what a player does every session stays one click away; the helper pages sit in
 * "Tools". The About page holds the version numbers and credits.
 */
export const NAV: readonly NavEntry[] = [
  { id: "guide", label: "Guides", href: "#/guide", desktopOnly: true },
  { id: "plan", label: "Plan", href: "#/plan", desktopOnly: true },
  { id: "import", label: "Import", href: "#/import", desktopOnly: true },
  {
    group: "tools",
    label: "Tools",
    items: [
      // The game data catalog (#/catalog) stays reachable by its route but has no tab (Christian,
      // 5.12.2026: hover cards show the game data well enough); the alternatives take its place.
      { id: "alternatives", label: "Alternatives", href: "#/alternatives", desktopOnly: true },
      { id: "editor", label: "Tree Editor", href: "#/editor", desktopOnly: true },
      { id: "compare", label: "Compare", href: "#/compare", desktopOnly: true },
      { id: "tree", label: "Passive Tree", href: "#/tree" },
      { id: "design", label: "Design System", href: "#/design" },
    ],
  },
  { id: "setup", label: "Connect Claude", href: "#/setup", desktopOnly: true },
  { id: "about", label: "About", href: "#/about" },
];

/** The bar's entries for this window; a drop-down with a single page left is that page's link. */
export function visibleNav(inDesktop: boolean): NavEntry[] {
  const shown: NavEntry[] = [];
  for (const entry of NAV) {
    if (!isNavGroup(entry)) {
      if (inDesktop || entry.desktopOnly !== true) shown.push(entry);
      continue;
    }
    const items = entry.items.filter((item) => inDesktop || item.desktopOnly !== true);
    if (items.length === 1 && items[0] !== undefined) shown.push(items[0]);
    else if (items.length > 1) shown.push({ ...entry, items });
  }
  return shown;
}

export function parseRoute(hash: string): RouteId {
  if (hash === "#/design") return "design";
  if (hash === "#/tree") return "tree";
  if (hash === "#/plan") return "plan";
  if (hash === "#/editor" || hash.startsWith("#/editor/")) return "editor";
  if (hash === "#/compare") return "compare";
  if (hash === "#/import") return "import";
  if (hash === "#/setup") return "setup";
  if (hash === "#/catalog" || hash.startsWith("#/catalog/")) return "catalog";
  if (hash === "#/alternatives" || hash.startsWith("#/alternatives/")) return "alternatives";
  // "#/credits" is the old address of the page, kept for saved links.
  if (hash === "#/about" || hash === "#/credits") return "about";
  // The guide list is the start page; unknown hashes land there too.
  return "guide";
}

/** The guide a `#/guide/<id>` route names; undefined for the list. */
export function guideIdOf(hash: string): string | undefined {
  const prefix = "#/guide/";
  if (!hash.startsWith(prefix)) return undefined;
  const id = decodeURIComponent(hash.slice(prefix.length));
  return id === "" ? undefined : id;
}

/** The entity a `<prefix><kind>/<id>` route names; undefined for the plain page. */
function entityRefOf(prefix: string, hash: string): { kind: string; id: string } | undefined {
  if (!hash.startsWith(prefix)) return undefined;
  const [kind, ...rest] = hash.slice(prefix.length).split("/");
  let id: string;
  try {
    id = decodeURIComponent(rest.join("/"));
  } catch {
    // A link that is not valid text names no entry; the page then shows its plain form.
    return undefined;
  }
  return kind === undefined || kind === "" || id === "" ? undefined : { kind, id };
}

/** The entity a `#/catalog/<kind>/<id>` route names; undefined for the plain catalog. */
export const catalogRefOf = (hash: string): { kind: string; id: string } | undefined =>
  entityRefOf("#/catalog/", hash);

/** The entity a `#/alternatives/<kind>/<id>` route names; undefined for the plain page. */
export const alternativesRefOf = (hash: string): { kind: string; id: string } | undefined =>
  entityRefOf("#/alternatives/", hash);

/** The link that opens the alternatives of an entity. */
export const alternativesHref = (ref: { kind: string; id: string }): string =>
  `#/alternatives/${ref.kind}/${encodeURIComponent(ref.id)}`;

/** The guide stage a `#/editor/<guideId>/<stageKey>` route opens; undefined for the plain editor. */
export function editorSourceOf(hash: string): { guideId: string; stageKey: string } | undefined {
  const prefix = "#/editor/";
  if (!hash.startsWith(prefix)) return undefined;
  const parts = hash.slice(prefix.length).split("/");
  if (parts.length !== 2) return undefined;
  try {
    const [guideId, stageKey] = parts.map(decodeURIComponent);
    return guideId === undefined || stageKey === undefined || guideId === "" || stageKey === ""
      ? undefined
      : { guideId, stageKey };
  } catch {
    // A link that is not valid text names no stage; the editor then opens empty.
    return undefined;
  }
}

/** The link that opens one guide stage in the tree editor. */
export function editorHref(guideId: string, stageKey: string): string {
  return `#/editor/${encodeURIComponent(guideId)}/${encodeURIComponent(stageKey)}`;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function useRoute(): RouteId {
  return useSyncExternalStore(
    subscribe,
    () => parseRoute(window.location.hash),
    () => "guide",
  );
}

/** The current guide id of the hash route, re-read when the hash changes. */
export function useGuideId(): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => guideIdOf(window.location.hash),
    () => undefined,
  );
}

function useHash(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => "",
  );
}

/** The catalog entity of the hash route, re-read when the hash changes. */
export function useCatalogRef(): { kind: string; id: string } | undefined {
  return catalogRefOf(useHash());
}

/** The entity of the alternatives route, re-read when the hash changes. */
export function useAlternativesRef(): { kind: string; id: string } | undefined {
  return alternativesRefOf(useHash());
}

/** The guide stage of the editor route, re-read when the hash changes. */
export function useEditorSource(): { guideId: string; stageKey: string } | undefined {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => "",
  );
  return editorSourceOf(hash);
}
