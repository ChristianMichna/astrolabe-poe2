import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef } from "react";
import { CommentsBanner, GuideCommentsProvider } from "./SectionComments";
import { ElementComments } from "../comments/ElementComments";
import { commentAnchor, commentSection } from "../comments/anchors";

// A slow runner renders the whole page and its async finds take longer than the default 5 s.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 15_000 });

const RUN_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  // jsdom has no layout: every element counts as on screen, and the observers do nothing.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const empty = {
  guideId: "g1",
  runId: RUN_ID,
  sections: [
    { key: "S9.mechanics", label: "How it works" },
    { key: "S5.gems", label: "Skill setup", effect: "rebuild" },
  ],
  comments: [],
};

interface Posted {
  section: string;
  text: string;
  anchor?: { id: string; label: string; excerpt?: string };
}

function stubServer(initial: unknown) {
  const posts: Posted[] = [];
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Posted;
        posts.push(body);
        const initialView = initial as { runId?: string };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...(initial as object),
              comments: [
                {
                  commentId: "c1",
                  ...body,
                  createdAt: "2026-11-27T10:00:00.000Z",
                  status: initialView.runId === undefined ? "note" : "queued",
                },
              ],
            }),
            { status: 201 },
          ),
        );
      }
      if (init?.method === "DELETE") {
        return Promise.resolve(new Response(JSON.stringify(initial), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(initial), { status: 200 }));
    }),
  );
  return { posts, calls };
}

function Page() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <GuideCommentsProvider guideId="g1">
      <CommentsBanner />
      <div ref={ref}>
        <section {...commentSection("S9.mechanics", "How it works")}>
          <h3>Core loop</h3>
          <p>
            Stack <strong {...commentAnchor("gem:Spark", "Gem: Spark")}>Spark</strong> projectiles.
          </p>
          <div {...commentSection("S5.gems", "Skill setup")}>
            <ul>
              <li>Cast speed first.</li>
            </ul>
          </div>
          <button type="button">Not a target</button>
        </section>
      </div>
      <ElementComments rootRef={ref} />
    </GuideCommentsProvider>
  );
}

async function startComment(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: /^Comment\s*C$/ }));
  await screen.findByText(/Click any part of the guide/);
}

describe("element comments", () => {
  it("pins a comment to the clicked line and sends the element with it", async () => {
    const { posts } = stubServer(empty);
    render(<Page />);
    await startComment();
    fireEvent.click(screen.getByText("Cast speed first."));
    fireEvent.change(screen.getByRole("textbox", { name: "Your comment" }), {
      target: { value: "Name the exact order." },
    });
    expect(screen.getByText(/Claude changes this choice/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    // The line sits in the skill setup, so it goes to the task of that part, with the line as anchor.
    expect(posts[0]?.section).toBe("S5.gems");
    expect(posts[0]?.text).toBe("Name the exact order.");
    expect(posts[0]?.anchor?.excerpt).toBe("Cast speed first.");
    expect(posts[0]?.anchor?.label).toBe("Text in Skill setup");
    expect(
      await screen.findByRole("button", { name: /Comment 1: Text in Skill setup/ }),
    ).toBeTruthy();
    expect(screen.getByText("Claude has work from your comments")).toBeTruthy();
  });

  it("comments on a named entity inside a line", async () => {
    const { posts } = stubServer(empty);
    render(<Page />);
    await startComment();
    fireEvent.click(screen.getByText("Spark"));
    fireEvent.change(screen.getByRole("textbox", { name: "Your comment" }), {
      target: { value: "Swap for a better gem." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.section).toBe("S9.mechanics");
    expect(posts[0]?.anchor?.label).toBe("Gem: Spark");
    expect(posts[0]?.anchor?.id).toBe("S9.mechanics|gem:Spark#0");
  });

  it("leaves buttons alone while the tool is on", async () => {
    stubServer(empty);
    render(<Page />);
    await startComment();
    fireEvent.click(screen.getByRole("button", { name: "Not a target" }));
    expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
  });

  it("shows an older comment without an anchor on its section and in the list", async () => {
    stubServer({
      ...empty,
      comments: [
        {
          commentId: "old",
          section: "S9.mechanics",
          text: "Too generic.",
          createdAt: "2026-11-27T10:00:00.000Z",
          status: "applied",
        },
      ],
    });
    render(<Page />);
    const pin = await screen.findByRole("button", { name: /Comment 1: whole section, Applied/ });
    expect(pin).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Comments/ }));
    expect(screen.getByText("Too generic.")).toBeTruthy();
    expect(screen.getByText("Whole section")).toBeTruthy();
  });

  it("saves a note on a guide from a file and can remove it", async () => {
    const view = {
      guideId: "g1",
      reason: "Your comments are saved as notes on this computer.",
      sections: [],
      comments: [] as unknown[],
    };
    const { posts, calls } = stubServer(view);
    render(<Page />);
    expect(await screen.findByText("Comments on this guide are notes")).toBeTruthy();
    await startComment();
    fireEvent.click(screen.getByText("Cast speed first."));
    fireEvent.change(screen.getByRole("textbox", { name: "Your comment" }), {
      target: { value: "Check this." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save note/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    // Without a run, the nearest part of the page is the section; the anchor still names the line.
    expect(posts[0]?.section).toBe("S5.gems");
    fireEvent.click(await screen.findByRole("button", { name: /Comment 1: Text in Skill setup/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContain("DELETE"));
  });

  it("shows a failed load instead of hiding it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { message: "No run." } }), { status: 404 }),
        ),
      ),
    );
    render(<Page />);
    expect(await screen.findByText("No run.")).toBeTruthy();
    expect(screen.queryByRole("toolbar", { name: "Comments" })).toBeNull();
  });

  it("hands the waiting comments to Claude from the bar next to Comment and Comments", async () => {
    stubServer({
      ...empty,
      comments: [
        {
          commentId: "c1",
          section: "S9.mechanics",
          text: "Too generic.",
          createdAt: "2026-11-27T10:00:00.000Z",
          status: "queued",
        },
      ],
    });
    const openClaude = vi.fn(() =>
      Promise.resolve({ claudeDesktopOpened: true, sessionCode: "ABC-123" }),
    );
    vi.stubGlobal("astrolabe", { openClaude });
    render(<Page />);
    const bar = await screen.findByRole("toolbar", { name: "Comments" });
    fireEvent.click(within(bar).getByRole("button", { name: /Send to Claude/ }));
    await waitFor(() => expect(openClaude).toHaveBeenCalledWith(RUN_ID));
    expect(await screen.findAllByText(/ABC-123/)).not.toHaveLength(0);
  });

  it("says what is missing when nothing waits or the guide came from a file", async () => {
    stubServer(empty);
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: /Send to Claude/ }));
    expect(screen.getByText(/No comments are waiting/)).toBeTruthy();
    cleanup();
    stubServer({ guideId: "g1", reason: "From a file.", sections: [], comments: [] });
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: /Send to Claude/ }));
    expect(screen.getByText(/came from a file, so Claude cannot rewrite it/)).toBeTruthy();
  });

  it("switches the tool on with the C key and off with Escape", async () => {
    stubServer(empty);
    render(<Page />);
    await screen.findByRole("toolbar", { name: "Comments" });
    // The key handler is attached right after the first paint; press until it listens.
    await waitFor(() => {
      fireEvent.keyDown(document, { key: "c" });
      expect(screen.queryByText(/Click any part of the guide/)).not.toBeNull();
    });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/Click any part of the guide/)).toBeNull());
  });
});
