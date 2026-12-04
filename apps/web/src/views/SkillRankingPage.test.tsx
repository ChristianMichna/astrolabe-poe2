import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { SkillRankingPage } from "./SkillRankingPage";

/*
 * Made-up classes, skills and numbers: the page is checked (what it asks, how it follows the job,
 * what it lists and in which order), not PoB's numbers.
 */

const source = {
  kind: "pob",
  pobVersion: "0.0.1-test",
  dataReleaseId: "poe2-0.1.0+r1",
  calcProfile: "mapping",
  calcId: "calc-1",
};
const view = {
  pobVersion: "0.0.1-test",
  dataReleaseId: "poe2-0.1.0+r1",
  classId: "FakeB",
  calcProfile: "mapping",
  measuredAt: "2026-01-01T12:00:00Z",
  level: 20,
  stats: ["CombinedDPS", "MinionCombinedDPS", "TotalEHP", "Life"],
  entries: [
    {
      gemId: "g1",
      name: "Fake Bolt",
      kind: "Spell",
      outcome: {
        status: "ok",
        gemLevel: 9,
        stats: { CombinedDPS: 50, TotalEHP: 900, Life: 300 },
        source,
      },
    },
    {
      gemId: "g2",
      name: "Fake Raise",
      kind: "Minion",
      outcome: {
        status: "ok",
        gemLevel: 8,
        stats: { CombinedDPS: 0, MinionCombinedDPS: 80, TotalEHP: 800, Life: 310 },
        source,
      },
    },
    {
      gemId: "g3",
      name: "Fake Strike",
      kind: "Attack",
      outcome: { status: "failed", message: "Fixture: no weapon fits" },
    },
  ],
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

let posts: unknown[] = [];
let states: number;

beforeEach(() => {
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
  posts = [];
  states = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/skill-ranking/classes") {
        return json({
          dataReleaseId: "poe2-0.1.0+r1",
          classes: [
            { id: "FakeA", name: "Fake A" },
            { id: "FakeB", name: "Fake B" },
          ],
        });
      }
      if (url === "/api/skill-ranking" && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return json({ jobId: "ranking-1", status: "running", done: 0, total: 3 }, 202);
      }
      if (url === "/api/skill-ranking/ranking-1") {
        states += 1;
        return states === 1
          ? json({ jobId: "ranking-1", status: "running", done: 2, total: 3 })
          : json({ jobId: "ranking-1", status: "done", view });
      }
      return json({ error: { message: "unexpected" } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { astrolabe?: unknown }).astrolabe;
});

describe("SkillRankingPage", () => {
  it("ranks the chosen class and lists the skills PoB measured", async () => {
    render(<SkillRankingPage pollIntervalMs={1} />);
    await screen.findByRole("option", { name: "Fake B" });
    const select = screen.getByRole("combobox", { name: "Class" });
    fireEvent.change(select, { target: { value: "FakeB" } });
    fireEvent.click(screen.getByRole("button", { name: "Rank skills" }));
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(posts).toEqual([{ classId: "FakeB" }]);
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    // minion damage counts as the skill's damage and ranks it first
    expect(rows.map((r) => within(r).getAllByRole("cell")[1]?.textContent)).toEqual([
      "Fake Raise Minion",
      "Fake Bolt Spell",
    ]);
    expect(rows[0]?.textContent).toContain("80 minions");
    expect(screen.getByText(/Path of Building 0\.0\.1-test, profile mapping/)).toBeTruthy();
    expect(screen.getByText("Not measured (1)")).toBeTruthy();
    expect(screen.getByText(/Fixture: no weapon fits/)).toBeTruthy();
    expect(screen.getByText(/on Jan 1, 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Effective health" }));
    const sorted = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(sorted[0]?.textContent).toContain("Fake Bolt");
    fireEvent.click(screen.getByRole("button", { name: "Measure again" }));
    await screen.findByRole("table");
    expect(posts.at(-1)).toEqual({ classId: "FakeB", remeasure: true });
  });

  it("says when the ranking fails", async () => {
    vi.mocked(fetch).mockImplementation((url) =>
      url === "/api/skill-ranking/classes"
        ? json({ dataReleaseId: "poe2-0.1.0+r1", classes: [{ id: "FakeA", name: "Fake A" }] })
        : json({ error: { message: "Fixture: no engine", code: "calc_unavailable" } }, 409),
    );
    render(<SkillRankingPage pollIntervalMs={1} />);
    await screen.findByRole("option", { name: "Fake A" });
    fireEvent.click(screen.getByRole("button", { name: "Rank skills" }));
    expect(await screen.findByText("The ranking failed")).toBeTruthy();
    expect(screen.getByText("Fixture: no engine")).toBeTruthy();
  });

  it("needs the desktop app", () => {
    delete (window as { astrolabe?: unknown }).astrolabe;
    render(<SkillRankingPage />);
    expect(screen.getByText("The skill ranking needs the desktop app")).toBeTruthy();
  });
});
