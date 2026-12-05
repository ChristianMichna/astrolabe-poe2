import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextUpgrades } from "@astrolabe/contracts/build";
import { GuideView } from "@astrolabe/contracts/guide";
import { publishedGuide } from "../fixtures/guide-fixture";
import {
  SlotUpgrade,
  UpgradeOrder,
  gainText,
  signed,
  smallSafe,
  upgradeRanks,
} from "./GearNextUpgrades";

afterEach(() => cleanup());

const view = GuideView.parse({
  guide: publishedGuide,
  catalogReleaseId: publishedGuide.metadata.dataReleaseId,
  current: true,
  gear: [],
  names: {
    "uniqueItem:Fixture Unique B": "Fixture Helm",
    "baseItem:Fixture/Items/BaseBeta": "Fixture Boots Base",
    "baseItem:Fixture/Currency/A": "Fixture Orb",
  },
  results: {},
  unresolved: [],
});

// Fixture values (calc-fake style): no game facts, only shapes and states.
const pob = (calcId: string) => ({
  kind: "pob",
  pobVersion: "v0.0.0-calc-fake",
  dataReleaseId: publishedGuide.metadata.dataReleaseId,
  calcProfile: "fixture-profile",
  calcId,
});
const market = {
  kind: "market",
  provider: "fixture-market",
  league: "Fixture League",
  fetchedAt: "2026-01-01T00:00:00Z",
  confidence: "high",
};
const derived = (formula: string, extra: unknown[] = []) => ({
  kind: "derived",
  formula,
  formulaVersion: "1",
  inputs: [pob("calc-tier"), pob("calc-candidate"), ...extra],
});
const list = NextUpgrades.parse({
  status: "ok",
  calcProfile: "fixture-profile",
  metrics: ["FixtureStatA"],
  entries: [
    {
      slot: "Helmet",
      candidate: {
        kind: "item",
        item: { kind: "unique", uniqueId: "Fixture Unique B" },
        fromTier: "tier-b",
        with: [{ slot: "Off Hand" }],
      },
      deltas: {
        status: "ok",
        value: { FixtureStatA: 42 },
        source: derived("gear.upgrade-delta"),
      },
      gain: { status: "ok", value: 0.25, source: derived("gear.upgrade-gain") },
      price: {
        status: "ok",
        value: { amount: 400, currencyItemId: "Fixture/Currency/A" },
        source: market,
      },
      gainPerCost: {
        status: "ok",
        value: 0.000625,
        source: derived("gear.upgrade-gain-per-cost", [market]),
      },
    },
    {
      slot: "Boots",
      candidate: {
        kind: "item",
        item: {
          kind: "crafted",
          baseItemId: "Fixture/Items/BaseBeta",
          rarity: "fixture_rarity",
          mods: [],
        },
        fromTier: "tier-b",
      },
      deltas: {
        status: "ok",
        value: { FixtureStatA: 0.25 },
        source: derived("gear.upgrade-delta"),
      },
      unsupportedLines: ["Fixture line PoB skips"],
      gain: { status: "ok", value: 0.1, source: derived("gear.upgrade-gain") },
      price: { status: "uncalibrated", reason: "This item has no entry in the price book." },
      gainPerCost: { status: "uncalibrated", reason: "The gain per cost needs a price." },
    },
    {
      slot: "Belt",
      candidate: {
        kind: "item",
        item: { kind: "unique", uniqueId: "Fixture Unique B" },
        fromTier: "tier-b",
      },
      deltas: { status: "ok", value: { FixtureStatA: -2 }, source: derived("gear.upgrade-delta") },
      gain: { status: "ok", value: -0.01, source: derived("gear.upgrade-gain") },
      notAnUpgrade: true,
      price: { status: "uncalibrated", reason: "no market price" },
      gainPerCost: { status: "uncalibrated", reason: "Not an upgrade." },
    },
    {
      slot: "Gloves",
      candidate: {
        kind: "item",
        item: { kind: "unique", uniqueId: "Fixture Unique B" },
        fromTier: "tier-b",
      },
      deltas: { status: "failed", error: { code: "calc_failed", message: "PoB gave no result" } },
      gain: { status: "failed", error: { code: "calc_failed", message: "PoB gave no result" } },
      price: { status: "uncalibrated", reason: "no market price" },
      gainPerCost: {
        status: "failed",
        error: { code: "calc_failed", message: "PoB gave no result" },
      },
    },
  ],
  notMeasured: 2,
});

