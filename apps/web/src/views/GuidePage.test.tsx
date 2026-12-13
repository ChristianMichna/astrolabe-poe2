import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../App";
import { guideIdOf, parseRoute } from "../shell/route";
import { publishedGuide } from "../fixtures/guide-fixture";
import { craftingDisplay } from "./GuideCrafting";

const GUIDE_ID = publishedGuide.metadata.guideId;

// The page hides crafting plans by default; most tests here exercise them, so they switch them on.
beforeEach(() => {
  craftingDisplay.shown = true;
});

afterEach(() => {
  craftingDisplay.shown = false;
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/** Opens the crafting plan of the picked gear slot (plans live in the gear view). */
async function openCraftingPlan(): Promise<void> {
  fireEvent.click((await screen.findAllByRole("button", { name: /Crafting plan/ }))[0] as Element);
}

const view = {
  guide: publishedGuide,
  catalogReleaseId: publishedGuide.metadata.dataReleaseId,
  current: true,
  gear: [
    {
      budgetTier: "tier-a",
      slot: "FixtureSlot",
      target: {
        kind: "unique",
        name: "Fixture Unique Name",
        baseName: "Fixture Base",
        itemClass: "fixture_class",
        implicits: [{ modId: "Fixture/Implicit", text: "Implicit text" }],
        explicits: [{ text: "Unique line" }, { modId: "Fixture/NoText" }],
      },
      alternatives: [null],
    },
  ],
  names: {
    "gem:Fixture/Gems/Main": "Main Skill",
    "ascendancy:fixture_asc": "Fixture Ascendancy",
    "gem:Fixture/Gems/Support": "Support Skill",
  },
  results: {
    "calc-1": {
      calcId: "calc-1",
      pobVersion: "v9.9.9",
      dataReleaseId: publishedGuide.metadata.dataReleaseId,
      calcProfile: "default",
      inputHash: "a".repeat(64),
      computedAt: "2026-01-01T00:00:00Z",
      stats: { FixtureStatA: 1234.5 },
      warnings: [],
      unsupportedMods: [],
    },
  },
  unresolved: ["passiveNode:fixture_node_1"],
};

describe("route", () => {
  it("knows the guide list and one guide", () => {
    expect(parseRoute("#/guide")).toBe("guide");
    expect(parseRoute(`#/guide/${GUIDE_ID}`)).toBe("guide");
    expect(guideIdOf("#/guide")).toBeUndefined();
    expect(guideIdOf("#/guide/")).toBeUndefined();
    expect(guideIdOf("#/guide/a%20b")).toBe("a b");
  });
});

describe("guide list", () => {
  // The list needs the desktop app; in a plain browser it only says so (App.test.tsx).
  beforeEach(() => {
    window.astrolabe = {
      getStatus: () =>
        Promise.resolve({
          appVersion: "0.0.0",
          server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-1.0.0+r1" },
          update: { state: "idle" },
          data: { state: "idle" },
          patch: { state: "unknown" },
        }),
      onStatus: () => () => undefined,
    } as never;
  });
  afterEach(() => {
    delete window.astrolabe;
  });

  it("lists guides with names and says which one cannot be read", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        guides: [
          {
            guideId: GUIDE_ID,
            dataReleaseId: publishedGuide.metadata.dataReleaseId,
            generatedAt: "2026-01-01T00:00:00Z",
            ascendancyId: "fixture_asc",
            ascendancyName: "Fixture Ascendancy",
            mainSkillId: "Fixture/Gems/Main",
            current: false,
            origin: "imported",
            mode: { hardcore: false, ssf: false },
          },
          { guideId: "broken-guide-id", error: "The stored guide cannot be read." },
        ],
        archived: [],
      }),
    );
    window.location.hash = "#/guide";
    render(<App />);
    expect(await screen.findByText("Fixture Ascendancy")).toBeTruthy();
    // no name for the skill: the id stays visible instead of a made-up name
    expect(screen.getByText(/Fixture\/Gems\/Main/)).toBeTruthy();
    expect(screen.getByText("Older game data")).toBeTruthy();
    expect(screen.getByText("Imported file")).toBeTruthy();
    expect(screen.getByText("The stored guide cannot be read.")).toBeTruthy();
  });

  it("marks no file origin on a guide made by a run", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        guides: [
          {
            guideId: GUIDE_ID,
            dataReleaseId: publishedGuide.metadata.dataReleaseId,
            generatedAt: "2026-01-01T00:00:00Z",
            ascendancyId: "fixture_asc",
            ascendancyName: "Fixture Ascendancy",
            mainSkillId: "Fixture/Gems/Main",
            current: true,
            origin: "run",
            mode: { hardcore: false, ssf: false },
          },
        ],
      }),
    );
    window.location.hash = "#/guide";
    render(<App />);
    expect(await screen.findByText("Fixture Ascendancy")).toBeTruthy();
    expect(screen.queryByText("Imported file")).toBeNull();
  });

  it("keeps older copies and outdated guides in a closed archive instead of the list", async () => {
    const base = {
      dataReleaseId: publishedGuide.metadata.dataReleaseId,
      ascendancyId: "fixture_asc",
      ascendancyName: "Fixture Ascendancy",
      mainSkillId: "Fixture/Gems/Main",
      mainSkillName: "Main Skill",
      origin: "run",
      mode: { hardcore: false, ssf: false },
    };
    vi.stubGlobal("fetch", () =>
      json({
        guides: [{ ...base, guideId: "new", generatedAt: "2026-11-29T10:00:00Z", current: true }],
        archived: [
          {
            ...base,
            guideId: "old",
            generatedAt: "2026-11-20T10:00:00Z",
            current: true,
            reason: "superseded",
            supersededBy: "new",
          },
          {
            ...base,
            guideId: "stale",
            mainSkillName: "Other Skill",
            generatedAt: "2026-11-10T10:00:00Z",
            current: false,
            reason: "older-data",
          },
        ],
      }),
    );
    window.location.hash = "#/guide";
    render(<App />);
    const archive = (await screen.findByText(/Earlier versions and older game data \(2\)/)).closest(
      "details",
    );
    expect(archive).not.toBeNull();
    expect(archive?.open).toBe(false);
    expect(screen.getByText(/Nothing here was deleted/)).toBeTruthy();
    expect(
      within(archive as HTMLElement).getByText("Replaced by another guide of the same build"),
    ).toBeTruthy();
    expect(within(archive as HTMLElement).getByText("Older game data")).toBeTruthy();
    // The main list holds exactly the one current guide; the archived guides still open.
    const links = screen
      .getAllByRole("link")
      .filter((a) => a.getAttribute("href")?.startsWith("#/guide/"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "#/guide/new",
      "#/guide/old",
      "#/guide/stale",
    ]);
    expect(screen.queryByText("No guide yet")).toBeNull();
  });

  it("opens the archive and says why when no guide is on the current game data", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        guides: [],
        archived: [
          {
            guideId: "stale",
            dataReleaseId: publishedGuide.metadata.dataReleaseId,
            generatedAt: "2026-11-10T10:00:00Z",
            ascendancyId: "fixture_asc",
            ascendancyName: "Fixture Ascendancy",
            mainSkillId: "Fixture/Gems/Main",
            current: false,
            origin: "run",
            mode: { hardcore: true, ssf: false },
            reason: "older-data",
          },
        ],
      }),
    );
    window.location.hash = "#/guide";
    render(<App />);
    expect(await screen.findByText("No guide on the current game data")).toBeTruthy();
    expect(screen.queryByText("No guide yet")).toBeNull();
    expect(screen.getByText("Hardcore")).toBeTruthy();
    const archive = screen.getByText(/Earlier versions and older game data/).closest("details");
    expect(archive?.open).toBe(true);
  });

  it("says where an imported guide went when it landed in the archive", async () => {
    const item = {
      dataReleaseId: publishedGuide.metadata.dataReleaseId,
      generatedAt: "2026-11-10T10:00:00Z",
      ascendancyId: "fixture_asc",
      ascendancyName: "Fixture Ascendancy",
      mainSkillId: "Fixture/Gems/Main",
      current: true,
      origin: "imported",
      mode: { hardcore: false, ssf: false },
    };
    let imported = false;
    const newer = {
      ...item,
      guideId: "newer",
      origin: "run",
      generatedAt: "2026-11-29T10:00:00Z",
    };
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/guides/import" && init?.method === "POST") {
        imported = true;
        return json({ guideId: "imported-one" }, 201);
      }
      return json({
        guides: [newer],
        archived: imported
          ? [{ ...item, guideId: "imported-one", reason: "superseded", supersededBy: "newer" }]
          : [],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    window.location.hash = "#/guide";
    render(<App />);
    await screen.findByText("Fixture Ascendancy");
    expect(screen.queryByText("The imported guide is in the archive")).toBeNull();
    const input = screen.getByLabelText("Guide file") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["{}"], "guide.json", { type: "application/json" })] },
    });
    expect(await screen.findByText("The imported guide is in the archive")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe(
      "#/guide/imported-one",
    );
  });

  it("keeps a guide of an older release in the list when its patch check confirmed it", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        guides: [
          {
            guideId: GUIDE_ID,
            dataReleaseId: publishedGuide.metadata.dataReleaseId,
            generatedAt: "2026-11-27T10:00:00Z",
            ascendancyId: "fixture_asc",
            ascendancyName: "Fixture Ascendancy",
            mainSkillId: "Fixture/Gems/Main",
            current: false,
            carriedOver: {
              fromReleaseId: publishedGuide.metadata.dataReleaseId,
              verdict: "unaffected",
              checkedAt: "2026-11-29T10:00:00Z",
            },
            origin: "imported",
            mode: { hardcore: false, ssf: false },
          },
        ],
        archived: [],
      }),
    );
    window.location.hash = "#/guide";
    render(<App />);
    expect(await screen.findByText("Checked for the current patch")).toBeTruthy();
    expect(screen.queryByText("Older game data")).toBeNull();
    expect(screen.queryByText("No guide on the current game data")).toBeNull();
  });

  it("follows the running check of the saved guides and reads the list again when it ends", async () => {
    const item = {
      dataReleaseId: publishedGuide.metadata.dataReleaseId,
      generatedAt: "2026-11-10T10:00:00Z",
      ascendancyId: "fixture_asc",
      ascendancyName: "Fixture Ascendancy",
      mainSkillId: "Fixture/Gems/Main",
      current: false,
      origin: "imported",
      mode: { hardcore: false, ssf: false },
    };
    let checkReads = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.stubGlobal("fetch", (url: string) => {
        if (url === "/api/guides/patch-status") {
          checkReads += 1;
          return json({
            enabled: true,
            releaseId: publishedGuide.metadata.dataReleaseId,
            running: checkReads === 1,
            guides: [],
          });
        }
        // While the check runs the guide is archived; afterwards it is confirmed.
        return json(
          checkReads <= 1
            ? { guides: [], archived: [{ ...item, guideId: "old", reason: "older-data" }] }
            : {
                guides: [
                  {
                    ...item,
                    guideId: "old",
                    carriedOver: {
                      fromReleaseId: item.dataReleaseId,
                      verdict: "unaffected",
                      checkedAt: "2026-11-29T10:00:00Z",
                    },
                  },
                ],
                archived: [],
              },
        );
      });
      window.location.hash = "#/guide";
      render(<App />);
      expect(await screen.findByText("Checking the saved guides")).toBeTruthy();
      expect(await screen.findByText("No guide on the current game data")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3500);
      expect(await screen.findByText("Checked for the current patch")).toBeTruthy();
      expect(screen.queryByText("Checking the saved guides")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the server's error", async () => {
    vi.stubGlobal("fetch", () =>
      json(
        { error: { code: "invalid_request", message: "Listing guides needs the run store." } },
        400,
      ),
    );
    window.location.hash = "#/guide";
    render(<App />);
    expect(await screen.findByText("Listing guides needs the run store.")).toBeTruthy();
  });
});

