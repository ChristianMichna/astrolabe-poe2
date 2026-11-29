import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EMPTY_RUN, type RunLive } from "../live/run-state";
import type { RunEventsState } from "../live/useRunEvents";
import { RunStatusPanel } from "./RunStatusPanel";

afterEach(cleanup);

function state(run: Partial<RunLive>): RunEventsState {
  return {
    run: { ...EMPTY_RUN, phase: "planning", ...run },
    connection: "live",
    protocolError: undefined,
  };
}

describe("RunStatusPanel background job", () => {
  it("shows nothing about a job when none runs", () => {
    render(<RunStatusPanel state={state({})} onNewRun={() => undefined} />);
    expect(screen.queryByText("Astrolabe is calculating")).toBeNull();
    expect(screen.queryByText("Continuing after a restart")).toBeNull();
  });

  it("says what Astrolabe is calculating", () => {
    render(
      <RunStatusPanel
        state={state({ job: { label: "searching the tree", state: "running", resumes: 0 } })}
        onNewRun={() => undefined}
      />,
    );
    expect(screen.getByText("Astrolabe is calculating")).toBeTruthy();
    expect(screen.getByText(/searching the tree/)).toBeTruthy();
  });

  it("tells the player that a job continues by itself after a restart", () => {
    render(
      <RunStatusPanel
        state={state({ job: { label: "searching the tree", state: "resuming", resumes: 1 } })}
        onNewRun={() => undefined}
      />,
    );
    expect(screen.getByText("Continuing after a restart")).toBeTruthy();
    expect(screen.getByText(/does it by itself|continues by itself/)).toBeTruthy();
  });
});
