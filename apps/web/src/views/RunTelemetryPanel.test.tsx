import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunTelemetry } from "@astrolabe/contracts/events";
import { formatDuration, RunTelemetryPanel, TelemetryTables } from "./RunTelemetryPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const RUN = "00000000-0000-4000-8000-000000000001";

const telemetry: RunTelemetry = {
  runId: RUN as RunTelemetry["runId"],
  wallMs: 3_600_000,
  userMs: 60_000,
  serverGapMs: 600_000,
  samplesLost: 0,
  stages: [
    {
      stage: "S5",
      attempts: 3,
      accepted: 2,
      rejected: 1,
      clientMs: 120_000,
      checkMs: 8_000,
      jobMs: 600_000,
      abandonedMs: 0,
      unmeasured: 1,
    },
  ],
  slowestTasks: [{ task: "S5.gems", attempts: 2, rejected: 1, clientMs: 90_000, checkMs: 4_000 }],
  gates: [{ task: "S5.gems", gate: "G1", code: "unknown_entity", count: 2 }],
  gatesOmitted: 0,
  jobs: [
    { jobKey: "S5.tree", label: "Tree search", starts: 1, totalMs: 600_000, state: "finished" },
  ],
  calc: { calls: 12, ms: 5_000, failedProfiles: 0, byTask: [] },
  pool: {
    batches: 4,
    failedBatches: 0,
    candidates: 400,
    slowCandidates: 20,
    wallMs: 30_000,
    workerCpu: { loadMs: 1000, patchMs: 20_000, calcMs: 3000, restoreMs: 500 },
    overlappingRuns: true,
  },
  traffic: { toClaudeChars: 12_000, fromClaudeChars: 800, byStage: [] },
};

describe("formatDuration", () => {
  it("uses seconds, minutes and hours", () => {
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(600_000)).toBe("10 min 0 s");
    expect(formatDuration(3_900_000)).toBe("65 min 0 s");
    expect(formatDuration(7_500_000)).toBe("2 h 5 min");
  });
});

describe("TelemetryTables", () => {
  it("shows stages, sent-back reasons, jobs, the pool and the traffic", () => {
    render(<TelemetryTables t={telemetry} />);
    expect(screen.getByText("Total 60 min 0 s", { exact: false })).toBeTruthy();
    expect(screen.getByText("unknown_entity")).toBeTruthy();
    expect(screen.getByText(/Tree search: 10 min 0 s/)).toBeTruthy();
    expect(screen.getByText(/other runs were active/)).toBeTruthy();
    expect(screen.getByText(/Tokens cannot be measured here/)).toBeTruthy();
    expect(screen.getByText(/lower bounds/)).toBeTruthy();
  });

  it("says when the duration was not measured instead of showing zero", () => {
    const rest: RunTelemetry = { ...telemetry };
    delete rest.wallMs;
    render(<TelemetryTables t={rest} />);
    expect(screen.getByText(/Duration not measured yet/)).toBeTruthy();
  });
});

describe("RunTelemetryPanel", () => {
  it("loads nothing until it is opened, then shows the run", async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(url.endsWith("/api/telemetry/runs") ? { runs: [] } : telemetry),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<RunTelemetryPanel runId={RUN} />);
    expect(fetchMock).not.toHaveBeenCalled();
    const details = container.querySelector("details");
    if (details === null) throw new Error("no details element");
    details.open = true;
    fireEvent(details, new Event("toggle"));
    await waitFor(() => expect(screen.getByText("unknown_entity")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(`/api/runs/${RUN}/telemetry`, expect.anything());
  });

  it("shows the server's message when the measurements cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { message: "No such run" } }), { status: 404 }),
        ),
      ),
    );
    const { container } = render(<RunTelemetryPanel runId={RUN} />);
    const details = container.querySelector("details");
    if (details === null) throw new Error("no details element");
    details.open = true;
    fireEvent(details, new Event("toggle"));
    await waitFor(() => expect(screen.getAllByText("No such run").length).toBeGreaterThan(0));
  });
});
