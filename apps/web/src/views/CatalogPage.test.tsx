import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { catalogRefOf, parseRoute } from "../shell/route";
import { EntityKind } from "@astrolabe/contracts/common";
import config from "../config/catalog-browser.json";
import { CatalogPage } from "./CatalogPage";

// Fantasy values: the page is checked, not the game's data.
const list = {
  dataReleaseId: "poe2-0.0+r1",
  kinds: [
    { kind: "gem", count: 2 },
    { kind: "mod", count: 1 },
  ],
  hits: [
    { kind: "gem", id: "gem-a", label: "Alpha Gem" },
    { kind: "mod", id: "mod-a" },
  ],
  truncated: true,
};
const entry = {
  dataReleaseId: "poe2-0.0+r1",
  kind: "gem",
  id: "gem-a",
  card: {
    kind: "gem",
    name: "Alpha Gem",
    gemKind: "skill",
    tags: [],
    level: 1,
    levelFromGuide: false,
    requirements: { attributes: {} },
    statSets: [],
    untranslated: 0,
  },
  linked: {},
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  // A desktop bridge makes the page talk to the (mocked) local server.
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
  window.location.hash = "#/catalog";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "astrolabe");
  window.location.hash = "";
});

describe("catalog routes", () => {
  it("knows the catalog and the entity a route names", () => {
    expect(parseRoute("#/catalog")).toBe("catalog");
    expect(parseRoute("#/catalog/gem/gem-a")).toBe("catalog");
    expect(catalogRefOf("#/catalog/gem/gem-a")).toEqual({ kind: "gem", id: "gem-a" });
    expect(catalogRefOf("#/catalog/gem/a%2Fb")).toEqual({ kind: "gem", id: "a/b" });
    expect(catalogRefOf("#/catalog")).toBeUndefined();
    expect(catalogRefOf("#/catalog/gem")).toBeUndefined();
  });

  it("treats a link with broken escapes as naming no entry, not as a crash", () => {
    expect(catalogRefOf("#/catalog/gem/%E0%A4%A")).toBeUndefined();
  });

  it("has a label for every kind of entity", () => {
    for (const kind of EntityKind.options) {
      if (kind === "passiveGroup" || kind === "statTranslation") continue; // no cards, not listed
      expect(Object.keys(config.kindLabels)).toContain(kind);
    }
  });
});

describe("catalog page in a browser", () => {
  it("says it needs the desktop app instead of failing requests", () => {
    Reflect.deleteProperty(window, "astrolabe");
    render(<CatalogPage />);
    expect(screen.getByText("The catalog needs the desktop app")).toBeTruthy();
  });
});

describe("catalog page", () => {
  it("lists hits with kinds and labels, marks a missing label, and says the list is cut", async () => {
    vi.stubGlobal("fetch", () => json(list));
    render(<CatalogPage />);
    await waitFor(() => expect(screen.getByText("Alpha Gem")).toBeTruthy());
    expect(screen.getByText("(no text in this release)")).toBeTruthy();
    expect(screen.getByText(/More entries match/)).toBeTruthy();
    expect(screen.getByText(/poe2-0.0\+r1/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Gems/ })).toBeTruthy();
  });

  it("asks the server for the kind a filter names", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(url);
      return json(list);
    });
    render(<CatalogPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Gems/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Gems/ }));
    await waitFor(() => expect(urls.some((u) => u.includes("kind=gem"))).toBe(true));
  });

  it("keeps the filters and the list while the next search runs and after it failed", async () => {
    let fail = false;
    vi.stubGlobal("fetch", () =>
      fail ? json({ error: { code: "internal", message: "Catalog unreadable" } }, 500) : json(list),
    );
    render(<CatalogPage />);
    await waitFor(() => expect(screen.getByText("Alpha Gem")).toBeTruthy());
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: /Modifiers/ }));
    await waitFor(() => expect(screen.getByText("Catalog unreadable")).toBeTruthy());
    // The way back to "All" and the earlier hits are still there.
    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    expect(screen.getByText("Alpha Gem")).toBeTruthy();
  });

  it("shows the card of the entry the route names", async () => {
    window.location.hash = "#/catalog/gem/gem-a";
    vi.stubGlobal("fetch", (url: string) =>
      url.startsWith("/api/catalog/search") ? json(list) : json(entry),
    );
    render(<CatalogPage />);
    await waitFor(() => expect(screen.getAllByText("Alpha Gem").length).toBeGreaterThan(1));
  });

  it("shows the server's reason when a search fails, no empty list", async () => {
    vi.stubGlobal("fetch", () =>
      json({ error: { code: "internal", message: "Catalog unreadable" } }, 500),
    );
    render(<CatalogPage />);
    await waitFor(() => expect(screen.getByText("Catalog unreadable")).toBeTruthy());
    // Nothing was shown before, so no empty list stands in for the failed answer.
    expect(screen.queryByRole("list")).toBeNull();
  });
});
