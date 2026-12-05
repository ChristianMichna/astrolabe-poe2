import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { NAV, alternativesHref, alternativesRefOf, isNavGroup, parseRoute } from "../shell/route";
import config from "../config/alternatives-browser.json";
import { AlternativesPage, propertyLabel, strengthOf } from "./AlternativesPage";

// Fantasy values: the page is checked, not the game's data.
const gemCard = (name: string) => ({
  kind: "gem",
  name,
  gemKind: "skill",
  tags: [],
  level: 1,
  levelFromGuide: false,
  requirements: { attributes: {} },
  statSets: [],
  untranslated: 0,
});
const list = {
  dataReleaseId: "poe2-0.0+r1",
  kinds: [{ kind: "gem", count: 3 }],
  hits: [{ kind: "gem", id: "gem-a", label: "Alpha Gem" }],
  truncated: false,
};
const { close, similar } = config.strength.gem;
const match = (id: string, name: string, score: number, extra: object = {}) => ({
  ref: { kind: "gem", id },
  name,
  score,
  card: gemCard(name),
  sameBase: false,
  sharedLines: [],
  sharedTags: [],
  sharedProperties: [],
  sharedMechanics: 0,
  ...extra,
});
const entry = {
  dataReleaseId: "poe2-0.0+r1",
  subject: { ref: { kind: "gem", id: "gem-a" }, name: "Alpha Gem", card: gemCard("Alpha Gem") },
  mechanics: "used",
  matches: [
    match("gem-b", "Beta Gem", close, {
      sharedLines: ["Fantasy line one"],
      sharedTags: ["fix_fire"],
      levelGap: -3,
    }),
    match("gem-c", "Gamma Gem", similar),
    match("gem-d", "Delta Gem", similar / 2),
  ],
  linked: {},
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
  window.location.hash = "#/alternatives";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "astrolabe");
  window.location.hash = "";
});

describe("alternatives routes and tab", () => {
  it("knows the page and the entity a route names", () => {
    expect(parseRoute("#/alternatives")).toBe("alternatives");
    expect(parseRoute("#/alternatives/uniqueItem/u-a")).toBe("alternatives");
    expect(alternativesRefOf("#/alternatives/uniqueItem/a%2Fb")).toEqual({
      kind: "uniqueItem",
      id: "a/b",
    });
    expect(alternativesRefOf("#/alternatives")).toBeUndefined();
    expect(alternativesHref({ kind: "gem", id: "a/b" })).toBe("#/alternatives/gem/a%2Fb");
  });

  it("shows the alternatives in the tab and keeps the game data catalog only as a route", () => {
    // The bar groups some pages in drop-downs; the pages are the entries and the group items.
    const ids = NAV.flatMap((n) => (isNavGroup(n) ? n.items : [n])).map((n) => n.id);
    expect(ids).toContain("alternatives");
    expect(ids).not.toContain("catalog");
    expect(parseRoute("#/catalog")).toBe("catalog");
  });
});

describe("match strength and labels", () => {
  it("sorts scores by the thresholds of their kind", () => {
    expect(strengthOf("gem", close)).toBe("close");
    expect(strengthOf("gem", similar)).toBe("similar");
    expect(strengthOf("gem", similar / 2)).toBe("loose");
  });

  it("puts property ids into words", () => {
    expect(propertyLabel("weapon.AttackRateBase")).toBe("attack rate base");
    expect(propertyLabel("requires:dex")).toBe("dex requirement");
  });
});

describe("alternatives page", () => {
  it("says it needs the desktop app instead of failing requests", () => {
    Reflect.deleteProperty(window, "astrolabe");
    render(<AlternativesPage />);
    expect(screen.getByText("Alternatives need the desktop app")).toBeTruthy();
  });

  it("searches the kind of the pressed tab", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(url);
      return json(list);
    });
    render(<AlternativesPage />);
    await waitFor(() => expect(urls.some((u) => u.includes("kind=uniqueItem"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Gems" }));
    await waitFor(() => expect(urls.some((u) => u.includes("kind=gem"))).toBe(true));
  });

  it("lists close and similar matches with their evidence and hides loose ones behind a button", async () => {
    window.location.hash = "#/alternatives/gem/gem-a";
    vi.stubGlobal("fetch", (url: string) =>
      url.startsWith("/api/catalog/search") ? json(list) : json(entry),
    );
    render(<AlternativesPage />);
    await waitFor(() => expect(screen.getByText("Alternatives to Alpha Gem")).toBeTruthy());
    expect(screen.getByText("Beta Gem")).toBeTruthy();
    expect(screen.getByText("Close match")).toBeTruthy();
    expect(screen.getByText("Gamma Gem")).toBeTruthy();
    expect(screen.getByText("Fantasy line one")).toBeTruthy();
    expect(screen.getByText(/Usable 3 levels earlier · Shared tags: fix_fire/)).toBeTruthy();
    expect(screen.queryByText("Delta Gem")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 loose match" }));
    expect(screen.getByText("Delta Gem")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Alternatives of Beta Gem" }).getAttribute("href"),
    ).toBe("#/alternatives/gem/gem-b");
    expect(screen.queryByText(/more, weaker matches/)).toBeNull();
  });

  it("says when the release has more matches than the page lists", async () => {
    window.location.hash = "#/alternatives/gem/gem-a";
    vi.stubGlobal("fetch", (url: string) =>
      url.startsWith("/api/catalog/search") ? json(list) : json({ ...entry, nextOffset: 30 }),
    );
    render(<AlternativesPage />);
    await waitFor(() => expect(screen.getByText(/more, weaker matches/)).toBeTruthy());
  });

  it("brings the tab of the route's kind along when the route changes", async () => {
    window.location.hash = "#/alternatives/gem/gem-a";
    vi.stubGlobal("fetch", (url: string) =>
      url.startsWith("/api/catalog/search") ? json(list) : json(entry),
    );
    render(<AlternativesPage />);
    expect(screen.getByRole("button", { name: "Gems" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Uniques" }));
    expect(screen.getByRole("button", { name: "Uniques" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    window.location.hash = "#/alternatives/baseItem/base-a";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Base items" }).getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
  });

  it("says so when nothing is close enough, and shows the server's reason on failure", async () => {
    window.location.hash = "#/alternatives/gem/gem-a";
    let fail = false;
    vi.stubGlobal("fetch", (url: string) =>
      url.startsWith("/api/catalog/search")
        ? json(list)
        : fail
          ? json({ error: { code: "unknown_run", message: "No such gem" } }, 404)
          : json({ ...entry, matches: [] }),
    );
    const { unmount } = render(<AlternativesPage />);
    await waitFor(() => expect(screen.getByText(/similar enough to count/)).toBeTruthy());
    unmount();
    fail = true;
    render(<AlternativesPage />);
    await waitFor(() => expect(screen.getByText("No such gem")).toBeTruthy());
  });
});
