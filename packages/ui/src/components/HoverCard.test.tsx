import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EntityTooltip } from "./EntityTooltip";
import type { EntityTooltipView } from "./EntityTooltip";
import { HoverCard, placeBeside, placeCard } from "./HoverCard";
import { ItemTooltip } from "./ItemTooltip";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

describe("placeBeside", () => {
  const viewport = { width: 1000, height: 800 };
  const card = { width: 300, height: 200 };
  const trigger = { top: 300, bottom: 320, left: 420, width: 60 };

  it("opens a sub-card to the right of its parent card, level with the name", () => {
    expect(placeBeside(trigger, { left: 300, right: 600 }, card, viewport, 0, 8)).toEqual({
      top: 292,
      left: 608,
    });
  });

  it("opens to the left when the right has no room, and like a card when neither has", () => {
    expect(placeBeside(trigger, { left: 400, right: 800 }, card, viewport, 0, 8).left).toBe(92);
    expect(placeBeside(trigger, { left: 100, right: 800 }, card, viewport, 0, 8)).toEqual(
      placeCard(trigger, card, viewport, 0, 8),
    );
  });

  it("stays inside the window at the bottom and under the app bar", () => {
    const low = { ...trigger, top: 760, bottom: 780 };
    expect(placeBeside(low, { left: 300, right: 600 }, card, viewport, 0, 8).top).toBe(592);
    const high = { ...trigger, top: 10, bottom: 30 };
    expect(placeBeside(high, { left: 300, right: 600 }, card, viewport, 64, 8).top).toBe(64);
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

  it("pins on tap and unpins on the next tap; the events a tap emulates change nothing", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    const tap = () => {
      fireEvent.pointerDown(trigger, { pointerType: "touch" });
      fireEvent.pointerUp(trigger, { pointerType: "touch" });
      fireEvent.pointerOver(trigger, { pointerType: "touch" });
      fireEvent.focus(trigger);
      fireEvent.click(trigger);
      act(() => void vi.runAllTimers());
    };
    tap();
    expect(screen.getByRole("dialog", { name: "Test Gem" })).toBeTruthy();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    tap();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps a clicked card open when the pointer leaves, until Close or a click outside", () => {
    vi.useFakeTimers();
    render(
      <>
        <button type="button">Fixture outside</button>
        <HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>
      </>,
    );
    const trigger = screen.getByText("Test Gem");
    fireEvent.pointerOver(trigger, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    fireEvent.click(trigger);
    fireEvent.pointerOut(trigger, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(trigger.getAttribute("aria-controls")).toBe(screen.getByRole("dialog").id);
    expect(trigger.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Fixture outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("pins with Enter and moves the focus into the card", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("pins with Space and keeps a pinned card open while the page scrolls", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: " " });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("dialog").hasAttribute("inert")).toBe(false);
    fireEvent.scroll(window);
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("makes a card that is only shown inert, so Tab does not walk into it", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    fireEvent.pointerOver(screen.getByText("Test Gem"), { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("tooltip").hasAttribute("inert")).toBe(true);
  });

  it("sends Tab from the edges of a pinned card back to its name", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    act(() => void vi.runAllTimers());
    const closeButton = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(closeButton);
    fireEvent.keyDown(closeButton, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("dialog")).toBeTruthy();
    closeButton.focus();
    fireEvent.keyDown(closeButton, { key: "Tab" });
    expect(document.activeElement).toBe(trigger);
  });

  it("does not toggle on a held key or a key with a modifier", () => {
    vi.useFakeTimers();
    render(<HoverCard card={<EntityTooltip entity={gem} />}>Test Gem</HoverCard>);
    const trigger = screen.getByText("Test Gem");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(trigger, { key: " ", repeat: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("places a pinned sub-card again when its parent card has moved", () => {
    vi.useFakeTimers();
    const sub: EntityTooltipView = { ...gem, id: "fixture/sub", title: "Sub Entry" };
    // the parent card's right edge, which moves as the page scrolls
    let parentRight = 300;
    const rect = (left: number, right: number) =>
      ({ top: 0, bottom: 10, left, right, width: right - left, height: 10 }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      return this === dialogs[0] ? rect(parentRight - 200, parentRight) : rect(0, 0);
    });
    render(
      <HoverCard
        card={
          <EntityTooltip
            entity={{
              ...gem,
              lines: [
                <HoverCard key="sub" card={<EntityTooltip entity={sub} />}>
                  Sub Name
                </HoverCard>,
              ],
            }}
          />
        }
      >
        Test Gem
      </HoverCard>,
    );
    fireEvent.click(screen.getByText("Test Gem"));
    act(() => void vi.runAllTimers());
    fireEvent.click(screen.getByText("Sub Name"));
    act(() => void vi.runAllTimers());
    const subCard = () => screen.getByRole("dialog", { name: "Sub Name" });
    expect(subCard().style.left).toBe("300px");
    parentRight = 500;
    act(() => void fireEvent.scroll(window));
    expect(subCard().style.left).toBe("500px");
  });

  it("opens sub-cards from a pinned card and closes the innermost first", () => {
    vi.useFakeTimers();
    const sub: EntityTooltipView = { ...gem, id: "fixture/sub", title: "Sub Entry" };
    render(
      <HoverCard
        card={
          <EntityTooltip
            entity={{
              ...gem,
              lines: [
                <HoverCard key="sub" card={<EntityTooltip entity={sub} />}>
                  Sub Name
                </HoverCard>,
              ],
            }}
          />
        }
      >
        Test Gem
      </HoverCard>,
    );
    fireEvent.click(screen.getByText("Test Gem"));
    act(() => void vi.runAllTimers());
    const subName = screen.getByText("Sub Name");
    fireEvent.pointerOver(subName, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    expect(screen.getByRole("tooltip").textContent).toContain("Sub Entry");
    fireEvent.click(subName);
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    // a click inside the sub-card keeps both; Escape closes the sub-card, then the first card
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Sub Name" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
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

describe("React nodes in card texts (sub-cards on words)", () => {
  it("renders nodes in the description, the line groups and a modifier's content", () => {
    render(
      <>
        <EntityTooltip
          entity={{
            ...gem,
            description: (
              <>
                Hits apply <strong>Fixture Word</strong>
              </>
            ),
            lineGroups: [{ lines: [<em key="a">Group node</em>] }],
          }}
        />
        <ItemTooltip
          item={{
            id: "fixture/item",
            rarity: "normal",
            name: "Fixture Item",
            baseType: "Fixture Item",
            itemClass: "Fixture Class",
            properties: [],
            requirements: [],
            implicits: [
              {
                id: "i1",
                text: "Plain line",
                content: <span data-testid="mod-node">Node line</span>,
                kind: "implicit",
              },
            ],
            explicits: [],
            provenance: { kind: "sample", fixture: "test" },
          }}
        />
      </>,
    );
    expect(screen.getByText("Fixture Word").tagName).toBe("STRONG");
    expect(screen.getByText("Group node").tagName).toBe("EM");
    expect(screen.getByTestId("mod-node").textContent).toBe("Node line");
    expect(screen.queryByText("Plain line")).toBeNull();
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