describe("upgrade order and slot upgrade", () => {
  it("ranks the slots by list position and leaves out what is no upgrade", () => {
    const ranks = upgradeRanks(list);
    expect([...ranks.entries()]).toEqual([
      ["Helmet", 1],
      ["Boots", 2],
      ["Gloves", 4],
    ]);
  });

  it("says the gain in plain words, without sources or weights", () => {
    if (list.status !== "ok") throw new Error("fixture changed");
    const helm = list.entries[0];
    if (helm === undefined) throw new Error("fixture changed");
    expect(gainText(helm, ["CombinedDPS", "TotalEHP"])).toBe("");
    const real = {
      ...helm,
      deltas: {
        status: "ok" as const,
        value: { CombinedDPS: 906.4, TotalEHP: -651, SpiritUnreserved: 3, MissingFireResist: 0 },
        source: helm.deltas.status === "ok" ? helm.deltas.source : undefined,
      },
    };
    expect(gainText(real as typeof helm, ["CombinedDPS", "TotalEHP", "MissingFireResist"])).toBe(
      "+906 damage, −651 effective health",
    );
    expect(signed(0.25)).toBe("+0.25");
    expect(signed(-1500)).toBe("−1,500");
  });

  it("shows the next item of the slot with its price, and the numbers only when asked", () => {
    render(<SlotUpgrade list={list} slot="Helmet" view={view} />);
    const group = screen.getByRole("group", { name: "Helmet: next upgrade" });
    expect(group.textContent).toContain(
      "Next upgrade: Fixture Helm (tier-b budget, together with Off Hand)",
    );
    expect(within(group).getByText("about 400 Fixture Orb")).toBeTruthy();
    // no raw sources or weights outside the folded details
    const shown = group.cloneNode(true) as HTMLElement;
    shown.querySelector("details")?.remove();
    expect(shown.textContent).not.toMatch(/gear\.upgrade|Derived|weighted/i);
    expect(group.querySelector("details")?.hasAttribute("open")).toBe(false);
  });

  it("leaves out a missing price quietly and says an item that is no upgrade", () => {
    render(<SlotUpgrade list={list} slot="Boots" view={view} />);
    const boots = screen.getByRole("group", { name: "Boots: next upgrade" });
    expect(boots.textContent).not.toMatch(/uncalibrated|price/i);
    expect(within(boots).getByRole("note").textContent).toContain("Fixture line PoB skips");
    cleanup();
    render(<SlotUpgrade list={list} slot="Belt" view={view} />);
    const belt = screen.getByRole("group", { name: "Belt: next upgrade" });
    expect(belt.textContent).toContain("Not an upgrade yet");
    expect(belt.querySelector(".gear-mark--order")).toBeNull();
  });

  it("keeps a box for a slot without an entry, so nothing jumps", () => {
    render(<SlotUpgrade list={list} slot="Chest" view={view} />);
    expect(screen.getByRole("group", { name: "Chest: next upgrade" }).textContent).toBe(
      "No upgrade planned for this slot.",
    );
    cleanup();
    const { container } = render(<SlotUpgrade list={undefined} slot="Chest" view={view} />);
    expect(container.textContent).toBe("");
  });

  it("says a failed calculation instead of showing a zero change", () => {
    render(<SlotUpgrade list={list} slot="Gloves" view={view} />);
    const gloves = screen.getByRole("group", { name: "Gloves: next upgrade" });
    expect(within(gloves).getByRole("alert").textContent).toBe("Calculation failed");
    expect(within(gloves).getByRole("alert").getAttribute("title")).toBe("PoB gave no result");
  });

  it("names a slot the next tier leaves empty", () => {
    const emptied = NextUpgrades.parse({
      status: "ok",
      calcProfile: "fixture-profile",
      metrics: ["FixtureStatA"],
      entries: [
        {
          slot: "Weapon",
          candidate: { kind: "item", fromTier: "tier-b", with: [{ slot: "Off Hand" }] },
          deltas: { status: "uncalibrated", reason: "The tier-b tier leaves Weapon empty." },
          gain: { status: "uncalibrated", reason: "The tier-b tier leaves Weapon empty." },
          price: { status: "uncalibrated", reason: "Nothing is bought." },
          gainPerCost: { status: "uncalibrated", reason: "The tier-b tier leaves Weapon empty." },
        },
      ],
    });
    render(<SlotUpgrade list={emptied} slot="Weapon" view={view} />);
    const group = screen.getByRole("group", { name: "Weapon: next upgrade" });
    expect(group.textContent).toContain("leave the slot empty");
    expect(group.textContent).toContain("together with Off Hand");
  });

  it("picks a slot from the order row", () => {
    const onSelect = vi.fn();
    render(<UpgradeOrder list={list} selected="Helmet" onSelect={onSelect} />);
    const nav = screen.getByRole("navigation", { name: "Upgrade order" });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["1Helmet", "2Boots", "4Gloves"]);
    expect(buttons[0]?.getAttribute("aria-current")).toBe("true");
    fireEvent.click(buttons[1] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("Boots");
  });

  it("shows nothing for older guides and says why a tier has no list", () => {
    const { container } = render(
      <UpgradeOrder list={undefined} selected={null} onSelect={() => undefined} />,
    );
    expect(container.textContent).toBe("");
    render(
      <UpgradeOrder
        list={{ status: "unavailable", reason: "This is the highest budget tier of the run." }}
        selected={null}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This is the highest budget tier of the run.",
    );
  });

  it("shows a change or price below 1 with significant digits, never as 0 or 0.0", () => {
    const ready = (value: number) =>
      ({
        status: "ready",
        value,
        provenance: { kind: "pob", pobVersion: "v", calcProfile: "p" },
      }) as const;
    expect(smallSafe(ready(0.05), "decimal1")).toBe("ratio");
    expect(smallSafe(ready(-0.4), "integer")).toBe("ratio");
    expect(smallSafe(ready(1), "decimal1")).toBe("decimal1");
    expect(smallSafe(ready(-1500), "integer")).toBe("integer");
    expect(smallSafe(ready(0), "integer")).toBe("integer");
    expect(smallSafe({ status: "uncalibrated", reason: "x" }, "integer")).toBe("integer");
  });
});
