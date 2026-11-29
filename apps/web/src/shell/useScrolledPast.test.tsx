import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { App } from "../App";
import { CONDENSE_AFTER_PX, EXPAND_BEFORE_PX, nextScrolled } from "./useScrolledPast";

afterEach(() => {
  cleanup();
  window.scrollY = 0;
});

describe("nextScrolled", () => {
  it("condenses only past the upper threshold", () => {
    expect(nextScrolled(false, CONDENSE_AFTER_PX)).toBe(false);
    expect(nextScrolled(false, CONDENSE_AFTER_PX + 1)).toBe(true);
  });

  it("stays condensed between the thresholds, so the bar does not flicker", () => {
    expect(nextScrolled(true, EXPAND_BEFORE_PX + 1)).toBe(true);
    expect(nextScrolled(true, EXPAND_BEFORE_PX)).toBe(false);
  });
});

describe("app bar", () => {
  it("slims down once the page is scrolled and returns at the top", async () => {
    const { container } = render(<App />);
    const shell = container.querySelector(".shell");
    expect(shell?.classList.contains("shell--condensed")).toBe(false);

    await act(async () => {
      window.scrollY = 400;
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    });
    expect(shell?.classList.contains("shell--condensed")).toBe(true);

    await act(async () => {
      window.scrollY = 0;
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    });
    expect(shell?.classList.contains("shell--condensed")).toBe(false);
  });
});
