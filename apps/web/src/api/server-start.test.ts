import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SERVER_START_WAIT_MS, whileServerStarts } from "./client";
import { loadGuideList } from "./guides";

const notReady = () => new ApiError("server not ready", 503, { code: "server_not_ready" });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("whileServerStarts", () => {
  it("asks again until the local server is up", async () => {
    vi.useFakeTimers();
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(notReady())
      .mockRejectedValueOnce(notReady())
      .mockResolvedValue("ok");
    const result = whileServerStarts(run);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("passes other errors through at once", async () => {
    const failure = new ApiError("broken", 500, { code: "internal" });
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(failure);
    await expect(whileServerStarts(run)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reports a server that never starts", async () => {
    vi.useFakeTimers();
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(notReady());
    const result = whileServerStarts(run);
    const assertion = expect(result).rejects.toThrow(/did not start/);
    await vi.advanceTimersByTimeAsync(SERVER_START_WAIT_MS + 5000);
    await assertion;
  });

  it("stops waiting when the page lets go of the request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(notReady());
    const result = whileServerStarts(run, controller.signal);
    const assertion = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await assertion;
  });
});

describe("loadGuideList while the server starts", () => {
  it("reads the server's error code and tries again", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "server_not_ready", message: "server not ready" } }),
            { status: 503 },
          ),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = loadGuideList();
    const assertion = expect(result).rejects.toThrow(/did not start/);
    await vi.advanceTimersByTimeAsync(SERVER_START_WAIT_MS + 5000);
    await assertion;
    expect(fetchMock.mock.calls.length).toBeGreaterThan(3);
  });
});
