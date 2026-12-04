import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GuideView } from "@astrolabe/contracts/guide";
import { GuideEditor } from "./GuideEditor";
import { changedRows, samePlace, withEdit } from "../guide/guide-edit";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/* Invented gems and items: the test checks what is sent and what is shown. */
const view = {
  guide: {
    metadata: { guideId: "g1" },
    progression: {
      stages: [
        {
          key: "end",
          label: "Endgame",
          kind: "endgame",
          state: {
            skills: [
              {
                key: "main",
                gem: { gemId: "gem-main", level: 20 },
                supports: [{ gemId: "gem-sup", level: 20 }],
              },
            ],
          },
        },
      ],
    },
    gear: { tiers: [{ budgetTier: "tier-a", slots: [{ slot: "Helmet" }] }] },
  },
  gear: [{ budgetTier: "tier-a", slot: "Helmet", target: { name: "Old Hat" }, alternatives: [] }],
  names: { "gem-main": "Main Gem", "gem-sup": "Old Support" },
} as unknown as GuideView;

const versions = {
  guideId: "g1",
  versions: [
    { revision: 2, current: true, restorable: false },
    { revision: 1, current: false, restorable: true },
  ],
};
const done = {
  guideId: "g1",
  revision: 3,
  applied: ["Endgame: Old Support → New Support"],
  measured: [
    {
      subject: "Endgame",
      calcProfile: "mapping",
      pobVersion: "0.0.1",
      before: { CombinedDPS: 1000 },
      after: { CombinedDPS: 1200, SomethingElse: 3 },
    },
  ],
  notes: ["The texts of the changed stage still describe the gem you replaced."],
};

function stub(calls: { url: string; body?: string }[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.body === undefined ? {} : { body: String(init.body) }) });
      if (url.startsWith("/api/catalog/search")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dataReleaseId: "poe2-1.0.0+r1",
              kinds: [],
              hits: [{ kind: "gem", id: "gem-new", label: "New Support" }],
              truncated: false,
            }),
            { status: 200 },
          ),
        );
      }
      if (init?.method === "POST") {
        return Promise.resolve(new Response(JSON.stringify(done), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(versions), { status: 200 }));
    }),
  );
}

describe("GuideEditor", () => {
  it("sends the picked gem with the revision shown and hands the answer to the page", async () => {
    const calls: { url: string; body?: string }[] = [];
    stub(calls);
    const onSaved = vi.fn();
    render(<GuideEditor view={view} guideId="g1" lastEdit={undefined} onSaved={onSaved} />);
    const changes = await screen.findAllByRole("button", { name: "Change" });
    // rows: skill gem, its support, then the helmet
    fireEvent.click(changes[1] as HTMLElement);
    fireEvent.change(screen.getByLabelText(/Search a gem/), { target: { value: "new" } });
    fireEvent.click(await screen.findByRole("button", { name: "New Support" }));
    expect(screen.getAllByText(/Old Support → New Support/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Calculate and save/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(done));
    const post = calls.find((c) => c.url === "/api/guides/g1/edits");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({
      expectedRevision: 2,
      edits: [
        { kind: "gem", stageKey: "end", skillKey: "main", supportIndex: 0, gemId: "gem-new" },
      ],
    });
  });

  it("shows the changed numbers and what the change leaves as it was", async () => {
    stub([]);
    render(<GuideEditor view={view} guideId="g1" lastEdit={done} onSaved={vi.fn()} />);
    expect(await screen.findByText(/Saved as version 3/)).toBeTruthy();
    expect(screen.getByText(/Damage per second: 1,000 → 1,200/)).toBeTruthy();
    expect(screen.getByText(/1 other outputs changed too/)).toBeTruthy();
    expect(screen.getByText(/still describe the gem you replaced/)).toBeTruthy();
  });

  it("is not offered for a guide without versions (a guide from a file)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ guideId: "g1", versions: [] }), { status: 200 }),
        ),
      ),
    );
    const { container } = render(
      <GuideEditor view={view} guideId="g1" lastEdit={undefined} onSaved={vi.fn()} />,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("guide-edit helpers", () => {
  it("replaces an earlier pick for the same place", () => {
    const a = { kind: "gem", stageKey: "s", skillKey: "k", gemId: "x" } as never;
    const b = { kind: "gem", stageKey: "s", skillKey: "k", gemId: "y" } as never;
    const c = { kind: "item", budgetTier: "t", slot: "Helmet", uniqueId: "u" } as never;
    expect(samePlace(a, b)).toBe(true);
    expect(samePlace(a, c)).toBe(false);
    expect(withEdit([a, c], b)).toEqual([c, b]);
  });

  it("lists only configured stats that PoB reported", () => {
    const { rows, others } = changedRows({
      subject: "s",
      calcProfile: "mapping",
      pobVersion: "1",
      after: { TotalEHP: 5, Odd: 1 },
    } as never);
    expect(rows).toEqual([{ label: "Effective health", before: undefined, after: 5 }]);
    expect(others).toBe(1);
  });
});
