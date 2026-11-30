import { afterEach, describe, expect, it, vi } from "vitest";
import { readingAnchor, restoreAnchor } from "./reading-anchor";

/** Sections whose tops (relative to the window) are given; `tops` can change between reads. */
function page(tops: number[]): { root: HTMLElement; set: (next: number[]) => void } {
  const root = document.createElement("div");
  let current = tops;
  tops.forEach((_, i) => {
    const section = document.createElement("section");
    section.className = "guide-section";
    section.getBoundingClientRect = () => ({ top: current[i] ?? 0 }) as DOMRect;
    root.append(section);
  });
  document.body.append(root);
  return { root, set: (next) => (current = next) };
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("reading anchor", () => {
  it("takes the last section that starts above the eye line", () => {
    const { root } = page([-900, -100, 250, 800]);
    expect(readingAnchor(root, ".guide-section", 300)?.top).toBe(250);
    expect(readingAnchor(root, ".guide-section", 200)?.top).toBe(-100);
    expect(readingAnchor(null)).toBeNull();
  });

  it("scrolls by however far the section moved, and not at all when it stayed", () => {
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    const { root, set } = page([-900, -100, 250]);
    const anchor = readingAnchor(root, ".guide-section", 300);
    // The stage above grew by 400 px: the section being read moved down by as much.
    set([-900, 300, 650]);
    expect(restoreAnchor(anchor)).toBe(400);
    expect(scrollBy).toHaveBeenCalledWith(0, 400);
    scrollBy.mockClear();
    set([-900, -100, 250]);
    expect(restoreAnchor(readingAnchor(root, ".guide-section", 300))).toBe(0);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("does nothing when the section is gone", () => {
    const { root } = page([0]);
    const anchor = readingAnchor(root, ".guide-section", 300);
    root.remove();
    expect(restoreAnchor(anchor)).toBe(0);
  });
});