describe("guide page", () => {
  it("shows names, numbers from the stored calculation and what is missing", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(() => json(view));
    vi.stubGlobal("fetch", fetchMock);
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Fixture Ascendancy: Main Skill",
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/guides/${GUIDE_ID}/view`);
    // the fixture's calc segment resolves to the stored value
    expect(screen.getAllByText("1,235").length).toBeGreaterThan(0);
    expect(screen.getByText(/passiveNode:fixture_node_1/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as .build file" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export Markdown" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Level 1–10/ })).toBeTruthy();
  });

  it("lists Further reading in the section rail only for a guide with research", async () => {
    const finding = {
      id: "fixture-page",
      section: "faq",
      topic: "Fixture topic",
      claim: [{ type: "text", text: "Fixture claim." }],
      source: {
        url: "https://example.test/page",
        title: "Fixture page",
        retrievedAt: "2026-12-01T00:00:00Z",
      },
      entities: [],
    };
    const researched = { ...view, guide: { ...publishedGuide, research: [finding] } };
    vi.stubGlobal("fetch", () => json(researched));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container, unmount } = render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const rail = screen.getByRole("navigation", { name: "Guide sections" });
    expect(
      within(rail)
        .getByRole("link", { name: /Further reading/ })
        .getAttribute("href"),
    ).toBe("#guide-further-reading");
    expect(container.querySelector("#guide-further-reading")?.textContent).toContain(
      "Fixture page",
    );
    unmount();
    vi.stubGlobal("fetch", () => json(view));
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const plain = screen.getByRole("navigation", { name: "Guide sections" });
    expect(within(plain).queryByRole("link", { name: /Further reading/ })).toBeNull();
  });

  it("puts the numbers of the chosen stage in the rail with the exports, outside the stage text", async () => {
    vi.stubGlobal("fetch", () => json(view));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const rail = screen.getByRole("complementary", { name: "Build file and numbers" });
    expect(rail.querySelector(".stage__numbers")?.textContent).toContain("Numbers");
    expect(within(rail).getByRole("button", { name: "Save as .build file" })).toBeTruthy();
    const panel = container.querySelector("#guide-stages .ef-tabs__panel") as HTMLElement;
    expect(within(panel).queryByText("Numbers")).toBeNull();
  });

  it("orders the sections like a build site and keeps the stage picker under the index", async () => {
    vi.stubGlobal("fetch", () => json(view));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const ids = [...container.querySelectorAll(".guide-main > section[id^='guide-']")].map(
      (s) => s.id,
    );
    const order = ["guide-summary", "guide-gear", "guide-gems", "guide-playstyle"];
    expect(ids.filter((id) => order.includes(id))).toEqual(order);
    expect(ids.indexOf("guide-tree")).toBeLessThan(ids.indexOf("guide-stages"));
  });

  it("names ascendancy, skill and patch as tags under the title and numbers the index", async () => {
    vi.stubGlobal("fetch", () => json(view));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const tags = within(screen.getByRole("list", { name: "Build" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(tags.slice(0, 2)).toEqual(["Fixture Ascendancy", "Main Skill"]);
    const patch = tags.find((t) => t?.startsWith("Patch "));
    // a patch tag only for a release id of the usual form, and never the raw id
    expect(patch === undefined || !patch.includes("+")).toBe(true);
    const index = screen.getByRole("navigation", { name: "Guide sections" });
    expect(within(index).getByRole("link", { name: /Overview/ }).textContent).toMatch(/^1\./);
  });

  it("marks each name in the text with its kind, so the page can colour it", async () => {
    vi.stubGlobal("fetch", () => json(view));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    const kinds = [...container.querySelectorAll(".guide-entity[data-kind]")].map((e) =>
      e.getAttribute("data-kind"),
    );
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds).toContain("gem");
  });

  it("shows an unavailable calculation as its stat name, never as a number", async () => {
    vi.stubGlobal("fetch", () => json({ ...view, results: {}, unresolved: ["calc:calc-1"] }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect((await screen.findAllByText("FixtureStatA")).length).toBeGreaterThan(0);
    expect(screen.queryByText("1,235")).toBeNull();
  });

  it("shows the gear plan's items with catalog texts and says what is unknown", async () => {
    vi.stubGlobal("fetch", () => json(view));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    // The paper doll holds the card for hovering and the selected slot shows it again below.
    expect((await screen.findAllByText("Fixture Unique Name")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Implicit text").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unique line").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Unknown modifier \(Fixture\/NoText\)/).length).toBeGreaterThan(0);
  });

  it("names alternative items in one line each and shows their card only on pointing", async () => {
    const alt = {
      kind: "crafted",
      rarityId: "rare",
      rarityName: "Rare",
      baseName: "Fixture Alt Base",
      itemClass: "fixture_class",
      implicits: [],
      explicits: [{ text: "Alt line" }],
    };
    const [entry] = view.gear;
    vi.stubGlobal("fetch", () => json({ ...view, gear: [{ ...entry, alternatives: [alt] }] }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    const group = await screen.findByRole("group", { name: /alternatives and upgrades/ });
    expect(within(group).getByText("1 alternative item")).toBeTruthy();
    const name = within(group).getByText("Fixture Alt Base");
    expect(within(group).queryByText("Alt line")).toBeNull();
    fireEvent.focus(name.closest("[tabindex]") ?? name);
    expect(await screen.findByText("Alt line")).toBeTruthy();
  });

  it("shows the crafting flow with uncalibrated numbers as such and measured ones with their source", async () => {
    const measuredStep = {
      ...publishedGuide.crafting[0]?.steps[0],
      successChance: {
        status: "ok",
        value: 0.25,
        source: {
          kind: "derived",
          formula: "crafting.chance",
          formulaVersion: "1",
          inputs: [
            {
              kind: "market",
              provider: "fixture",
              league: "Fixture",
              fetchedAt: "2026-01-01T00:00:00Z",
              confidence: "high",
            },
          ],
        },
      },
    };
    const guide = {
      ...publishedGuide,
      crafting: [{ ...publishedGuide.crafting[0], steps: [measuredStep] }],
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    await openCraftingPlan();
    expect(await screen.findByText("Step 1")).toBeTruthy();
    expect(screen.getAllByText("25.0").length).toBeGreaterThan(0);
    // The source of a number is its tooltip, not text on the page.
    expect(
      document.querySelector('[title*="Derived · crafting.chance v1; market Fixture"]'),
    ).not.toBeNull();
    expect(screen.getAllByText(/On failure: go to step 1/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Some numbers are not available/).length).toBeGreaterThan(0);
  });

  it("shows the chance of the whole plan, and says so for a guide that has none", async () => {
    const derived = {
      kind: "derived",
      formula: "crafting.plan",
      formulaVersion: "1",
      inputs: [
        {
          kind: "gamedata",
          dataReleaseId: publishedGuide.metadata.dataReleaseId,
          entity: { kind: "mod", id: "FixtureMod1" },
          field: "/spawnWeights/0/weight",
        },
      ],
    };
    const withPlan = {
      ...publishedGuide,
      crafting: [
        {
          ...publishedGuide.crafting[0],
          successChance: { status: "ok", value: 0.015, source: derived },
          expectedAttempts: { status: "ok", value: 65, source: derived },
        },
      ],
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide: withPlan }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    await openCraftingPlan();
    expect((await screen.findAllByText("Chance")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.5").length).toBeGreaterThan(0);
    expect(screen.getAllByText("65.0").length).toBeGreaterThan(0);
    cleanup();

    const older = {
      ...publishedGuide,
      crafting: [{ ...publishedGuide.crafting[0], successChance: undefined }],
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide: older }));
    render(<App />);
    await openCraftingPlan();
    expect((await screen.findAllByText(/Some numbers are not available/)).length).toBeGreaterThan(
      0,
    );
    expect(
      document.querySelector('[title*="written before the chance of the whole plan was measured"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Chance")).toBeNull();
    cleanup();

    const tiny = {
      ...withPlan,
      crafting: [
        {
          ...withPlan.crafting[0],
          successChance: { status: "ok", value: 0.00001, source: derived },
        },
      ],
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide: tiny }));
    render(<App />);
    await openCraftingPlan();
    expect((await screen.findAllByText(/below 0\.1% per attempt/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Chance")).toBeNull();
  });

  it("shows a failed crafting number as an error, not as 0", async () => {
    const failedStep = {
      ...publishedGuide.crafting[0]?.steps[0],
      expectedCost: {
        status: "failed",
        error: { code: "price_failed", message: "Price lookup failed." },
      },
    };
    const guide = {
      ...publishedGuide,
      crafting: [{ ...publishedGuide.crafting[0], steps: [failedStep] }],
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    await openCraftingPlan();
    expect((await screen.findAllByText(/Price lookup failed\./)).length).toBeGreaterThan(0);
  });

  it("says when the tree data cannot be loaded", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/api/tree")
        ? json({ error: { code: "internal", message: "Tree is down." } }, 500)
        : json(view),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/Tree is down\./)).toBeTruthy();
  });

  it("says that the node pictures are missing and keeps the tree", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/api/tree")
        ? json({
            dataReleaseId: view.catalogReleaseId,
            passiveNodes: [],
            passiveGroups: [],
            skipped: [],
          })
        : url.includes("/api/tree/icons")
          ? json({ error: { code: "icons_unavailable", message: "No sheets here." } }, 503)
          : json(view),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/Node pictures are not available/)).toBeTruthy();
    expect(screen.getByText(/No sheets here\./)).toBeTruthy();
    // the backdrop failed too; the one notice covers both
    expect(screen.queryByText(/Tree connections and background are not available/)).toBeNull();
  });

  it("does not draw a tree of another release than the guide was read with", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/api/tree")
        ? json({
            dataReleaseId: "poe2-0.0.1+r1",
            passiveNodes: [],
            passiveGroups: [],
            skipped: [],
          })
        : json(view),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/The game data changed/)).toBeTruthy();
  });

  it("shows the engine numbers of a stage with their source and says what is missing", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [{ ...stage, act: 2, calcs: { mapping: { status: "ok", calcId: "calc-1" } } }],
      },
    };
    const result = {
      ...view.results["calc-1"],
      stats: { CombinedDPS: 4321, TotalEHP: 8765 },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide, results: { "calc-1": result } }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("4,321")).toBeTruthy();
    expect(screen.getByText("8,765")).toBeTruthy();
    expect(screen.getByText(/Act 2 · Level 1–10/)).toBeTruthy();
    // A stat the result does not contain is uncalibrated, not 0.
    expect(screen.getByText(/did not report SpiritUnreserved/)).toBeTruthy();
  });

  it("lists the lines Path of Building does not calculate with the item or passive behind them", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [
          {
            ...stage,
            calcs: {
              mapping: { status: "ok", calcId: "calc-1" },
              pinnacle: { status: "ok", calcId: "calc-old" },
            },
          },
        ],
      },
    };
    const sourced = {
      ...view.results["calc-1"],
      unsupportedMods: ["Fixture item line", "Fixture passive line"],
      unsupportedModSources: [
        {
          line: "Fixture item line",
          sources: [
            { kind: "item", slot: "FixtureSlot" },
            { kind: "item", slot: "Jewel 7" },
          ],
        },
        {
          line: "Fixture passive line",
          sources: [
            { kind: "passive", nodeId: "101" },
            { kind: "passive", nodeId: "102" },
          ],
        },
      ],
    };
    // A result stored before sources were recorded.
    const old = {
      ...view.results["calc-1"],
      calcId: "calc-old",
      unsupportedMods: ["Fixture item line", "Fixture old line"],
    };
    vi.stubGlobal("fetch", () =>
      json({
        ...view,
        guide,
        names: {
          ...view.names,
          "passiveNode:101": "Fixture Passive Name",
          "uniqueItem:Fixture Unique": "Fixture Unique Name",
        },
        results: { "calc-1": sourced, "calc-old": old },
      }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("Not calculated")).toBeTruthy();
    expect(screen.getByText(/numbers of this stage leave\s+them out/)).toBeTruthy();
    // An equipped item is named by its catalog name with its slot; a slot without an item stays a slot.
    expect(screen.getByText("Fixture item line").parentElement?.textContent).toContain(
      "from item Fixture Unique Name (FixtureSlot), item in Jewel 7",
    );
    const passive = screen.getByText("Fixture passive line").parentElement?.textContent;
    expect(passive).toContain("from passive Fixture Passive Name");
    // A passive the catalog does not name is shown by its id, not dropped.
    expect(passive).toContain(", passive 102");
    expect(screen.getByText("Fixture old line").parentElement?.textContent).toContain(
      "source not recorded",
    );
  });

  it("shows no list when Path of Building calculates every line of the stage", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [{ ...stage, calcs: { mapping: { status: "ok", calcId: "calc-1" } } }],
      },
    };
    const result = { ...view.results["calc-1"], stats: { CombinedDPS: 4321 } };
    vi.stubGlobal("fetch", () => json({ ...view, guide, results: { "calc-1": result } }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("4,321")).toBeTruthy();
    expect(screen.queryByText("Not calculated")).toBeNull();
  });

  it("shows the minion damage instead of the player's own 0 for a minion build", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [{ ...stage, calcs: { mapping: { status: "ok", calcId: "calc-1" } } }],
      },
    };
    const result = {
      ...view.results["calc-1"],
      stats: { CombinedDPS: 0, MinionCombinedDPS: 1234, TotalEHP: 8765 },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide, results: { "calc-1": result } }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("1,234")).toBeTruthy();
    expect(screen.getByText("Minion damage per second", { selector: "dt" })).toBeTruthy();
    expect(screen.queryByText("Damage per second", { selector: "dt" })).toBeNull();
  });

  it("keeps the player's damage row and hides the minion row without minion stats", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [{ ...stage, calcs: { mapping: { status: "ok", calcId: "calc-1" } } }],
      },
    };
    const result = { ...view.results["calc-1"], stats: { CombinedDPS: 4321, TotalEHP: 8765 } };
    vi.stubGlobal("fetch", () => json({ ...view, guide, results: { "calc-1": result } }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("Damage per second", { selector: "dt" })).toBeTruthy();
    expect(screen.queryByText("Minion damage per second", { selector: "dt" })).toBeNull();
  });

  it("shows a failed or missing calculation of a stage as an error", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [
          {
            ...stage,
            calcs: {
              mapping: { status: "failed", error: { code: "x", message: "Worker timed out." } },
            },
          },
        ],
      },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect((await screen.findAllByText(/Worker timed out\./)).length).toBeGreaterThan(0);
  });

  it("shows the refunded passives of an accepted respec without a cost", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: { stages: [{ ...stage, respecs: ["fixture_node_1"] }] },
    };
    vi.stubGlobal("fetch", () =>
      json({
        ...view,
        guide,
        names: { ...view.names, "passiveNode:fixture_node_1": "Fixture Notable" },
        unresolved: [],
      }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    const title = await screen.findByText("Respec at the start of this stage");
    const callout = title.closest(".ef-callout");
    expect(callout).not.toBeNull();
    expect(within(callout as HTMLElement).getByText("Fixture Notable")).toBeTruthy();
    expect(screen.queryByText(/Respec ·/)).toBeNull();
  });

  it("names the ascendancy nodes a stage adds as its trial, in order", async () => {
    const stage = publishedGuide.progression.stages[0];
    if (stage === undefined) throw new Error("the fixture guide has no stage");
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [
          {
            ...stage,
            state: {
              ...stage.state,
              tree: { ...stage.state.tree, ascendancy: ["asc_a", "asc_b"] },
            },
          },
        ],
      },
    };
    vi.stubGlobal("fetch", () =>
      json({
        ...view,
        guide,
        names: {
          ...view.names,
          "passiveNode:asc_a": "First Ascendancy Node",
          "passiveNode:asc_b": "Second Ascendancy Node",
        },
        unresolved: [],
      }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    const line = await screen.findByTestId("stage-ascendancy");
    expect(line.textContent).toBe(
      "Ascendancy trial: take First Ascendancy Node, then Second Ascendancy Node (2 ascendancy points so far).",
    );
  });

  it("marks a result of another release as outdated and shows the cost of a respec", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: {
        stages: [
          {
            ...stage,
            calcs: { mapping: { status: "ok", calcId: "calc-1" } },
            respecCost: {
              status: "ok",
              value: { amount: 2.5, currencyItemId: "Fixture/Items/Currency" },
              source: {
                kind: "market",
                provider: "fixture",
                league: "Fixture",
                fetchedAt: "2026-01-01T00:00:00Z",
                confidence: "high",
              },
            },
          },
        ],
      },
    };
    const result = {
      ...view.results["calc-1"],
      dataReleaseId: "poe2-0.0.1+r1",
      stats: { CombinedDPS: 4321, TotalEHP: 98765, SpiritUnreserved: 60 },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide, results: { "calc-1": result } }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("4,321")).toBeTruthy();
    expect(screen.getByText("98,765")).toBeTruthy();
    // Three outdated numbers in the stage's numbers carry one note and one source line.
    const numbers = screen.getByRole("heading", { name: "Numbers" }).closest("section");
    expect(numbers).not.toBeNull();
    expect(within(numbers as HTMLElement).getAllByText("Outdated after patch")).toHaveLength(1);
    expect(within(numbers as HTMLElement).getAllByText(/^PoB .* · /)).toHaveLength(1);
    expect(screen.getByText("2.5")).toBeTruthy();
    // A stage whose respec check ran carries no hint.
    expect(screen.queryByText("Respec check could not be calculated for this stage")).toBeNull();
    // Without `respecDeclined` the stage shows no declined respec.
    expect(screen.queryByText("Respec considered, previous tree kept")).toBeNull();
  });

  describe("a respec the stage considered and declined", () => {
    const stage = publishedGuide.progression.stages[0];
    const pob = (calcId: string) => ({
      kind: "pob",
      pobVersion: "v9.9.9",
      dataReleaseId: publishedGuide.metadata.dataReleaseId,
      calcProfile: "mapping",
      calcId,
    });
    const okGain = {
      status: "ok",
      value: 0.034,
      source: {
        kind: "derived",
        formula: "respec.gain",
        formulaVersion: "1",
        inputs: [pob("calc-1"), pob("calc-2")],
      },
    };
    const declinedGuide = (gain: unknown) => ({
      ...publishedGuide,
      progression: {
        stages: [
          {
            ...stage,
            calcs: { mapping: { status: "ok", calcId: "calc-1" } },
            respecDeclined: {
              reasons: ["gain_below_threshold", "refund_too_large"],
              metric: "CombinedDPS",
              refunds: ["fixture_node_1"],
              alternative: { calcs: { mapping: { status: "ok", calcId: "calc-2" } } },
              gain,
            },
          },
        ],
      },
    });
    const result = (calcId: string, dps: number) => ({
      ...view.results["calc-1"],
      calcId,
      calcProfile: "mapping",
      stats: { CombinedDPS: dps },
    });
    const declinedView = (gain: unknown, results: Record<string, unknown>) => ({
      ...view,
      guide: declinedGuide(gain),
      names: { ...view.names, "passiveNode:fixture_node_1": "Fixture Notable" },
      unresolved: [],
      results,
    });
    async function note(body: unknown): Promise<HTMLElement> {
      vi.stubGlobal("fetch", () => json(body));
      window.location.hash = `#/guide/${GUIDE_ID}`;
      render(<App />);
      const title = await screen.findByText("Respec considered, previous tree kept");
      const callout = title.closest(".ef-callout");
      if (!(callout instanceof HTMLElement)) throw new Error("callout not found");
      return callout;
    }

    it("names the reasons, the kept passives, both measurements and the gain", async () => {
      const callout = await note(
        declinedView(okGain, {
          "calc-1": result("calc-1", 1000),
          "calc-2": result("calc-2", 1034),
        }),
      );
      const inNote = within(callout);
      expect(inNote.getByText(/does not gain enough on the measured stat/)).toBeTruthy();
      expect(inNote.getByText(/refund more passive points than a respec here allows/)).toBeTruthy();
      expect(inNote.getByText("Fixture Notable")).toBeTruthy();
      expect(inNote.getByText("Damage per second · this stage · mapping")).toBeTruthy();
      expect(inNote.getByText("1,000")).toBeTruthy();
      expect(inNote.getByText("Damage per second · re-picked tree · mapping")).toBeTruthy();
      expect(inNote.getByText("1,034")).toBeTruthy();
      expect(inNote.getByText("Re-pick gain on Damage per second (%)")).toBeTruthy();
      expect(inNote.getByText("3.4")).toBeTruthy();
      expect(inNote.getByText(/respec\.gain v1/)).toBeTruthy();
      // A neutral note, not the warning of a skipped check.
      expect(callout.className).toContain("ef-callout--info");
      expect(screen.queryByText("Respec check could not be calculated for this stage")).toBeNull();
    });

    it("shows an uncalibrated gain as uncalibrated", async () => {
      const callout = await note(
        declinedView(
          { status: "uncalibrated", reason: "This stage reports no damage to compare." },
          { "calc-1": result("calc-1", 0), "calc-2": result("calc-2", 1034) },
        ),
      );
      const inNote = within(callout);
      expect(inNote.getByText("Uncalibrated")).toBeTruthy();
      expect(inNote.getByText("This stage reports no damage to compare.")).toBeTruthy();
    });

    it("shows a failed gain and a missing result of the re-pick as not available", async () => {
      const callout = await note(
        declinedView(
          {
            status: "failed",
            error: { code: "calc_failed", message: "The re-pick could not be compared." },
          },
          { "calc-1": result("calc-1", 1000) },
        ),
      );
      const inNote = within(callout);
      expect(inNote.getByText("The re-pick could not be compared.")).toBeTruthy();
      expect(inNote.getByText(/stored result of this calculation is not available/)).toBeTruthy();
      expect(inNote.getAllByText("Value unavailable")).toHaveLength(2);
    });

    it("shows a kept passive the catalog does not know as its marked id", async () => {
      const callout = await note({
        ...declinedView(okGain, {
          "calc-1": result("calc-1", 1000),
          "calc-2": result("calc-2", 1034),
        }),
        names: view.names,
        unresolved: ["passiveNode:fixture_node_1"],
      });
      const unknown = within(callout).getByText("fixture_node_1");
      expect(unknown.classList.contains("guide-unresolved")).toBe(true);
      expect(unknown.getAttribute("title")).toBe("Not in the catalog of this release");
      expect(within(callout).queryByText("Fixture Notable")).toBeNull();
    });
  });

  it("says when the respec check of a stage could not be calculated", async () => {
    const stage = publishedGuide.progression.stages[0];
    const guide = {
      ...publishedGuide,
      progression: { stages: [{ ...stage, respecSkipped: "evaluation_budget" }] },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(
      await screen.findByText("Respec check could not be calculated for this stage"),
    ).toBeTruthy();
    expect(screen.getByText(/The evaluation budget ran out/)).toBeTruthy();
  });

  it("says when a stage has no calculation and when its stored result is gone", async () => {
    const stage = publishedGuide.progression.stages[0];
    const noCalc = { ...publishedGuide, progression: { stages: [{ ...stage, calcs: {} }] } };
    vi.stubGlobal("fetch", () => json({ ...view, guide: noCalc }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const first = render(<App />);
    expect(await screen.findByText("No calculation")).toBeTruthy();
    first.unmount();
    const gone = {
      ...publishedGuide,
      progression: {
        stages: [{ ...stage, calcs: { mapping: { status: "ok", calcId: "calc-gone" } } }],
      },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide: gone }));
    render(<App />);
    expect(
      (await screen.findAllByText(/stored result of this calculation is not available/)).length,
    ).toBeGreaterThan(0);
  });

  it("shows the written sections and the gem changes between stages", async () => {
    const first = publishedGuide.progression.stages[0];
    const second = {
      ...first,
      key: "stage-2",
      order: 1,
      label: "Second stage",
      levelRange: [11, 20],
      state: {
        ...first?.state,
        skills: first?.state.skills.map((s) => ({
          ...s,
          gem: { ...s.gem, level: s.gem.level + 3 },
        })),
      },
    };
    const guide = {
      ...publishedGuide,
      progression: { stages: [first, second] },
      atlas: {
        strategy: publishedGuide.atlas.strategy,
        avoidMods: [{ modId: "Fixture/BadMod", reason: publishedGuide.atlas.strategy }],
      },
    };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("Fixture rotation")).toBeTruthy();
    expect(screen.getAllByText("Fixture atlas").length).toBeGreaterThan(0);
    expect(screen.getByText("Fixture/BadMod").className).toContain("guide-unresolved");
    expect(screen.getByText("Fixture q")).toBeTruthy();
    expect(screen.getByText("Solo self-found")).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("tablist", { name: "Guide stages" })).getByRole("tab", {
        name: /Second stage/,
      }),
    );
    expect(await screen.findByText(/Level 5 → 8/)).toBeTruthy();
    // Only levels changed: no gem is new, so the legend for new gems stays away.
    expect(screen.queryByText(/New since Fixture stage/)).toBeNull();
  });

  it("leaves out the variants and troubleshooting sections when the guide has none", async () => {
    vi.stubGlobal("fetch", () =>
      json({ ...view, guide: { ...publishedGuide, variants: [], faq: [] } }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    expect(await screen.findByText("Fixture rotation")).toBeTruthy();
    expect(container.querySelector("#guide-variants")).toBeNull();
    expect(container.querySelector("#guide-faq")).toBeNull();
    expect(container.querySelector("#guide-playstyle")).not.toBeNull();
  });

  it("shows no gear for a guide of older game data and points to revalidation", async () => {
    vi.stubGlobal("fetch", () =>
      json({
        ...view,
        current: false,
        catalogReleaseId: "poe2-9.9.9+r9",
        names: {},
        gear: [{ ...view.gear[0], target: null, alternatives: [null] }],
      }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/Revalidate this guide to see its gear/)).toBeTruthy();
    expect(screen.getByText(/Revalidate this guide to see its passive tree/)).toBeTruthy();
    expect(screen.queryByText(/not in the game data/)).toBeNull();
  });

  it("shows gear and tree of an older guide that the patch check carried over", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url.includes("/view")
        ? json({
            ...view,
            current: false,
            carriedOver: {
              fromReleaseId: view.guide.metadata.dataReleaseId,
              verdict: "needs-recalc",
              checkedAt: "2026-11-29T10:00:00Z",
            },
            catalogReleaseId: "poe2-9.9.9+r9",
          })
        : json({ error: { code: "not_found", message: "not in this test" } }, 404),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    expect(await screen.findByText("Shown with the app's game data")).toBeTruthy();
    // the gear plan's items are drawn from the catalog cards
    expect(container.querySelectorAll("#guide-gear .gear-cell").length).toBeGreaterThan(0);
    expect(screen.getByText(/may be out of date/)).toBeTruthy();
    expect(screen.getByText("Checked against poe2-9.9.9+r9")).toBeTruthy();
    expect(screen.queryByText(/Revalidate this guide to see its gear/)).toBeNull();
    expect(screen.queryByText(/Revalidate this guide to see its passive tree/)).toBeNull();
    expect(screen.queryByText("Older game data")).toBeNull();
  });

  it("keeps the hover card on the picked gear slot, like on any other slot", async () => {
    vi.stubGlobal("fetch", () =>
      json({ ...view, gear: [view.gear[0], { ...view.gear[0], slot: "Helmet" }] }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    const { container } = render(<App />);
    await screen.findByRole("heading", { level: 1 });
    const cells = [...container.querySelectorAll("#guide-gear .gear-cell")];
    const picked = cells.find((c) => c.querySelector('[aria-pressed="true"]') !== null);
    expect(picked).toBeDefined();
    const card = picked?.querySelector(".gear-cell__hover");
    expect(card).not.toBeNull();
    expect(picked?.querySelector(".gear-cell__frame")?.getAttribute("aria-describedby")).toBe(
      card?.id,
    );
  });

  it("says so when the release does not know the rarity of a crafted item", async () => {
    const crafted = {
      kind: "crafted",
      rarityId: "odd_rarity",
      baseName: "Crafted Base",
      itemClass: "fixture_class",
      implicits: [],
      explicits: [],
    };
    vi.stubGlobal("fetch", () =>
      json({ ...view, gear: [{ ...view.gear[0], target: crafted, alternatives: [] }] }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/does not know the rarity \(odd_rarity\)/)).toBeTruthy();
  });

  it("says when the guide was built with older game data", async () => {
    vi.stubGlobal("fetch", () =>
      json({ ...view, current: false, catalogReleaseId: "poe2-9.9.9+r9", names: {}, gear: [] }),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/Older game data/)).toBeTruthy();
    expect(screen.getByText(/poe2-9\.9\.9\+r9/)).toBeTruthy();
  });

  it("shows the server's reason when the guide cannot be loaded", async () => {
    vi.stubGlobal("fetch", () =>
      json({ error: { code: "unknown_run", message: "No stored guide." } }, 404),
    );
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText(/No stored guide\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to the list" }));
    expect(window.location.hash).toBe("#/guide");
  });
});

describe("one stage picker for the whole guide", () => {
  function twoStageGuide() {
    const first = publishedGuide.progression.stages[0];
    const tierA = publishedGuide.gear.tiers[0];
    if (first === undefined || tierA === undefined) throw new Error("fixture without stage/tier");
    const endgame = {
      ...first,
      key: "stage-end",
      order: 1,
      kind: "endgame" as const,
      label: "Fixture endgame",
      levelRange: [60, 90] as [number, number],
    };
    const guide = {
      ...publishedGuide,
      summary: {
        ...publishedGuide.summary,
        closing: [{ type: "text" as const, text: "In short: fixture closing" }],
      },
      progression: { stages: [first, endgame] },
      gear: { tiers: [tierA, { ...tierA, budgetTier: "tier-b" }] },
    };
    const gear = [view.gear[0], { ...view.gear[0], budgetTier: "tier-b" }];
    return { ...view, guide, gear };
  }

  it("keeps the stage picker under the section index", async () => {
    vi.stubGlobal("fetch", () => json(twoStageGuide()));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    const index = await screen.findByRole("navigation", { name: "Guide sections" });
    expect(within(index).getByRole("navigation", { name: "Stage of the game" })).toBeTruthy();
  });

  it("moves the gear budget with the stage and says which budget is shown", async () => {
    vi.stubGlobal("fetch", () => json(twoStageGuide()));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    const budgets = await screen.findByRole("tablist", { name: "Budget tier" });
    // The campaign stage uses the leveling budget of the request, the endgame stage its endgame budget.
    expect(
      within(budgets)
        .getByRole("tab", { name: /tier-a/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const picker = screen.getByRole("navigation", { name: "Stage of the game" });
    fireEvent.click(within(picker).getByRole("button", { name: /Fixture endgame/ }));
    expect(
      within(budgets)
        .getByRole("tab", { name: /tier-b/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText(/the one for Fixture endgame/)).toBeTruthy();
    // A tier picked by hand is said to differ from the stage, with a way back.
    fireEvent.click(within(budgets).getByRole("tab", { name: /tier-a/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Show the tier-b budget of Fixture endgame" }),
    );
    expect(
      within(budgets)
        .getByRole("tab", { name: /tier-b/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    // Focus moves to the tab now shown, since the back button goes away with the note.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(budgets).getByRole("tab", { name: /tier-b/ })),
    );
  });

  it("shows the tier's list of what to improve next in its budget tab", async () => {
    const base = twoStageGuide();
    const [tierA, tierB] = base.guide.gear.tiers;
    if (tierA === undefined || tierB === undefined) throw new Error("fixture changed");
    const guide = {
      ...base.guide,
      gear: {
        tiers: [
          {
            ...tierA,
            nextUpgrades: {
              status: "unavailable" as const,
              reason: "Fixture: the list could not be made.",
            },
          },
          tierB,
        ],
      },
    };
    vi.stubGlobal("fetch", () => json({ ...base, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("Fixture: the list could not be made.")).toBeTruthy();
    // tier-b was written without a list: nothing is shown for it
    fireEvent.click(screen.getByRole("tab", { name: /tier-b/ }));
    expect(screen.queryByText("Fixture: the list could not be made.")).toBeNull();
  });

  it("shows the crafting plan of the budget in its gear slot and keeps the view across budgets", async () => {
    const base = twoStageGuide();
    const plan = base.guide.crafting[0];
    if (plan === undefined) throw new Error("fixture without crafting plan");
    const guide = {
      ...base.guide,
      crafting: [
        { ...plan, key: "craft-a", tier: "tier-a" },
        { ...plan, key: "craft-b", tier: "tier-b", fallback: [{ type: "text", text: "Plan B" }] },
      ],
    };
    vi.stubGlobal("fetch", () => json({ ...base, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    // The slot shows its item first; its plan is one click away, not a section of its own.
    const views = await screen.findByRole("group", { name: "FixtureSlot view" });
    expect(screen.queryByText("Step 1")).toBeNull();
    expect(document.getElementById("guide-crafting")).toBeNull();
    fireEvent.click(within(views).getByRole("button", { name: /Crafting plan/ }));
    expect(screen.getByText("Step 1")).toBeTruthy();
    expect(screen.queryByText("Plan B")).toBeNull();
    // Another budget shows that budget's plan of the same slot, still in the crafting view.
    const picker = screen.getByRole("navigation", { name: "Stage of the game" });
    fireEvent.click(within(picker).getByRole("button", { name: /Fixture endgame/ }));
    expect(screen.getByText("Plan B")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Item" }));
    expect(screen.queryByText("Step 1")).toBeNull();
  });

  it("shows no crafting plan and no crafting entry while crafting advice is switched off", async () => {
    craftingDisplay.shown = false;
    const base = twoStageGuide();
    expect(base.guide.crafting.length).toBeGreaterThan(0);
    vi.stubGlobal("fetch", () => json(base));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    await screen.findByRole("heading", { name: "Gear" });
    expect(screen.queryByRole("group", { name: "FixtureSlot view" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Crafting plan/ })).toBeNull();
    expect(document.getElementById("guide-crafting")).toBeNull();
    expect(screen.queryByText(/Gear and crafting/)).toBeNull();
  });

  it("keeps a crafting plan no gear slot shows in a section of its own", async () => {
    const plan = publishedGuide.crafting[0];
    if (plan === undefined) throw new Error("fixture without crafting plan");
    const guide = { ...publishedGuide, crafting: [{ ...plan, slot: "Elsewhere" }] };
    vi.stubGlobal("fetch", () => json({ ...view, guide }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("Step 1")).toBeTruthy();
    expect(document.getElementById("guide-crafting")).not.toBeNull();
    expect(screen.queryByRole("group", { name: "FixtureSlot view" })).toBeNull();
  });

  it("marks crafted slots and the upgrade order on the doll and steps through the slots", async () => {
    const base = twoStageGuide();
    const second = { ...base.gear[0], slot: "Second" };
    vi.stubGlobal("fetch", () => json({ ...base, gear: [base.gear[0], second, base.gear[1]] }));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByRole("button", { name: /FixtureSlot: .*crafted/ })).toBeTruthy();
    const detail = screen.getByRole("region", { name: "FixtureSlot details" });
    fireEvent.click(within(detail).getByRole("button", { name: "Next slot: Second" }));
    expect(screen.getByRole("region", { name: "Second details" })).toBeTruthy();
  });

  it("does not say the closing label twice", async () => {
    vi.stubGlobal("fetch", () => json(twoStageGuide()));
    window.location.hash = `#/guide/${GUIDE_ID}`;
    render(<App />);
    expect(await screen.findByText("In short: fixture closing")).toBeTruthy();
    expect(screen.queryByText(/^In short:$/)).toBeNull();
  });
});
