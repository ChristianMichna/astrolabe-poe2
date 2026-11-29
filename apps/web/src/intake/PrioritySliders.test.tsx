import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PriorityConfig } from "@astrolabe/contracts/build";
import { PrioritySliders } from "./PrioritySliders";
import { PRIORITIES, defaultPriorities, prioritySharesPercent } from "./priorities";

afterEach(cleanup);

// Fixture sliders (fantasy metrics); the shipped config is only checked for its shape.
const config = PriorityConfig.parse({
  version: "fixture-1",
  sliders: [
    { id: "a", label: "Alpha", description: "Raises M1.", metrics: { M1: 1 }, default: 100 },
    { id: "b", label: "Beta", description: "Raises M2.", metrics: { M2: 1 }, default: 0 },
  ],
});

describe("priorities", () => {
  it("reads the shipped sliders and starts them at their defaults", () => {
    expect(PRIORITIES.sliders.length).toBeGreaterThan(0);
    expect(Object.keys(defaultPriorities())).toEqual(PRIORITIES.sliders.map((s) => s.id));
    expect(defaultPriorities(config)).toEqual({ a: 100, b: 0 });
  });

  it("gives each slider its part of all positions, none when all are zero", () => {
    expect(prioritySharesPercent({ a: 75, b: 25 })).toEqual({ a: 75, b: 25 });
    expect(prioritySharesPercent({ a: 0, b: 0 })).toBeUndefined();
  });
});

describe("PrioritySliders", () => {
  it("shows one labelled scale per slider with its description, and the balance", () => {
    render(<PrioritySliders value={{ a: 60, b: 20 }} onChange={() => {}} config={config} />);
    const alpha = screen.getByRole("slider", { name: "Alpha" });
    expect(alpha).toHaveProperty("value", "60");
    expect(alpha.getAttribute("aria-valuetext")).toBe("60 of 100");
    expect(screen.getByText("Raises M2.")).toBeTruthy();
    expect(screen.getByText("Alpha · 75%")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Balance of the weight: Alpha 75%, Beta 25%" }),
    ).toBeTruthy();
  });

  it("reports a moved slider and resets to the defaults", () => {
    const onChange = vi.fn();
    render(<PrioritySliders value={{ a: 60, b: 20 }} onChange={onChange} config={config} />);
    fireEvent.change(screen.getByRole("slider", { name: "Beta" }), { target: { value: "45" } });
    expect(onChange).toHaveBeenLastCalledWith({ a: 60, b: 45 });
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(onChange).toHaveBeenLastCalledWith({ a: 100, b: 0 });
  });

  it("warns when nothing is weighted", () => {
    render(<PrioritySliders value={{ a: 0, b: 0 }} onChange={() => {}} config={config} />);
    expect(screen.getByText("Nothing is weighted")).toBeTruthy();
  });
});
