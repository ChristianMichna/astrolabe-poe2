import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { GuideView } from "@astrolabe/contracts/guide";
import { ProgressionStage } from "@astrolabe/contracts/build";
import { publishedGuide } from "../fixtures/guide-fixture";
import { GemCards } from "./GemCards";
import { GuideStatus } from "./GuideStatus";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view = GuideView.parse({
  guide: publishedGuide,
  catalogReleaseId: publishedGuide.metadata.dataReleaseId,
  current: true,
  gear: [],
  names: {
    "gem:Fixture/Gems/Main": "Main Skill",
    "gem:Fixture/Gems/Support": "Support One",
    "gem:Fixture/Gems/Support2": "Support Two",
    "gem:Fixture/Gems/Buff": "Buff Skill",
    "ascendancy:fixture_asc": "Fixture Ascendancy",
  },
  results: {},
  unresolved: [],
});
const first = view.guide.progression.stages[0] as ProgressionStage;
const main = first.state.skills[0] as ProgressionStage["state"]["skills"][number];
const second = ProgressionStage.parse({
  ...first,
  key: "stage-2",
  label: "Second stage",
  state: {
    ...first.state,
    skills: [
      {
        ...main,
        gem: { ...main.gem, level: 9 },
        supports: [...main.supports, { gemId: "Fixture/Gems/Support2", level: 1, quality: 0 }],
      },
      {
        key: "buff",
        role: "buff",
        gem: { gemId: "Fixture/Gems/Buff", level: 3, quality: 10 },
        supports: [],
      },
    ],
  },
});

describe("gem cards", () => {
  it("shows one card per skill with its supports in socket order", () => {
    render(<GemCards stage={first} previous={undefined} view={view} />);
    const card = screen.getByText("Main Skill").closest("li");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText("Main skill")).toBeTruthy();
    expect(within(card as HTMLElement).getByText("Level 5")).toBeTruthy();
    expect(within(card as HTMLElement).getByRole("list", { name: "Supports" }).textContent).toBe(
      "Support One",
    );
    expect(screen.queryByText(/New since/)).toBeNull();
  });

  it("marks what changed since the previous stage on the card it belongs to", () => {
    render(<GemCards stage={second} previous={first} view={view} />);
    expect(screen.getByText(/New since Fixture stage/)).toBeTruthy();
    const mainCard = screen.getByText("Main Skill").closest("li") as HTMLElement;
    expect(within(mainCard).getByText("Changed")).toBeTruthy();
    expect(within(mainCard).getByText("Level 5 → 9")).toBeTruthy();
    expect(within(mainCard).getByText("Support Two").closest(".gem-icon")?.className).toContain(
      "gem-icon--new",
    );
    const buffCard = screen.getByText("Buff Skill").closest("li") as HTMLElement;
    expect(within(buffCard).getByText("New")).toBeTruthy();
    expect(within(buffCard).getByText(/Quality 10%/)).toBeTruthy();
    expect(within(buffCard).getByText(/No supports/)).toBeTruthy();
    expect(within(buffCard).queryByRole("list", { name: "Supports" })).toBeNull();
  });

  it("lists skills that are gone after the cards", () => {
    render(<GemCards stage={first} previous={second} view={view} />);
    expect(screen.getByRole("list", { name: "No longer used" }).textContent).toContain(
      "Buff Skill",
    );
  });
});

describe("gem cards: swaps and removed supports", () => {
  it("marks a swapped gem with the one it replaces and lists dropped supports", () => {
    const swapped = ProgressionStage.parse({
      ...first,
      key: "stage-3",
      label: "Third stage",
      state: {
        ...first.state,
        skills: [{ ...main, gem: { ...main.gem, gemId: "Fixture/Gems/Buff" }, supports: [] }],
      },
    });
    render(<GemCards stage={swapped} previous={first} view={view} />);
    const card = screen.getByText("Buff Skill").closest("li") as HTMLElement;
    expect(within(card).getByText("Swapped")).toBeTruthy();
    expect(within(card).getByText(/Replaces/).textContent).toContain("Main Skill");
    expect(within(card).getByRole("list", { name: "Removed supports" }).textContent).toContain(
      "Support One",
    );
  });
});

