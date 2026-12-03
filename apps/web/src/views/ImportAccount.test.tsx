import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ImportAccount, reasonOf } from "./ImportAccount";
import type { DesktopBridge } from "../desktop/bridge";

// Fantasy account and items: the page is checked, not real data.
const base = { enabled: true, encryptionAvailable: true };

function bridgeWith(over: Partial<DesktopBridge>): void {
  Object.defineProperty(window, "astrolabe", {
    configurable: true,
    value: { ...over } as DesktopBridge,
  });
}
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "astrolabe");
});

describe("reasonOf", () => {
  it("drops Electron's prefix", () => {
    expect(
      reasonOf(new Error("Error invoking remote method 'x': PoeAccountError: Not saved here.")),
    ).toBe("Not saved here.");
  });
});

describe("ImportAccount", () => {
  it("shows nothing outside the desktop app", () => {
    const { container } = render(<ImportAccount />);
    expect(container.textContent).toBe("");
  });

  it("hands the cookie over once and clears the field", async () => {
    const save = vi.fn(() =>
      Promise.resolve({ ...base, configured: true, accountName: "Fix#1234" }),
    );
    bridgeWith({
      poeAccountStatus: () => Promise.resolve({ ...base, configured: false }),
      poeAccountSave: save,
    });
    render(<ImportAccount />);
    fireEvent.change(await screen.findByLabelText("Account name"), {
      target: { value: "Fix#1234" },
    });
    fireEvent.change(screen.getByLabelText(/POESESSID/), {
      target: { value: "abcdef0123456789abcdef0123456789" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Account Fix#1234/)).toBeTruthy();
    expect(save).toHaveBeenCalledWith({
      accountName: "Fix#1234",
      sessionId: "abcdef0123456789abcdef0123456789",
    });
    expect(document.body.textContent).not.toContain("abcdef0123456789");
  });

  it("says why saving failed", async () => {
    bridgeWith({
      poeAccountStatus: () => Promise.resolve({ ...base, configured: false }),
      poeAccountSave: () => Promise.reject(new Error("The account name looks like Name#1234.")),
    });
    render(<ImportAccount />);
    fireEvent.change(await screen.findByLabelText("Account name"), { target: { value: "x" } });
    fireEvent.change(screen.getByLabelText(/POESESSID/), { target: { value: "y" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/looks like Name#1234/)).toBeTruthy();
  });

  it("lets a damaged stored account be deleted", async () => {
    const clear = vi.fn(() => Promise.resolve({ ...base, configured: false }));
    bridgeWith({
      poeAccountStatus: () =>
        Promise.resolve({
          ...base,
          configured: false,
          storeProblem: "The stored account is damaged.",
        }),
      poeAccountClear: clear,
    });
    render(<ImportAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete stored account" }));
    expect(clear).toHaveBeenCalled();
    expect(await screen.findByLabelText("Account name")).toBeTruthy();
  });

  it("offers no setup where the system cannot encrypt", async () => {
    bridgeWith({
      poeAccountStatus: () =>
        Promise.resolve({ enabled: true, encryptionAvailable: false, configured: false }),
    });
    render(<ImportAccount />);
    expect(await screen.findByText(/cannot encrypt secrets/)).toBeTruthy();
    expect(screen.queryByLabelText(/POESESSID/)).toBeNull();
  });

  it("lists characters and the gear of the picked one", async () => {
    bridgeWith({
      poeAccountStatus: () =>
        Promise.resolve({ ...base, configured: true, accountName: "Fix#1234" }),
      poeAccountCharacters: () =>
        Promise.resolve([{ name: "Hero", className: "Fixture Class", level: 70, league: "L" }]),
      poeAccountGear: () =>
        Promise.resolve({
          character: "Hero",
          items: [
            {
              slot: "Helm",
              baseType: "Fixture Helm",
              name: "Fixture Crown",
              rarity: "rare",
              implicit: [],
              explicit: ["+5 to Life"],
            },
            { slot: "Flask", baseType: "Fixture Flask", implicit: [], explicit: [] },
          ],
        }),
    });
    render(<ImportAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Load my characters" }));
    fireEvent.click(await screen.findByRole("button", { name: "Hero" }));
    expect(await screen.findByText(/Fixture Crown, Fixture Helm/)).toBeTruthy();
    expect(screen.getByText("+5 to Life")).toBeTruthy();
    expect(screen.getByText(/Fixture Flask/)).toBeTruthy();
  });
});
