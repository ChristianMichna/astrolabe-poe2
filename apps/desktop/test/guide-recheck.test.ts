import { describe, expect, it } from "vitest";
import { guideReleaseIdsOf, recheckStoredGuides } from "../src/main/guide-recheck.js";

const R1 = "poe2-0.5.5.10+r11";
const R2 = "poe2-0.5.5.10+r12";

describe("guideReleaseIdsOf", () => {
  it("names each release of the stored guides once and leaves unreadable guides out", () => {
    const guides: Record<string, unknown> = {
      a: { metadata: { dataReleaseId: R1 } },
      b: { metadata: { dataReleaseId: R1 } },
      c: { metadata: { dataReleaseId: R2 } },
      d: { metadata: { dataReleaseId: "not a release" } },
      e: undefined,
    };
    const ids = guideReleaseIdsOf({
      listGuideIds: () => Object.keys(guides),
      findGuide: (id) => guides[id],
    });
    expect(ids.sort()).toEqual([R1, R2]);
  });
});

describe("recheckStoredGuides", () => {
  function server(runningAnswers: boolean[], refreshStatus = 202) {
    const calls: { url: string; method: string; auth: string | null }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, auth: new Headers(init?.headers).get("authorization") });
      if (url.endsWith("/refresh")) return new Response("{}", { status: refreshStatus });
      const running = runningAnswers.shift() ?? false;
      return Response.json({ running, releaseId: R2, enabled: true, guides: [] });
    };
    return { calls, fetch };
  }
  const base = {
    url: "http://127.0.0.1:47615",
    token: "secret",
    requestTimeoutMs: 1000,
    pollMs: 1,
    sleep: async () => undefined,
  };

  it("waits for a running check, then asks for a new one with the token", async () => {
    const { calls, fetch } = server([true, true, false]);
    await recheckStoredGuides({ ...base, fetch, waitMs: 60_000 });
    expect(calls.map((c) => `${c.method} ${c.url.replace(base.url, "")}`)).toEqual([
      "GET /api/guides/patch-status",
      "GET /api/guides/patch-status",
      "GET /api/guides/patch-status",
      "POST /api/guides/patch-status/refresh",
    ]);
    expect(calls.every((c) => c.auth === "Bearer secret")).toBe(true);
  });

  it("fails when the running check does not end in time, without asking for a new one", async () => {
    const { calls, fetch } = server(Array<boolean>(100).fill(true));
    await expect(recheckStoredGuides({ ...base, fetch, waitMs: 0 })).rejects.toThrow(
      /did not finish within/,
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("fails on a refused request and keeps the cause of an unreachable server", async () => {
    const refused = server([false], 401);
    await expect(
      recheckStoredGuides({ ...base, fetch: refused.fetch, waitMs: 1000 }),
    ).rejects.toThrow(/HTTP 401/);
    const down = async () => {
      throw new Error("ECONNREFUSED");
    };
    const error = await recheckStoredGuides({ ...base, fetch: down, waitMs: 1000 }).catch(
      (e: unknown) => e as Error,
    );
    expect(error?.message).toMatch(/did not answer GET/);
    expect((error?.cause as Error).message).toBe("ECONNREFUSED");
  });

  it("refuses a status of an unexpected shape", async () => {
    const fetch = async () => Response.json({ guides: [] });
    await expect(recheckStoredGuides({ ...base, fetch, waitMs: 1000 })).rejects.toThrow(
      /unexpected shape/,
    );
  });
});
