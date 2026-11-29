import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EntityTooltip } from "./EntityTooltip";
import type { EntityTooltipView } from "./EntityTooltip";
import { HoverCard, placeCard } from "./HoverCard";
import { ItemTooltip } from "./ItemTooltip";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Fantasy fixture for layout tests only; not game data.
const gem: EntityTooltipView = {
  id: "fixture/gem",
  tone: "gem",
  kicker: ["Skill gem", "Test kind"],
  title: "Test Gem",
  subtitle: "Level 7",
  tags: ["tag a", "tag b"],
  requirements: [{ label: "Level", value: "9", met: true }],
  lines: ["Effect line one", "Effect line two"],
  note: "Test note",
  provenance: { kind: "sample", fixture: "test" },
};

describe("placeCard", () => {
  const viewport = { width: 1000, height: 800 };
  const card = { width: 300, height: 200 };

  it("opens below the trigger, centred on it", () => {
    expect(
      placeCard({ top: 100, bottom: 120, left: 400, width: 100 }, card, viewport, 0, 8),
    ).toEqual({ top: 128, left: 300 });
  });

  it("opens above when there is no room below", () => {
    expect(
      placeCard({ top: 700, bottom: 720, left: 400, width: 100 }, card, viewport, 0, 8),
    ).toEqual({ top: 492, left: 300 });
  });

  it("never opens under the app bar at the top", () => {
    const tall = { width: 300, height: 700 };
    const place = placeCard(
      { top: 300, bottom: 320, left: 400, width: 100 },
      tall,
      viewport,
      64,
      8,
    );
    expect(place.top).toBeGreaterThanOrEqual(64);
  });

  it("stays inside the window at both edges", () => {
    expect(
      placeCard({ top: 100, bottom: 120, left: 0, width: 20 }, card, viewport, 0, 8).left,
    ).toBe(8);
    expect(
      placeCard({ top: 100, bottom: 120, left: 980, width: 20 }, card, viewport, 0, 8).left,
    ).toBe(692);
  });
});

describe("HoverCard", () => {
  it("shows the card after hovering and hides it on leave", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOver(trigger, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("tooltip")).toBeTruthy();
    expect(trigger.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    fireEvent.pointerOut(trigger, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens on keyboard focus and closes with Escape", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    fireEvent.focus(screen.getByText("Test Gem"));
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("closes when the name loses focus and when the page scrolls", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    fireEvent.focus(trigger);
    act(() => void vi.runAllTimers());
    fireEvent.blur(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOver(trigger, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.scroll(window);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps Escape for the focused element when the card was opened by the mouse", () => {
    vi.useFakeTimers();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <input aria-label="Fixture field" />
        <HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>
      </div>,
    );
    fireEvent.pointerOver(screen.getByText("Test Gem"), { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    const field = screen.getByRole("textbox", { name: "Fixture field" });
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("opens and closes on tap, and the events a tap emulates do not reopen it", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    const tap = () => {
      fireEvent.pointerDown(trigger, { pointerType: "touch" });
      fireEvent.pointerUp(trigger, { pointerType: "touch" });
      fireEvent.pointerOver(trigger, { pointerType: "touch" });
      fireEvent.focus(trigger);
      act(() => void vi.runAllTimers());
    };
    tap();
    expect(screen.getByRole("tooltip")).toBeTruthy();
    tap();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("EntityTooltip", () => {
  it("shows kicker, title, tags, requirements, lines and note", () => {
    render(<EntityTooltip entity={gem} />);
    expect(screen.getByRole("article", { name: "Skill gem: Test Gem" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Test Gem" })).toBeTruthy();
    expect(screen.getByText("Level 7")).toBeTruthy();
    expect(screen.getByText("tag a, tag b")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Effects" }).children).toHaveLength(2);
    expect(screen.getByText("Test note")).toBeTruthy();
  });

  it("leaves out empty sections", () => {
    const plain: EntityTooltipView = {
      id: gem.id,
      tone: gem.tone,
      kicker: gem.kicker,
      title: gem.title,
      tags: [],
      lines: [],
      provenance: gem.provenance,
    };
    render(<EntityTooltip entity={plain} />);
    expect(screen.queryByRole("list", { name: "Effects" })).toBeNull();
  });

  it("shows each line group in its own section with its caption", () => {
    const grouped: EntityTooltipView = {
      ...gem,
      lines: [],
      lineGroups: [
        { label: "Set one", lines: ["Group line one", "Group line two"] },
        { lines: ["Unlabelled line"] },
        { label: "Empty set", lines: [] },
      ],
    };
    render(<EntityTooltip entity={grouped} />);
    expect(screen.getByText("Set one")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Set one" }).children).toHaveLength(2);
    expect(screen.getByRole("list", { name: "Effects" }).children).toHaveLength(1);
    expect(screen.queryByText("Empty set")).toBeNull();
  });
});

describe("ItemTooltip art", () => {
  it("shows the item image when it has one", () => {
    const { container } = render(
      <ItemTooltip
        item={{
          id: "fixture/art",
          rarity: "unique",
          name: "Test Unique",
          baseType: "Test Base",
          itemClass: "Test Class",
          properties: [],
          requirements: [],
          implicits: [],
          explicits: [],
          art: "/fixture.png",
          provenance: { kind: "sample", fixture: "test" },
        }}
      />,
    );
    expect(container.querySelector("img.ef-item__art")?.getAttribute("src")).toBe("/fixture.png");
  });

  it("credits the image, captions the values, shows the note and hides an image that fails", () => {
    const { container } = render(
      <ItemTooltip
        item={{
          id: "fixture/art",
          rarity: "normal",
          name: "Test Base",
          baseType: "Test Base",
          itemClass: "Test Class",
          properties: [{ label: "Fixture value", value: "3" }],
          propertiesCaption: "Fixture caption",
          requirements: [],
          implicits: [],
          explicits: [],
          art: "/fixture.png",
          artCredit: "Fixture credit",
          note: "Fixture note",
          provenance: { kind: "sample", fixture: "test" },
        }}
      />,
    );
    expect(screen.getByText("Fixture credit")).toBeTruthy();
    expect(screen.getByText("Fixture caption")).toBeTruthy();
    expect(screen.getByText("Fixture note")).toBeTruthy();
    const img = container.querySelector("img.ef-item__art");
    expect(img).not.toBeNull();
    if (img !== null) fireEvent.error(img);
    expect((img as HTMLImageElement | null)?.hidden).toBe(true);
  });

  it("shows no credit on a card without an image", () => {
    render(<EntityTooltip entity={{ ...gem, artCredit: "Fixture credit" }} />);
    expect(screen.queryByText("Fixture credit")).toBeNull();
  });
});
