import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ImportItemCheck } from "./ImportItemCheck";

// Fantasy values: the page is checked, not PoB's numbers.
const pob = (calcId: string) => ({
  kind: "pob" as const,
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "mapping",
  calcId,
});
const derived = (formula: string, inputs: unknown[]) => ({
  kind: "derived" as const,
  formula,
  formulaVersion: "1",
  inputs,
});
const okSlot = (slot: string, gain: number, opens: string[] = []) => ({
  slot,
  deltas: {
    status: "ok" as const,
    value: { FixDps: 10, FixGap: 1 },
    source: derived("review.upgrade-delta", [pob("calc-base"), pob(`calc-${slot}`)]),
  },
  unsupportedLines: ["+1 to fixture odd"],
  gain: {
    status: "ok" as const,
    value: gain,
    source: derived("review.upgrade-gain", [pob("calc-base"), pob(`calc-${slot}`)]),
  },
  notAnUpgrade: gain <= 0,
  fixes: [],
  opens,
});
const view = {
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "mapping",
  weights: { FixDps: 1 },
  guards: [{ stat: "FixGap", when: "above-zero" }],
  base: { stats: { FixDps: 100, FixGap: 0 }, source: pob("calc-base") },
  item: { name: "Grim Crown", base: "Fixture Helm" },
  slots: [
    okSlot("Fix Ring 1", 0.1),
    okSlot("Fix Ring 2", -0.1),
    {
      slot: "Fix Ring 3",
      deltas: { status: "failed" as const, error: { code: "calc_failed", message: "no fit" } },
      gain: { status: "failed" as const, error: { code: "calc_failed", message: "no fit" } },
      unsupportedLines: [],
      notAnUpgrade: false,
      fixes: [],
      opens: [],
    },
  ],
};
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImportItemCheck", () => {
  it("sends the pasted text only when asked and shows what changes in each slot", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return json(view);
    });
    render(<ImportItemCheck code="fixture-code" />);
    expect((screen.getByRole("button", { name: "Check item" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText("Item text"), { target: { value: "Rarity: Rare" } });
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Check item" }));
    const result = await screen.findByRole("region", { name: "Item check result" });
    expect(calls).toEqual([
      { url: "/api/pob/item-check", body: { code: "fixture-code", itemText: "Rarity: Rare" } },
    ]);
    const slots = within(result).getAllByRole("listitem");
    expect(within(slots[0] as HTMLElement).getByText("Upgrade")).toBeTruthy();
    expect(within(slots[1] as HTMLElement).getByText("Not an upgrade")).toBeTruthy();
    expect(within(slots[2] as HTMLElement).getByText("Could not be calculated")).toBeTruthy();
    expect(within(slots[0] as HTMLElement).getByText(/\+1 to fixture odd/)).toBeTruthy();
  });

  it("says why an item could not be checked", async () => {
    vi.stubGlobal("fetch", () =>
      json({ error: { code: "invalid_request", message: "That is not an item." } }, 400),
    );
    render(<ImportItemCheck code="fixture-code" />);
    fireEvent.change(screen.getByLabelText("Item text"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Check item" }));
    expect(await screen.findByText("That is not an item.")).toBeTruthy();
  });

  it("drops a result when the text changes", async () => {
    vi.stubGlobal("fetch", () => json(view));
    render(<ImportItemCheck code="fixture-code" />);
    fireEvent.change(screen.getByLabelText("Item text"), { target: { value: "Rarity: Rare" } });
    fireEvent.click(screen.getByRole("button", { name: "Check item" }));
    await screen.findByRole("region", { name: "Item check result" });
    fireEvent.change(screen.getByLabelText("Item text"), { target: { value: "other" } });
    expect(screen.queryByRole("region", { name: "Item check result" })).toBeNull();
  });
});
