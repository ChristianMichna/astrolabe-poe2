import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TourProvider } from "./TourProvider";
import { TourButton } from "./TourButton";
import { TOUR_STORAGE_KEY, readTourState } from "./tour-state";
import { stepsFor } from "./steps";

function desktop(on: boolean) {
  if (on) {
    window.astrolabe = {} as NonNullable<typeof window.astrolabe>;
  } else {
    delete window.astrolabe;
  }
}

function mount() {
  return render(
    <TourProvider>
      <TourButton />
    </TourProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "#/guide";
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  desktop(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TourProvider", () => {
  it("starts by itself on the first launch of the desktop app", () => {
    desktop(true);
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("dialog", { name: "Welcome to Astrolabe" })).toBeTruthy();
  });

  it("does not start by itself in a plain browser", () => {
    desktop(false);
    mount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("remembers the step and how the tour ended", () => {
    desktop(true);
    mount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(readTourState(window.localStorage)).toEqual({ status: "running", step: 1 });
    fireEvent.click(screen.getByText("Skip tour"));
    expect(readTourState(window.localStorage)?.status).toBe("skipped");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not start again once it was seen, but the ? button replays it", () => {
    desktop(true);
    window.localStorage.setItem(
      TOUR_STORAGE_KEY,
      JSON.stringify({ status: "finished", at: "2026-12-05T00:00:00Z" }),
    );
    mount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take the guided tour" }));
    expect(screen.getByRole("dialog", { name: "Welcome to Astrolabe" })).toBeTruthy();
  });

  it("resumes a tour that was left running", () => {
    desktop(true);
    window.localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify({ status: "running", step: 2 }));
    mount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("dialog", { hidden: true }).textContent).toContain("Step 3 of");
  });

  it("opens the page of a step and returns to the starting page at the end", () => {
    desktop(true);
    window.location.hash = "#/catalog";
    mount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(window.location.hash).toBe("#/setup");
    fireEvent.click(screen.getByText("Skip tour"));
    expect(window.location.hash).toBe("#/catalog");
  });

  it("treats a damaged saved state as unseen", () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "{not json");
    expect(readTourState(window.localStorage)).toBeUndefined();
    window.localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify({ status: "other" }));
    expect(readTourState(window.localStorage)).toBeUndefined();
  });
});

describe("stepsFor", () => {
  it("leaves out the desktop-only steps in a plain browser", () => {
    expect(stepsFor(false).every((step) => step.desktopOnly !== true)).toBe(true);
    expect(stepsFor(true).length).toBeGreaterThan(stepsFor(false).length);
  });
});
