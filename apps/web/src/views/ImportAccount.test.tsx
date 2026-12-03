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

  it("filters a long character list by name, league and class", async () => {
    bridgeWith({
      poeAccountStatus: () => Promise.resolve({ ...base, configured: true, accountName: "F#1234" }),
      poeAccountCharacters: () =>
        Promise.resolve([
          { name: "Alpha", className: "ClassA", level: 10, league: "L1" },
          { name: "Beta", className: "ClassB", level: 90, league: "L2" },
          { name: "Gamma", className: "ClassA", level: 50, league: "L2" },
        ]),
    });
    render(<ImportAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Load my characters" }));
    expect(await screen.findByText("3 of 3 characters")).toBeTruthy();
    // highest level first
    const order = screen
      .getAllByRole("button", { name: /^(Alpha|Beta|Gamma)/ })
      .map((b) => b.textContent?.replace(/ClassA.*|ClassB.*/, ""));
    expect(order).toEqual(["Beta", "Gamma", "Alpha"]);
    fireEvent.change(screen.getByLabelText("League"), { target: { value: "L2" } });
    expect(screen.getByText("2 of 3 characters")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Class"), { target: { value: "ClassA" } });
    expect(screen.getByText("1 of 3 characters")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search characters"), { target: { value: "zzz" } });
    expect(screen.getByText("0 of 3 characters")).toBeTruthy();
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
    fireEvent.click(await screen.findByRole("button", { name: /Hero/ }));
    expect(await screen.findByText(/Fixture Crown, Fixture Helm/)).toBeTruthy();
    expect(screen.getByText("+5 to Life")).toBeTruthy();
    expect(screen.getByText(/Fixture Flask/)).toBeTruthy();
  });
});
