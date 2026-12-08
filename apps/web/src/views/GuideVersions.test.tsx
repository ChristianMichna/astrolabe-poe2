import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GuideVersions } from "./GuideVersions";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view = (extra: object = {}) => ({
  guideId: "g1",
  versions: [
    { revision: 1, current: true, restorable: false },
    {
      revision: 0,
      current: false,
      restorable: true,
      replacedBy: "Comment on S9.summary: Make it better.",
    },
  ],
  ...extra,
});

describe("GuideVersions", () => {
  it("shows what replaced a version and puts it back only after a confirmation", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          ...(init?.body === undefined ? {} : { body: String(init.body) }),
        });
        return Promise.resolve(new Response(JSON.stringify(view()), { status: 200 }));
      }),
    );
    const onRestored = vi.fn();
    render(<GuideVersions guideId="g1" onRestored={onRestored} />);
    fireEvent.click(await screen.findByText(/Versions \(2\)/));
    expect(screen.getByText(/Replaced by: Comment on S9\.summary/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Put version 0 back" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalled());
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toBe("/api/guides/g1/versions/restore");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({ revision: 0 });
  });

  it("says why a version cannot be put back and shows a refused restore", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) =>
        Promise.resolve(
          init?.method === "POST"
            ? new Response(JSON.stringify({ error: { message: "Not now." } }), { status: 400 })
            : new Response(
                JSON.stringify(
                  view({
                    versions: [
                      { revision: 2, current: true, restorable: false },
                      { revision: 1, current: false, restorable: true },
                      { revision: 0, current: false, restorable: false },
                    ],
                  }),
                ),
                { status: 200 },
              ),
        ),
      ),
    );
    render(<GuideVersions guideId="g1" onRestored={vi.fn()} />);
    fireEvent.click(await screen.findByText(/Versions \(3\)/));
    expect(screen.getByText(/Its results were not kept/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    fireEvent.click(screen.getByRole("button", { name: "Put version 1 back" }));
    expect(await screen.findByText("Not now.")).toBeTruthy();
  });

  it("lets a version be put back while a comment is open, after a warning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify(view({ restoreBlocked: "A comment is still open: not finished." })),
            { status: 200 },
          ),
        ),
      ),
    );
    render(<GuideVersions guideId="g1" onRestored={vi.fn()} />);
    fireEvent.click(await screen.findByText(/Versions \(2\)/));
    expect(screen.getByText("A comment is still open")).toBeTruthy();
    const restore = screen.getByRole("button", { name: "Restore this version" });
    expect((restore as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(restore);
    expect(screen.getByText(/The open comment is dropped/)).toBeTruthy();
  });

  it("puts the original guide back after a confirmation", async () => {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET" });
        return Promise.resolve(
          new Response(
            JSON.stringify(
              view({ original: { differs: true, generatedAt: "2026-12-06T15:39:01Z" } }),
            ),
            { status: 200 },
          ),
        );
      }),
    );
    const onRestored = vi.fn();
    render(<GuideVersions guideId="g1" onRestored={onRestored} />);
    fireEvent.click(await screen.findByText(/Versions \(2\)/));
    expect(screen.getByText(/Original guide/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore the original guide" }));
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Put the original back" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")?.url).toBe("/api/guides/g1/versions/original");
  });

  it("renders nothing for a guide without earlier versions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              guideId: "g1",
              versions: [{ revision: 0, current: true, restorable: false }],
            }),
            { status: 200 },
          ),
        ),
      ),
    );
    const { container } = render(<GuideVersions guideId="g1" onRestored={vi.fn()} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
