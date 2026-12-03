import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlaystyleGoal } from "@astrolabe/contracts/build";
import { GoalPicker } from "./GoalPicker";

afterEach(cleanup);

const goal = (id: string): PlaystyleGoal =>
  PlaystyleGoal.parse({ id, label: `Goal ${id}`, description: `About ${id}.`, brief: "Brief." });
const goals = ["a", "b", "c", "d"].map(goal);

describe("GoalPicker", () => {
  it("toggles a goal on and off", () => {
    const onChange = vi.fn();
    const { rerender } = render(<GoalPicker value={[]} onChange={onChange} goals={goals} />);
    fireEvent.click(screen.getByRole("button", { name: /Goal a/ }));
    expect(onChange).toHaveBeenLastCalledWith(["a"]);
    rerender(<GoalPicker value={["a"]} onChange={onChange} goals={goals} />);
    const a = screen.getByRole("button", { name: /Goal a/ });
    expect(a.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(a);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("blocks a fourth goal instead of dropping one", () => {
    render(<GoalPicker value={["a", "b", "c"]} onChange={() => {}} goals={goals} />);
    expect(screen.getByRole("button", { name: /Goal d/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /Goal a/ })).toHaveProperty("disabled", false);
  });
});
