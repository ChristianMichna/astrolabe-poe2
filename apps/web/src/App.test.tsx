import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./App";
import type { AppStatus } from "./desktop/bridge";
import { parseRoute } from "./shell/route";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("App", () => {
  it("opens the guide list by default, without sample data", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Saved guides");
    expect(screen.getByText("Guides need the desktop app")).toBeTruthy();
    expect(screen.queryByText("Sample data", { selector: ".topbar .ef-badge" })).toBeNull();
  });

  it("opens the design-system gallery via hash route", () => {
    window.location.hash = "#/design";
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Design System");
  });

  it("opens the passive tree page via hash route", () => {
    window.location.hash = "#/tree";
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Passive Tree");
    // The page sits in the Tools drop-down; the button shows that the current page is inside.
    const tools = screen.getByRole("button", { name: "Tools" });
    expect(tools.getAttribute("aria-current")).toBe("true");
    fireEvent.click(tools);
    expect(screen.getByRole("link", { name: "Passive Tree" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("marks sample data in the top bar only on pages that show sample data", async () => {
    window.location.hash = "#/tree";
    render(<App />);
    expect(await screen.findByText("Sample data", { selector: ".topbar .ef-badge" })).toBeTruthy();
    cleanup();
    window.location.hash = "#/guide/00000000-0000-4000-8000-000000000000";
    render(<App />);
    expect(await screen.findByText("PoB offline")).toBeTruthy();
    expect(screen.queryByText("Sample data", { selector: ".topbar .ef-badge" })).toBeNull();
  });

  it("shows the third-party notice required by GGG's guidelines", () => {
    render(<App />);
    expect(screen.getByText(/Not affiliated with or endorsed by Grinding Gear Games/)).toBeTruthy();
  });

  it("credits the game graphics once, on the About page linked from the footer", () => {
    window.location.hash = "#/about";
    render(<App />);
    expect(screen.getByRole("heading", { name: "About" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Versions" })).toBeTruthy();
    expect(
      screen.getByText(
        /Item images and the passive tree art \(node icons and frames, connections and backgrounds\)/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "About & credits" }).getAttribute("href")).toBe(
      "#/about",
    );
    window.location.hash = "";
  });
});

describe("parseRoute", () => {
  it("falls back to the guide list for unknown hashes", () => {
    expect(parseRoute("#/design")).toBe("design");
    expect(parseRoute("#/tree")).toBe("tree");
    expect(parseRoute("#/about")).toBe("about");
    expect(parseRoute("#/credits")).toBe("about");
    expect(parseRoute("#/guide")).toBe("guide");
    expect(parseRoute("#/guide/abc")).toBe("guide");
    expect(parseRoute("#/unknown")).toBe("guide");
    expect(parseRoute("")).toBe("guide");
  });
});

describe("planning view", () => {
  it("is hidden from the navigation in a normal browser and explains itself", () => {
    window.location.hash = "#/plan";
    render(<App />);
    expect(screen.queryByRole("link", { name: "Plan" })).toBeNull();
    expect(screen.getByText("Planning needs the desktop app")).toBeTruthy();
  });

  it("parses the plan route", () => {
    expect(parseRoute("#/plan")).toBe("plan");
  });
});

describe("catalog-only mode", () => {
  function installBridge(reason: string | undefined) {
    const status: AppStatus = {
      appVersion: "0.0.0",
      server: {
        state: "ready",
        port: 1,
        calcEngine: "none",
        dataReleaseId: "poe2-1.0.0+r1",
        ...(reason === undefined ? {} : { catalogOnlyReason: reason }),
      },
      update: { state: "idle" },
      data: { state: "idle" },
      patch: { state: "unknown" },
    };
    window.astrolabe = {
      getStatus: () => Promise.resolve(status),
      onStatus: () => () => undefined,
    } as never;
  }
  afterEach(() => {
    delete window.astrolabe;
  });

  it("shows the badge and replaces the planning form with the reason", async () => {
    installBridge("Catalog only: needs Path of Building v1.0.0");
    window.location.hash = "#/plan";
    render(<App />);
    expect(await screen.findByText("Catalog only")).toBeTruthy();
    expect(screen.getByText(/needs Path of Building v1\.0\.0/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /plan/i })).toBeNull();
  });

  it("falls back to a fixed text without a reason", async () => {
    installBridge(undefined);
    window.location.hash = "#/plan";
    render(<App />);
    expect(await screen.findByText(/no matching Path of Building/)).toBeTruthy();
  });
});

describe("app update control", () => {
  function installBridge(update: AppStatus["update"], actions: Record<string, unknown> = {}) {
    const status: AppStatus = {
      appVersion: "0.1.5",
      server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-9.8.8+r1" },
      update,
      data: { state: "idle" },
      patch: { state: "unknown" },
    };
    window.astrolabe = {
      getStatus: () => Promise.resolve(status),
      onStatus: () => () => undefined,
      ...actions,
    } as never;
  }
  afterEach(() => {
    delete window.astrolabe;
  });

  it("checks for updates from the top bar and says so once the app is up to date", async () => {
    // Several parts of the page listen to the status; all hear a change.
    const listeners: ((status: AppStatus) => void)[] = [];
    const emit = (status: AppStatus) => listeners.forEach((listener) => listener(status));
    const base: AppStatus = {
      appVersion: "0.1.5",
      server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-9.8.8+r1" },
      update: { state: "idle", checkedAt: "2026-12-03T10:00:00Z" },
      data: { state: "idle" },
      patch: { state: "unknown" },
    };
    const checkForUpdates = vi.fn(() => Promise.resolve({ ok: true, message: "Checking." }));
    window.astrolabe = {
      getStatus: () => Promise.resolve(base),
      onStatus: (next: (status: AppStatus) => void) => {
        listeners.push(next);
        return () => undefined;
      },
      checkForUpdates,
    } as never;
    window.location.hash = "#/";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Check for Updates" }));
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    // No answer yet: no notification.
    expect(screen.queryByText(/is up to date/)).toBeNull();
    act(() => emit({ ...base, update: { state: "checking" } }));
    act(() => emit({ ...base, update: { state: "idle", checkedAt: "2026-12-05T17:30:00Z" } }));
    expect(await screen.findByText("Astrolabe is up to date (v0.1.5).")).toBeTruthy();
  });

  it("shows the version and the check on the About page too", async () => {
    installBridge({ state: "idle", checkedAt: "2026-12-03T10:00:00Z" });
    window.location.hash = "#/about";
    render(<App />);
    expect(await screen.findByText("poe2-9.8.8+r1")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Check for Updates" }).length).toBe(2);
  });

  it("names the version that is downloading", async () => {
    installBridge({ state: "downloading", version: "0.1.9", percent: 42 });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText(/Downloading 0\.1\.9 \(42%\)/)).toBeTruthy();
  });

  it("offers the restart once the update is downloaded", async () => {
    const installUpdate = vi.fn(() => Promise.resolve({ ok: true, message: "Restarting." }));
    installBridge({ state: "ready", version: "0.1.9" }, { installUpdate });
    window.location.hash = "#/";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Update to 0.1.9: restart now" }));
    expect(installUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows a failed check with a retry", async () => {
    installBridge({ state: "failed", message: "offline" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText(/Update check failed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("game patch banner", () => {
  function installBridge(patch: AppStatus["patch"], actions: Record<string, unknown> = {}) {
    const status: AppStatus = {
      appVersion: "0.0.0",
      server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-9.8.8+r1" },
      update: { state: "idle" },
      data: { state: "idle" },
      patch,
    };
    window.astrolabe = {
      getStatus: () => Promise.resolve(status),
      onStatus: () => () => undefined,
      ...actions,
    } as never;
  }
  afterEach(() => {
    delete window.astrolabe;
  });
  const behind = (reason: "awaiting-pob" | "awaiting-data-release" | "available" | "restart") =>
    ({ state: "behind", gamePatch: "9.9.0", dataGameVersion: "9.8.8", reason }) as const;

  it("says which patch the numbers are for while PoB has no release", async () => {
    installBridge(behind("awaiting-pob"));
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText("Game patch 9.9.0 is out")).toBeTruthy();
    expect(
      screen.getByText(
        /no game data for 9\.9\.0 yet, so every number in Astrolabe is still for game patch 9\.8\.8/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /restart now|download now/i })).toBeNull();
  });

  it("offers the restart once game data for the patch is downloaded", async () => {
    const restartForData = vi.fn(() => Promise.resolve({ ok: false, message: "Nothing waits." }));
    installBridge(behind("restart"), { restartForData });
    window.location.hash = "#/";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Restart now" }));
    expect(restartForData).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Nothing waits.")).toBeTruthy();
  });

  it("shows no banner but a badge when the check failed", async () => {
    installBridge({ state: "failed", message: "offline" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText("Patch check failed")).toBeTruthy();
    expect(screen.queryByText(/is out$/)).toBeNull();
  });

  it("shows no banner while the game data is current", async () => {
    installBridge({ state: "current", gamePatch: "9.8.8" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText("PoB ready")).toBeTruthy();
    expect(screen.queryByText(/is out$/)).toBeNull();
  });

  it("marks a missing patch notice", async () => {
    installBridge({ state: "unpublished" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText("No patch notice")).toBeTruthy();
  });

  it("marks an outdated notice", async () => {
    installBridge({ state: "stale", checkedAt: "2026-11-20T10:00:00Z" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByText("Patch info not refreshed")).toBeTruthy();
  });
});

describe("saved guide check", () => {
  const G1 = "11111111-1111-4111-8111-111111111111";
  const G2 = "22222222-2222-4222-8222-222222222222";
  const G3 = "33333333-3333-4333-8333-333333333333";
  const base = {
    enabled: true,
    releaseId: "poe2-1.0.0+r1",
    running: false,
    guides: [] as unknown[],
  };
  const status = (guideId: string, verdict: string, over: object = {}) => ({
    guideId,
    checkedAt: "2026-11-26T09:00:00.000Z",
    outcome: {
      kind: "status",
      status: {
        schemaVersion: 1,
        guideId,
        guideRevision: 0,
        fromReleaseId: "poe2-0.9.0+r1",
        toReleaseId: "poe2-1.0.0+r1",
        chain: ["poe2-0.9.0+r1", "poe2-1.0.0+r1"],
        factChanges: [],
        checkedAt: "2026-11-26T09:00:00.000Z",
        checkedReferences: 12,
        verdict,
        findings: [],
        ...over,
      },
    },
  });
  const json = (body: unknown, init: ResponseInit = { status: 200 }) =>
    Promise.resolve(new Response(JSON.stringify(body), init));

  function openPlanPage(fetchMock: ReturnType<typeof vi.fn>) {
    const appStatus: AppStatus = {
      appVersion: "0.0.0",
      server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-1.0.0+r1" },
      update: { state: "idle" },
      data: { state: "idle" },
      patch: { state: "unknown" },
    };
    window.astrolabe = {
      getStatus: () => Promise.resolve(appStatus),
      onStatus: () => () => undefined,
    } as never;
    vi.stubGlobal("fetch", fetchMock);
    window.location.hash = "#/plan";
    render(<App />);
  }

  afterEach(() => {
    delete window.astrolabe;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("lists a guide that could not be checked with its code", async () => {
    openPlanPage(
      vi.fn(() =>
        json({
          ...base,
          guides: [
            {
              guideId: G1,
              checkedAt: "2026-11-26T09:00:00.000Z",
              outcome: { kind: "error", code: "diff_missing", message: "The chain is incomplete." },
            },
          ],
        }),
      ),
    );
    expect(await screen.findByText("Could not be checked")).toBeTruthy();
    expect(screen.getByText(/diff_missing/)).toBeTruthy();
  });

  it("shows each verdict and says why a guide needs recalculation when only release facts changed", async () => {
    openPlanPage(
      vi.fn(() =>
        json({
          ...base,
          guides: [
            status(G1, "unaffected"),
            status(G2, "needs-recalc", { factChanges: ["pobVersion"] }),
            status(G3, "broken", {
              findings: [
                { ref: { kind: "gem", id: "g" }, impact: "removed", locations: ["/summary"] },
              ],
            }),
          ],
        }),
      ),
    );
    expect(await screen.findByText("Unaffected by the patch")).toBeTruthy();
    expect(screen.getByText("Needs recalculation")).toBeTruthy();
    expect(screen.getByText(/Path of Building version/)).toBeTruthy();
    expect(screen.getByText("Broken: uses removed content")).toBeTruthy();
    expect(screen.getByText(/1 removed, 0 changed of 12 entities/)).toBeTruthy();
  });

  it("shows the re-measurement after a Path of Building update, also without a catalog check", async () => {
    const remeasured = (guideId: string, verdict: string, stages: unknown[]) => ({
      kind: "status",
      status: {
        schemaVersion: 1,
        guideId,
        guideRevision: 0,
        fromPobVersion: "v0.4.0",
        toPobVersion: "v0.5.0",
        checkedAt: "2026-11-26T09:00:00.000Z",
        settings: {
          version: "remeasure-1",
          compareStats: ["CombinedDPS"],
          tolerance: { relative: 0.01, absolute: 0.5 },
        },
        verdict,
        stages,
      },
    });
    openPlanPage(
      vi.fn(() =>
        json({
          ...base,
          guides: [
            {
              ...status(G1, "unaffected"),
              remeasure: remeasured(G1, "outdated", [
                {
                  status: "moved",
                  stageKey: "act-1",
                  calcProfile: "mapping",
                  beforeCalcId: "c1",
                  afterCalcId: "c2",
                  drifts: [{ stat: "CombinedDPS", kind: "moved" }],
                },
              ]),
            },
            {
              guideId: G2,
              checkedAt: "2026-11-26T09:00:00.000Z",
              remeasure: remeasured(G2, "failed", [
                {
                  status: "failed",
                  stageKey: "act-2",
                  calcProfile: "mapping",
                  error: { code: "calc_failed", message: "PoB crashed." },
                },
                ...["act-3", "endgame"].map((stageKey) => ({
                  status: "failed",
                  stageKey,
                  calcProfile: "mapping",
                  error: {
                    code: "invalid_params",
                    message: "Passive node not in this tree version: op 3 (allocateNodes): 41875",
                  },
                })),
              ]),
            },
          ],
        }),
      ),
    );
    expect(await screen.findByText("Numbers outdated")).toBeTruthy();
    expect(screen.getByText(/Numbers moved in 1 of 1 stage runs\./)).toBeTruthy();
    expect(screen.getByText(/act-1 \(mapping\): CombinedDPS changed/)).toBeTruthy();
    expect(screen.getByText("Numbers could not be confirmed")).toBeTruthy();
    expect(
      screen.getByText(/PoB crashed\. \(calc_failed\) Affects 1 of 3 stage runs\./),
    ).toBeTruthy();
    // two runs fail on the same removed passive: one line, no engine message with op numbers
    expect(
      screen.getByText(
        /uses node 41875, which this Path of Building version no longer has\. Affects 2 of 3/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/op 3/)).toBeNull();
    expect(screen.getByText(/act-2 \(mapping\)/)).toBeTruthy();
  });

  it("says when the check is switched off instead of showing an empty list", async () => {
    openPlanPage(vi.fn(() => json({ ...base, enabled: false })));
    expect(await screen.findByText("Saved guides are not checked")).toBeTruthy();
  });

  it("shows the server's reason when loading fails, and can try again", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() =>
        json({ error: { code: "internal", message: "Disk is full." } }, { status: 500 }),
      )
      .mockImplementation(() => json(base));
    openPlanPage(fetchMock);
    expect(await screen.findByText("Disk is full.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No saved guide needs a check/)).toBeTruthy();
  });

  it("does not show an answer that does not match the contract as if it were data", async () => {
    openPlanPage(vi.fn(() => json({ nonsense: true })));
    expect(await screen.findByText(/does not understand/)).toBeTruthy();
  });

  it("keeps the last list when a later update fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() =>
        json({ ...base, running: true, guides: [status(G1, "unaffected")] }),
      )
      .mockImplementation(() =>
        json({ error: { message: "Server restarting." } }, { status: 503 }),
      );
    openPlanPage(fetchMock);
    expect(await screen.findByText("Unaffected by the patch")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByText(/Server restarting\./)).toBeTruthy();
    expect(screen.getByText("Unaffected by the patch")).toBeTruthy();
  });

  it("polls while the server checks, stops when it is done, and refreshes with a POST", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => json({ ...base, running: true }))
      .mockImplementation(() => json(base));
    openPlanPage(fetchMock);
    expect(await screen.findByText(/Checking…/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByText(/No saved guide needs a check/)).toBeTruthy();
    const calls = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock.mock.calls.length).toBe(calls);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    const last = fetchMock.mock.calls.at(-1) as [string, { method: string }];
    expect(last[0]).toBe("/api/guides/patch-status/refresh");
    expect(last[1].method).toBe("POST");
  });
});
