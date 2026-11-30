import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextUpgrades } from "@astrolabe/contracts/build";
import { GuideView } from "@astrolabe/contracts/guide";
import { publishedGuide } from "../fixtures/guide-fixture";
import { GearNextUpgrades, smallSafe } from "./GearNextUpgrades";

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

describe("GearNextUpgrades", () => {
  it("lists the upgrades in the given order with their measured numbers", () => {
    render(<GearNextUpgrades list={list} view={view} />);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    const [helm, boots, belt, gloves] = items as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(within(helm).getByText("Fixture Helm")).toBeTruthy();
    // a small gain per cost is shown with significant digits, never as 0
    expect(within(helm).getByText("0.000625")).toBeTruthy();
    expect(within(helm).getByText("42")).toBeTruthy();
    expect(within(helm).getByText("Cost in Fixture Orb")).toBeTruthy();
    expect(within(helm).getByText("400.0")).toBeTruthy();
    // a dependent slot changes with it and is named
    expect(within(helm).getByText(/Changes together with/).textContent).toContain(
      "Off Hand: left empty",
    );
    // a worse item is flagged, without a gain per cost
    expect(within(belt).getByText("Not an upgrade for this tier")).toBeTruthy();
    expect(within(belt).getByText("Uncalibrated: Not an upgrade.")).toBeTruthy();
    expect(screen.getByText(/2 more candidate\(s\) ranked lower/)).toBeTruthy();
    // a missing price stays uncalibrated, and so does the gain per cost
    expect(within(boots).getByText("Fixture Boots Base")).toBeTruthy();
    expect(
      within(boots).getByText("Uncalibrated: This item has no entry in the price book."),
    ).toBeTruthy();
    expect(within(boots).getByText("Uncalibrated: The gain per cost needs a price.")).toBeTruthy();
    expect(within(boots).getByRole("note").textContent).toContain("Fixture line PoB skips");
    // a failed calculation is said, not shown as a zero change
    expect(within(gloves).getAllByText("Unavailable: PoB gave no result").length).toBeGreaterThan(
      0,
    ); // The numbers are folded, but the summary line says what is missing or failed.
    const summary = (item: HTMLElement) => item.querySelector("summary")?.textContent ?? "";
    expect(summary(helm)).toBe("Why this order ");
    expect(summary(boots)).toContain("Uncalibrated");
    expect(summary(gloves)).toContain("A calculation failed");
  });

  it("shows a change or price below 1 with significant digits, never as 0 or 0.0", () => {
    render(<GearNextUpgrades list={list} view={view} />);
    const boots = within(screen.getByRole("list")).getAllByRole("listitem")[1] as HTMLElement;
    expect(within(boots).getByText("0.25")).toBeTruthy();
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
    // zero is exact and stays in the usual format
    expect(smallSafe(ready(0), "integer")).toBe("integer");
    expect(smallSafe({ status: "uncalibrated", reason: "x" }, "integer")).toBe("integer");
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
    render(<GearNextUpgrades list={emptied} view={view} />);
    const item = within(screen.getByRole("list")).getByRole("listitem");
    expect(item.textContent).toContain("Weapon left empty from the tier-b budget");
    expect(item.textContent).toContain("Off Hand: left empty");
  });

  it("says why a tier has no list and shows nothing for older guides", () => {
    const { container } = render(<GearNextUpgrades list={undefined} view={view} />);
    expect(container.textContent).toBe("");
    render(
      <GearNextUpgrades
        list={{ status: "unavailable", reason: "This is the highest budget tier of the run." }}
        view={view}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This is the highest budget tier of the run.",
    );
  });
});
