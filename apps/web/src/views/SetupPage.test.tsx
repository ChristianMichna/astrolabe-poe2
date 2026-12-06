import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { SETUP_SEEN_KEY, SetupPage, TEST_SENTENCE } from "./SetupPage";
import { SetupOffer } from "./SetupOffer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.astrolabe;
  window.localStorage.clear();
});

function bridge(extra: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    installClaudeExtension: vi.fn(() =>
      Promise.resolve({ ok: true, message: "Opened the extension." }),
    ),
    copyClaudeCodeCommand: vi.fn(() => Promise.resolve({ ok: true, message: "Copied." })),
    ...extra,
  } as unknown as DesktopBridge;
}

const status = (at: string | null) =>
  vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ mcpLastCallAt: at }), { status: 200 })),
  );

describe("SetupPage", () => {
  it("says it needs the desktop app in a plain browser", () => {
    render(<SetupPage />);
    expect(screen.getByText("Setup needs the desktop app")).toBeTruthy();
  });

  it("copies the test sentence through the desktop bridge, not the Clipboard API", async () => {
    const copyText = vi.fn(() => Promise.resolve({ ok: true, message: "Copied." }));
    window.astrolabe = bridge({ copyText });
    const refused = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: refused },
      configurable: true,
    });
    vi.stubGlobal("fetch", status(null));
    render(<SetupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Copy sentence" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith(TEST_SENTENCE);
    expect(refused).not.toHaveBeenCalled();
    expect(screen.queryByText(/could not be copied/)).toBeNull();
  });

  it("tells the player to copy by hand when the app cannot copy", async () => {
    window.astrolabe = bridge({
      copyText: vi.fn(() => Promise.resolve({ ok: false, message: "no" })),
    });
    vi.stubGlobal("fetch", status(null));
    render(<SetupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Copy sentence" }));
    expect(await screen.findByText(/could not be copied/)).toBeTruthy();
  });

  it("installs the extension, waits for Claude and remembers that it is connected", async () => {
    const b = bridge();
    window.astrolabe = b;
    const fetchMock = status(null);
    vi.stubGlobal("fetch", fetchMock);
    render(<SetupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Install Claude extension" }));
    expect(await screen.findByText("Opened the extension.")).toBeTruthy();
    expect(b.installClaudeExtension).toHaveBeenCalled();
    expect(screen.getByText(/Waiting for Claude’s first call/)).toBeTruthy();
    expect(window.localStorage.getItem(SETUP_SEEN_KEY)).toBeNull();

    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ mcpLastCallAt: "2026-12-04T12:00:00.000Z" }), {
          status: 200,
        }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    await waitFor(() => expect(screen.getByText("You are ready")).toBeTruthy(), {
      timeout: 4000,
    });
    expect(window.localStorage.getItem(SETUP_SEEN_KEY)).toBe("1");
  }, 15000);

  it("offers the Claude Code command on its own path and shows a failure", async () => {
    window.astrolabe = bridge({
      copyClaudeCodeCommand: vi.fn(() => Promise.reject(new Error("Clipboard is locked."))),
    });
    vi.stubGlobal("fetch", status(null));
    render(<SetupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy Claude Code command" }));
    expect(await screen.findByText("Clipboard is locked.")).toBeTruthy();
  });
});

describe("SetupOffer", () => {
  it("shows until the player says not now", () => {
    render(<SetupOffer />);
    expect(screen.getByText("Connect Claude to plan your own builds")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText("Connect Claude to plan your own builds")).toBeNull();
    expect(window.localStorage.getItem(SETUP_SEEN_KEY)).toBe("1");
  });

  it("stays away after the setup was seen", () => {
    window.localStorage.setItem(SETUP_SEEN_KEY, "1");
    render(<SetupOffer />);
    expect(screen.queryByText("Connect Claude to plan your own builds")).toBeNull();
  });
});
