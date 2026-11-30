import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DesktopBridge } from "../desktop/bridge";
import { GuideSearch } from "./GuideSearch";

const stages = [
  { key: "a", label: "Act 1", text: "Use Frost Wall early" },
  { key: "b", label: "Act 2", text: "frost wall again, and frost" },
];

beforeEach(() => {
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  delete window.astrolabe;
});

function setup(onPickStage = vi.fn()) {
  const root = document.createElement("div");
  root.innerHTML = "<p>Use Frost Wall early. Frost Wall.</p>";
  document.body.append(root);
  const rootRef = createRef<HTMLElement>();
  (rootRef as { current: HTMLElement }).current = root;
  render(<GuideSearch rootRef={rootRef} stages={stages} stageKey="a" onPickStage={onPickStage} />);
  return { root, onPickStage };
}

describe("GuideSearch", () => {
  it("opens with Ctrl+K, counts matches and lists the other stages", () => {
    const { onPickStage } = setup();
    expect(screen.queryByRole("search")).toBeNull();
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    fireEvent.change(screen.getByLabelText("Find in guide", { selector: "input" }), {
      target: { value: "frost wall" },
    });
    expect(screen.getByText("1 / 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Act 2 (1)" }));
    expect(onPickStage).toHaveBeenCalledWith("b");
  });

  it("says when nothing matches and closes with Escape", () => {
    setup();
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    fireEvent.change(screen.getByLabelText("Find in guide", { selector: "input" }), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("No matches")).toBeTruthy();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("leaves Ctrl+F to the browser outside the desktop app", () => {
    setup();
    const notHandled = fireEvent.keyDown(document, { key: "f", ctrlKey: true });
    expect(notHandled).toBe(true);
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("takes Ctrl+F in the desktop app", () => {
    window.astrolabe = {} as DesktopBridge;
    setup();
    act(() => {
      fireEvent.keyDown(document, { key: "f", ctrlKey: true });
    });
    expect(screen.getByRole("search")).toBeTruthy();
  });
});
