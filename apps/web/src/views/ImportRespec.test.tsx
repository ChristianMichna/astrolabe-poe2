import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { publishedGuide } from "../fixtures/guide-fixture";
import { ImportRespec } from "./ImportRespec";

/* Made-up guide, passives and numbers: the page is checked (what it asks, shows and says). */

const RELEASE = publishedGuide.metadata.dataReleaseId;
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const result = (calcId: string, dps: number) => ({
  calcId,
  pobVersion: "v9.9.9",
  dataReleaseId: RELEASE,
  calcProfile: "mapping",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats: { CombinedDPS: dps, TotalEHP: 5000 },
  warnings: [],
  unsupportedMods: [],
});

const node = (id: string, name: string, i: number) => ({
  id,
  name,
  kind: "notable",
  stats: [],
  position: { groupId: "g", orbit: 0, orbitIndex: i },
  connections: [],
  classStartFor: [],
});

const plan = {
  pobVersion: "v9.9.9",
  dataReleaseId: RELEASE,
  calcProfile: "mapping",
  weights: { CombinedDPS: 1 },
  character: { classId: "fixture_class", level: 50 },
  unspentPoints: 0,
  loadWarnings: [],
  start: result("calc-start", 1000),
  goal: result("calc-goal", 1500),
  differs: { add: ["p1"], remove: ["a1"] },
  steps: [
    {
      remove: ["a1"],
      add: ["p1"],
      pointsLeft: 0,
      result: result("calc-step", 1500),
      gain: 0.5,
    },
  ],
  notes: ["Fixture note."],
};

let posted: unknown[] = [];

beforeEach(() => {
  posted = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/guides") {
        return json({
          guides: [
            {
              guideId: "guide-a",
              dataReleaseId: RELEASE,
              generatedAt: "2026-01-01T00:00:00Z",
              ascendancyId: "fixture_asc",
              ascendancyName: "Alpha",
              mainSkillId: "Fixture/Gems/Main",
              mainSkillName: "Fixture Skill",
              current: true,
              origin: "run",
              mode: { hardcore: false, ssf: false },
            },
          ],
          archived: [],
        });
      }
      if (url === "/api/guides/guide-a/view") {
        return json({
          guide: publishedGuide,
          catalogReleaseId: RELEASE,
          current: true,
          gear: [],
          names: {},
          results: {},
          unresolved: [],
        });
      }
      if (url === "/api/guides/guide-a/stages/stage-1/pob-code") {
        return json({
          stageKey: "stage-1",
          label: "Fixture stage",
          pobVersion: "v9.9.9",
          code: "goal-code",
        });
      }
      if (url === "/api/respec-plan" && init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)));
        return json(
          { jobId: "respec-1", status: "running", phase: "load", done: 0, total: 2 },
          202,
        );
      }
      if (url === "/api/respec-plan/respec-1") {
        return json({ jobId: "respec-1", status: "done", view: plan });
      }
      if (url === "/api/tree") {
        return json({
          dataReleaseId: RELEASE,
          passiveNodes: [node("a1", "Old Notable", 0), node("p1", "New Notable", 1)],
          passiveGroups: [],
          skipped: [],
        });
      }
      return json({ error: { message: "unexpected" } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImportRespec", () => {
  it("plans the respec to the chosen stage and lists the steps with their measured gain", async () => {
    render(<ImportRespec code="my-code" pollIntervalMs={1} />);
    fireEvent.change(await screen.findByLabelText("Unspent passive points"), {
      target: { value: "3" },
    });
    await screen.findByRole("option", { name: "Fixture stage" });
    fireEvent.click(screen.getByRole("button", { name: "Plan the respec" }));
    expect(await screen.findByText("Give up 1 passive, take 1")).toBeTruthy();
    expect(posted).toEqual([{ code: "my-code", targetCode: "goal-code", unspentPoints: 3 }]);
    expect(screen.getByText("+50.0 %")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Old Notable/)).toBeTruthy());
    expect(screen.getByText(/New Notable/)).toBeTruthy();
    expect(screen.getByText("Fixture note.")).toBeTruthy();
  });

  it("shows the server's reason when the plan fails", async () => {
    const original = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === "/api/respec-plan" && init?.method === "POST"
        ? json({ error: { message: "The guide is for another class." } }, 400)
        : (original?.(url, init) as Promise<Response>),
    );
    render(<ImportRespec code="my-code" pollIntervalMs={1} />);
    await screen.findByRole("option", { name: "Fixture stage" });
    fireEvent.click(screen.getByRole("button", { name: "Plan the respec" }));
    expect(await screen.findByText("The guide is for another class.")).toBeTruthy();
  });
});
