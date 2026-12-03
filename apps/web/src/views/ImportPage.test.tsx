import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { parseRoute } from "../shell/route";
import { ImportPage } from "./ImportPage";

// Fantasy values: the page is checked, not PoB's numbers.
const result = (profile: string, extra: object = {}) => ({
  calcId: `calc-${profile}`,
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: profile,
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats: { CombinedDPS: 1234, TotalEHP: 5678, MissingFireResist: 9, SpiritUnreserved: 0 },
  warnings: [],
  unsupportedMods: [],
  ...extra,
});
const view = {
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  loadWarnings: ["Fixture item was not found"],
  profiles: [
    {
      profile: "mapping",
      outcome: {
        status: "ok",
        result: result("mapping", { unsupportedMods: ["Fixture unsupported line"] }),
      },
    },
    {
      profile: "pinnacle",
      outcome: {
        status: "failed",
        error: { code: "calc_failed", message: "Fixture calc failure" },
      },
    },
  ],
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    poeAccountStatus: () =>
      Promise.resolve({ enabled: false, encryptionAvailable: true, configured: false }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "astrolabe");
});

describe("import route", () => {
  it("knows the import route", () => {
    expect(parseRoute("#/import")).toBe("import");
  });
});

describe("import page in a browser", () => {
  it("says it needs the desktop app", () => {
    Reflect.deleteProperty(window, "astrolabe");
    render(<ImportPage />);
    expect(screen.getByText("Import needs the desktop app")).toBeTruthy();
  });
});

describe("import page", () => {
  const paste = async (code: string) => {
    const box = await screen.findByLabelText("Path of Building code");
    fireEvent.change(box, { target: { value: code } });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
  };

  it("keeps Calculate off until a code is pasted", async () => {
    render(<ImportPage />);
    const button = await screen.findByRole("button", { name: "Calculate" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends the trimmed code and shows numbers, warnings, failures and left-out lines", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json(view);
    });
    render(<ImportPage />);
    await paste("  fixture-code  ");
    await waitFor(() => expect(screen.getByText("Numbers · mapping")).toBeTruthy());
    expect(bodies).toEqual([{ code: "fixture-code" }]);
    expect(screen.getByText("Fixture item was not found")).toBeTruthy();
    expect(screen.getByText("Fixture unsupported line")).toBeTruthy();
    // A profile PoB could not calculate is said, not shown with zeros.
    expect(screen.getByText("Profile pinnacle could not be calculated")).toBeTruthy();
    expect(screen.getByText("Fixture calc failure")).toBeTruthy();
    expect(screen.getByText(/Path of Building v0.0.1-test · game data poe2-0.0\+r1/)).toBeTruthy();
    // The engine's numbers are shown with their value.
    expect(screen.getAllByText(/1,234/).length).toBeGreaterThan(0);
    // The review names the weak spot the engine reported, and only that.
    expect(screen.getByText("Resistances are below their cap")).toBeTruthy();
    expect(screen.getAllByText("Fire resistance missing").length).toBeGreaterThan(0);
    expect(screen.queryByText("Spirit is left over")).toBeNull();
  });

  it("drops the result when the code is changed", async () => {
    vi.stubGlobal("fetch", () => json(view));
    render(<ImportPage />);
    await paste("fixture-code");
    await waitFor(() => expect(screen.getByText("Numbers · mapping")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Path of Building code"), {
      target: { value: "another-code" },
    });
    expect(screen.queryByText("Numbers · mapping")).toBeNull();
  });

  it("says a missing number is uncalibrated, never 0", async () => {
    const missing = {
      ...view,
      profiles: [
        {
          profile: "mapping",
          outcome: { status: "ok", result: result("mapping", { stats: {} }) },
        },
      ],
    };
    vi.stubGlobal("fetch", () => json(missing));
    render(<ImportPage />);
    await paste("fixture-code");
    await waitFor(() => expect(screen.getByText("Numbers · mapping")).toBeTruthy());
    expect(screen.getAllByText(/uncalibrated/i).length).toBeGreaterThan(0);
    // Silence is not "fine": the review says what it could not check.
    expect(screen.getByText("The review could not check everything")).toBeTruthy();
    expect(screen.getByText(/did not report: .*Spirit left/)).toBeTruthy();
  });

  it("shows PoB's reason when it cannot load the code", async () => {
    vi.stubGlobal("fetch", () =>
      json(
        {
          error: {
            code: "invalid_request",
            message: "Path of Building could not load this build: bad",
          },
        },
        400,
      ),
    );
    render(<ImportPage />);
    await paste("nonsense");
    await waitFor(() => expect(screen.getByText(/could not load this build: bad/)).toBeTruthy());
    expect(screen.queryByText(/Numbers ·/)).toBeNull();
  });

  it("does not trust an answer in a shape this version does not know", async () => {
    vi.stubGlobal("fetch", () => json({ profiles: "nothing" }));
    render(<ImportPage />);
    await paste("fixture-code");
    await waitFor(() => expect(screen.getByText(/does not understand/)).toBeTruthy());
  });
});
