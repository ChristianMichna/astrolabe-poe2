import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Tour, placePopover, type TourStepView } from "./Tour";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

// Fantasy fixture for behaviour tests only; not product copy.
const steps: TourStepView[] = [
  { id: "a", title: "First", body: "Body one" },
  { id: "b", title: "Second", body: "Body two", target: ['[data-t="b"]'] },
  { id: "c", title: "Third", body: "Body three", target: ['[data-t="missing"]'] },
];

function mountTarget() {
  const element = document.createElement("button");
  element.dataset["t"] = "b";
  element.getBoundingClientRect = () =>
    ({ top: 40, left: 200, width: 100, height: 30, right: 300, bottom: 70 }) as DOMRect;
  document.body.append(element);
  return element;
}

function setup(index = 0) {
  const onIndexChange = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <Tour steps={steps} index={index} onIndexChange={onIndexChange} onClose={onClose} />,
  );
  return { onIndexChange, onClose, ...view };
}

describe("Tour", () => {
  beforeEach(() => {
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1200);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  });

  it("shows the step counter, title and body as a dialog", () => {
    setup(0);
    const dialog = screen.getByRole("dialog", { name: "First" });
    expect(dialog.textContent).toContain("Step 1 of 3");
    expect(dialog.textContent).toContain("Body one");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Previous step" }).disabled).toBe(
      true,
    );
  });

  it("goes forward and back through the callbacks", () => {
    mountTarget();
    const { onIndexChange } = setup(1);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(onIndexChange).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(onIndexChange).toHaveBeenCalledWith(0);
  });

  it("finishes on the last step and offers no skip there", () => {
    vi.useFakeTimers();
    const { onClose } = setup(2);
    // The element of this step does not exist, so the card shows once the wait is over.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByText("Skip tour")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Finish tour" }));
    expect(onClose).toHaveBeenCalledWith("finished");
    vi.useRealTimers();
  });

  it("skips from the button and with Escape", () => {
    const { onClose } = setup(0);
    fireEvent.click(screen.getByText("Skip tour"));
    expect(onClose).toHaveBeenLastCalledWith("skipped");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("steps with the arrow keys", () => {
    mountTarget();
    const { onIndexChange } = setup(1);
    fireEvent.keyDown(document, { key: "ArrowRight" });
    expect(onIndexChange).toHaveBeenCalledWith(2);
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(onIndexChange).toHaveBeenCalledWith(0);
  });

  it("frames the element of the step and glides the card next to it", () => {
    mountTarget();
    const { container } = setup(1);
    expect(document.body.querySelector(".ef-tour__spot")).not.toBeNull();
    expect(document.body.querySelector(".ef-tour__dim")).toBeNull();
    expect(screen.getByRole("dialog").className).toContain("ef-tour__card--bottom");
    expect(container.innerHTML).toBe(""); // portal: nothing inside the render root
  });

  it("centres the card over the dimmed app when its element never shows up", () => {
    vi.useFakeTimers();
    setup(2);
    expect(screen.getByRole("dialog", { hidden: true }).style.visibility).toBe("hidden");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(document.body.querySelector(".ef-tour__dim")).not.toBeNull();
    expect(screen.getByRole("dialog").className).toContain("ef-tour__card--center");
    vi.useRealTimers();
  });

  it("keeps focus on the card with Tab", () => {
    setup(0);
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    const next = screen.getByRole("button", { name: "Next step" });
    next.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("Skip tour"));
  });
});

describe("placePopover", () => {
  const viewport = { width: 1000, height: 700 };
  const card = { width: 300, height: 160 };

  it("sits below the element with the arrow under its middle", () => {
    const place = placePopover({ top: 40, left: 400, width: 100, height: 30 }, card, viewport);
    expect(place.side).toBe("bottom");
    expect(place.top).toBe(40 + 30 + 6 + 14);
    expect(place.left).toBe(450 - 150);
    expect(place.arrow).toBe(150);
  });

  it("flips above when there is no room below", () => {
    const place = placePopover({ top: 600, left: 400, width: 100, height: 30 }, card, viewport);
    expect(place.side).toBe("top");
    expect(place.top).toBeLessThan(600);
  });

  it("keeps the card inside the window and the arrow on the element", () => {
    const place = placePopover({ top: 40, left: 960, width: 30, height: 30 }, card, viewport);
    expect(place.left + card.width).toBeLessThanOrEqual(1000 - 12);
    expect(place.arrow).toBeGreaterThan(card.width / 2);
  });

  it("moves beside the element when it fills the height", () => {
    const place = placePopover({ top: 0, left: 20, width: 100, height: 700 }, card, viewport);
    expect(place.side).toBe("right");
  });

  it("centres over an element as large as the window", () => {
    const place = placePopover({ top: 0, left: 0, width: 1000, height: 700 }, card, viewport);
    expect(place.side).toBe("center");
  });

  it("centres a step without an element", () => {
    const place = placePopover(undefined, card, viewport);
    expect(place).toEqual({ side: "center", top: 270, left: 350 });
  });
});
