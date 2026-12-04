import { useSyncExternalStore } from "react";

// Hash routing: the Electron shell loads the build from file://, where
// path-based routing has no server to fall back on.

export type RouteId =
  "tree" | "design" | "plan" | "guide" | "credits" | "catalog" | "import" | "setup";

export interface NavEntry {
  readonly id: RouteId | "crafting";
  readonly label: string;
  readonly href?: string;
  /** Not built yet; shown so the structure of the app is visible. */
  readonly upcoming?: boolean;
  /** Needs the desktop shell (local server); hidden in a plain browser. */
  readonly desktopOnly?: boolean;
}

export const NAV: readonly NavEntry[] = [
  { id: "plan", label: "Plan", href: "#/plan", desktopOnly: true },
  { id: "setup", label: "Connect Claude", href: "#/setup", desktopOnly: true },
  { id: "guide", label: "Guide", href: "#/guide", desktopOnly: true },
  { id: "catalog", label: "Catalog", href: "#/catalog", desktopOnly: true },
  { id: "import", label: "Import", href: "#/import", desktopOnly: true },
  { id: "tree", label: "Passive Tree", href: "#/tree" },
  { id: "crafting", label: "Crafting", upcoming: true },
  { id: "design", label: "Design System", href: "#/design" },
];

export function parseRoute(hash: string): RouteId {
  if (hash === "#/design") return "design";
  if (hash === "#/tree") return "tree";
  if (hash === "#/plan") return "plan";
  if (hash === "#/import") return "import";
  if (hash === "#/setup") return "setup";
  if (hash === "#/catalog" || hash.startsWith("#/catalog/")) return "catalog";
  if (hash === "#/credits") return "credits";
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

/** The entity a `#/catalog/<kind>/<id>` route names; undefined for the plain catalog. */
export function catalogRefOf(hash: string): { kind: string; id: string } | undefined {
  const prefix = "#/catalog/";
  if (!hash.startsWith(prefix)) return undefined;
  const [kind, ...rest] = hash.slice(prefix.length).split("/");
  let id: string;
  try {
    id = decodeURIComponent(rest.join("/"));
  } catch {
    // A link that is not valid text names no entry; the page then shows the plain catalog.
    return undefined;
  }
  return kind === undefined || kind === "" || id === "" ? undefined : { kind, id };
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

/** The catalog entity of the hash route, re-read when the hash changes. */
export function useCatalogRef(): { kind: string; id: string } | undefined {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => "",
  );
  return catalogRefOf(hash);
}