describe("gem cards: pictures", () => {
  const gemCard = (name: string, icon: string) => ({
    kind: "gem",
    name,
    gemKind: "Fixture",
    tags: [],
    level: 1,
    levelFromGuide: false,
    requirements: { level: 1, attributes: {} },
    icon,
  });
  const withArt = GuideView.parse({
    ...view,
    entities: {
      "gem:Fixture/Gems/Main": gemCard("Main Skill", "assets/items/Fixture_Main.png"),
      "gem:Fixture/Gems/Support": gemCard("Support One", "assets/items/Fixture_Support.png"),
      "gem:Fixture/Gems/Support2": gemCard("Support Two", "assets/items/Fixture_Support2.png"),
    },
  });

  it("shows each gem as its release picture, named by the image text, with new ones marked", () => {
    render(<GemCards stage={second} previous={first} view={withArt} />);
    // The skill's picture stands beside its name, which names it and opens its card.
    const card = screen.getByText("Main Skill").closest("li") as HTMLElement;
    const skill = card.querySelector(".gem-icon--skill img");
    expect(skill?.getAttribute("src")).toBe("/api/release-assets/assets/items/Fixture_Main.png");
    expect(skill?.getAttribute("alt")).toBe("");
    const supports = screen.getByRole("list", { name: "Supports" });
    expect(
      within(supports)
        .getAllByRole("img")
        .map((i) => i.getAttribute("alt")),
    ).toEqual(["Support One", "Support Two (new)"]);
    expect(
      within(supports).getByRole("img", { name: "Support Two (new)" }).closest(".gem-icon")
        ?.className,
    ).toContain("gem-icon--new");
    // Each support's picture opens the gem's hover card.
    expect(
      within(supports)
        .getByRole("img", { name: "Support One" })
        .closest("[aria-haspopup='dialog']"),
    ).not.toBeNull();
  });

  it("names a gem its release has no picture for once, beside an empty socket", () => {
    render(<GemCards stage={second} previous={first} view={withArt} />);
    expect(screen.getByText(/New since Fixture stage/)).toBeTruthy();
    expect(screen.queryByText(/Struck through/)).toBeNull();
    const buffCard = screen.getByText("Buff Skill").closest("li") as HTMLElement;
    expect(buffCard.querySelector(".gem-icon--blank")).not.toBeNull();
    expect(within(buffCard).queryByRole("img")).toBeNull();
  });
});

describe("guide status", () => {
  const status = (body: unknown, ok = true) =>
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 500 })),
    );

  it("names the game data, PoB version, build date and the last patch check", async () => {
    status({
      enabled: true,
      releaseId: "poe2-9.9.9+r9",
      running: false,
      guides: [
        {
          guideId: view.guide.metadata.guideId,
          checkedAt: "2026-11-28T10:00:00Z",
          outcome: { kind: "error", code: "internal", message: "Fixture failure" },
        },
      ],
    });
    render(<GuideStatus view={view} />);
    const dl = screen.getByLabelText("Guide status");
    // The game patch of the release id, not the release id itself; that one is in the tooltip.
    expect(dl.textContent).toContain("Game patch9.8.7");
    expect(dl.textContent).not.toContain(view.guide.metadata.dataReleaseId);
    expect(
      screen.getByTitle(`Game data release ${view.guide.metadata.dataReleaseId}`),
    ).toBeTruthy();
    expect(dl.textContent).toContain(`Path of Building ${view.guide.metadata.pobVersion}`);
    expect(await screen.findByText("Could not be checked")).toBeTruthy();
  });

  it("shows the new measurement when only Path of Building changed", async () => {
    status({
      enabled: true,
      releaseId: view.guide.metadata.dataReleaseId,
      running: false,
      guides: [
        {
          guideId: view.guide.metadata.guideId,
          checkedAt: "2026-11-28T10:00:00Z",
          remeasure: {
            kind: "error",
            code: "calc_unavailable",
            message: "Fixture: no engine",
            pobVersion: "9.9.9",
            settingsVersion: "1",
          },
        },
      ],
    });
    render(<GuideStatus view={view} />);
    expect(await screen.findByText("Numbers could not be measured again")).toBeTruthy();
  });

  it("says when the guide has not been checked against newer data", async () => {
    status({ enabled: true, releaseId: "poe2-9.9.9+r9", running: false, guides: [] });
    render(<GuideStatus view={view} />);
    expect(await screen.findByText("Not checked yet against poe2-9.9.9+r9")).toBeTruthy();
  });

  it("shows a failed patch check as unavailable, not as fine", async () => {
    status({ error: { message: "down" } }, false);
    render(<GuideStatus view={view} />);
    expect(await screen.findByText("Unavailable")).toBeTruthy();
  });
});
