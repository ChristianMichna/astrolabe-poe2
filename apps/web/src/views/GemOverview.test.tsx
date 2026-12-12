import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { GuideView } from "@astrolabe/contracts/guide";
import { ProgressionStage } from "@astrolabe/contracts/build";
import { publishedGuide } from "../fixtures/guide-fixture";
import { GemOverview } from "./GemOverview";

afterEach(cleanup);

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
  entities: {
    "gem:Fixture/Gems/Main": gemCard("Main Skill", "assets/items/Fixture_Main.png"),
    "gem:Fixture/Gems/Support": gemCard("Support One", "assets/items/Fixture_Support.png"),
    "gem:Fixture/Gems/Support2": gemCard("Support Two", "assets/items/Fixture_Support2.png"),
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
        supports: [...main.supports, { gemId: "Fixture/Gems/Support2", level: 1, quality: 0 }],
      },
      {
        key: "buff",
        role: "buff",
        gem: { gemId: "Fixture/Gems/Buff", level: 3, quality: 0 },
        supports: [],
      },
    ],
  },
});

const rowOf = (name: string) => screen.getByRole("rowheader", { name: new RegExp(name) });

describe("gem overview", () => {
  it("shows the supports of every stage as pictures, the new ones marked", () => {
    render(<GemOverview stages={[first, second]} view={view} />);
    const row = rowOf("Main Skill").closest("tr") as HTMLElement;
    const lists = within(row).getAllByRole("list", { name: "Supports" });
    expect(
      lists.map((l) =>
        within(l)
          .getAllByRole("img")
          .map((i) => i.getAttribute("alt")),
      ),
    ).toEqual([["Support One"], ["Support One", "Support Two (new)"]]);
    // The row names the skill once; its picture leads the row as decoration.
    const lead = rowOf("Main Skill").querySelector(".gem-icon--skill img");
    expect(lead?.getAttribute("alt")).toBe("");
  });

  it("marks a skill that joins the bar and an empty setup, without repeating reasons", () => {
    render(<GemOverview stages={[first, second]} view={view} />);
    const row = rowOf("Buff Skill").closest("tr") as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cells[0]?.textContent).toBe("–Not on the bar");
    expect(within(cells[1] as HTMLElement).getByText("No supports")).toBeTruthy();
    // No art for the buff: the joining gem keeps its name, marked as new.
    expect(
      within(cells[1] as HTMLElement)
        .getByText("Buff Skill")
        .closest(".gem-icon")?.className,
    ).toContain("gem-icon--new");
    expect(within(cells[1] as HTMLElement).getByText("(new)")).toBeTruthy();
  });
});
