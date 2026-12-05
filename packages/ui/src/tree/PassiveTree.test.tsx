import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GROUPS, ids, sampleTree } from "./fixtures.test-util";
import { PassiveTree } from "./PassiveTree";
import { buildTreeView } from "./tree-model";
import { buildTimeline } from "./tree-timeline";

// WebGL is not available in jsdom: the renderer is replaced by a recorder.
const calls = vi.hoisted(() => ({
  highlights: [] as unknown[],
  views: [] as unknown[],
  fits: [] as unknown[],
  focus: [] as unknown[],
  pans: [] as unknown[],
  fail: false,
  onError: undefined as ((e: Error) => void) | undefined,
}));
vi.mock("./renderer", () => ({
  TreeRenderer: {
    create: (_host: unknown, opts: { view?: unknown; onError?: (e: Error) => void }) => {
      calls.views.push(opts.view);
      if (calls.fail)
        return Promise.reject(
          new Error("Tree renderer could not start", { cause: new Error("WebGL unavailable") }),
        );
      calls.onError = opts.onError;
      return Promise.resolve({
        setHighlight: (h: unknown) => calls.highlights.push(h),
        setFocus: (id: unknown) => calls.focus.push(id),
        fit: (...args: unknown[]) => calls.fits.push(args),
        zoomBy: () => undefined,
        panBy: (...args: unknown[]) => calls.pans.push(args),
        project: () => ({ x: 10, y: 20 }),
        destroy: () => undefined,
      });
    },
  },
}));

const view = buildTreeView(sampleTree(), GROUPS, { include: (n) => !n.ascendancyId });
const timeline = buildTimeline([
  {
    key: "s1",
    label: "First Steps",
    levelRange: [1, 10],
    allocationOrder: ids(["a", "b"]),
    respecs: ids([]),
  },
  {
    key: "s2",
    label: "Second Wind",
    levelRange: [11, 20],
    allocationOrder: ids(["n", "k"]),
    respecs: ids(["b"]),
  },
]);

async function renderTree(initialStage = 1) {
  render(
    <PassiveTree
      view={view}
      timeline={timeline}
      initialStage={initialStage}
      provenance={{ kind: "gamedata", dataRelease: "fake+r1" }}
      allocationSource="Allocation: test fixture"
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  calls.highlights = [];
  calls.views = [];
  calls.fits = [];
  calls.focus = [];
  calls.pans = [];
  calls.fail = false;
  vi.useRealTimers();
});

describe("PassiveTree", () => {
  it("lists the stage's points in order and its respecs as text", async () => {
    await renderTree();
    const order = screen.getByRole("region", { name: "Second Wind" });
    const items = within(order).getAllByRole("button");
    expect(items.map((b) => b.textContent)).toEqual([
      "01Made-up NotableNotable",
      "02Made-up KeystoneKeystone",
      "×Node bPassive",
    ]);
    expect(screen.getByText("Respec", { selector: "p" })).toBeTruthy();
  });

  it("passes the allocation of the cursor to the renderer", async () => {
    await renderTree();
    const last = calls.highlights.at(-1) as { allocated: Set<string>; refunded: Set<string> };
    expect([...last.allocated].sort()).toEqual(["a", "k", "n"]);
    expect([...last.refunded]).toEqual(["b"]);
  });

  it("moves through stages with the timeline", async () => {
    await renderTree();
    fireEvent.click(screen.getByRole("button", { name: /First Steps/ }));
    expect(screen.getByRole("region", { name: "First Steps" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Passive points allocated"), { target: { value: "1" } });
    const order = screen.getByRole("region", { name: "First Steps" });
    expect(within(order).getAllByRole("button")).toHaveLength(1);
  });

  it("finds passives by name or stat text", async () => {
    await renderTree();
    fireEvent.change(screen.getByPlaceholderText("Search passives"), {
      target: { value: "keystone" },
    });
    expect(screen.getByText("1 found")).toBeTruthy();
    const last = calls.highlights.at(-1) as { matches: Set<string> };
    expect([...last.matches]).toEqual(["k"]);
  });

  it("shows a failing renderer as an error, not as an empty tree", async () => {
    calls.fail = true;
    await renderTree();
    expect(screen.getByRole("alert").textContent).toContain("WebGL unavailable");
  });

  it("turns a lost graphics context into a visible error", async () => {
    await renderTree();
    act(() => calls.onError?.(new Error("The graphics context was lost (WebGL)")));
    expect(screen.getByRole("alert").textContent).toContain("graphics context was lost");
  });

  it("plays the stage point by point and stops at its end", async () => {
    await renderTree(0);
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Play allocation of this stage" }));
    // restarts at the beginning of the stage it is in
    expect(
      within(screen.getByRole("region", { name: "First Steps" })).queryAllByRole("button"),
    ).toHaveLength(0);
    for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(120));
    expect(
      within(screen.getByRole("region", { name: "First Steps" })).getAllByRole("button"),
    ).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Play allocation of this stage" })).toBeTruthy();
  });

  it("frames a passive picked from the list and pans with the keyboard", async () => {
    await renderTree();
    fireEvent.click(screen.getByRole("button", { name: /Made-up Keystone/ }));
    expect(calls.fits.at(-1)).toEqual([["k"], 0.2, 2600]);
    expect(calls.focus.at(-1)).toBe("k");
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowLeft" });
    expect(calls.pans.at(-1)).toEqual([80, 0]);
  });

  it("lists the ascendancy nodes of a stage as their own trial, numbered from 1 in order", async () => {
    const nodes = sampleTree();
    const ascendancy = {
      name: "Fake Ascendancy",
      view: buildTreeView(nodes, GROUPS, { include: (n) => n.ascendancyId === "Fake1" }),
    };
    const stages = buildTimeline([
      {
        key: "s1",
        label: "Campaign",
        levelRange: [1, 10],
        allocationOrder: ids(["a", "b"]),
        respecs: ids([]),
      },
      {
        key: "s2",
        label: "Trial",
        levelRange: [11, 20],
        allocationOrder: ids(["n", "x2"]),
        respecs: ids([]),
      },
    ]);
    render(
      <PassiveTree
        view={view}
        ascendancy={ascendancy}
        timeline={stages}
        initialStage={1}
        provenance={{ kind: "gamedata", dataRelease: "fake+r1" }}
        allocationSource="Allocation: test fixture"
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const order = screen.getByRole("region", { name: "Trial" });
    expect(within(order).getByText("Ascendancy trial · take in this order")).toBeTruthy();
    const [trial, main] = within(order).getAllByRole("list");
    expect(
      within(trial as HTMLElement)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["01Node x2Passive"]);
    expect(
      within(main as HTMLElement)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["01Made-up NotableNotable"]);
    // the ascendancy has its own button, which flies to it;
    // whose nodes are drawn in the main tree
    const show = screen.getByRole("button", {
      name: "Show ascendancy · Fake Ascendancy",
    });
    expect(show).toBeTruthy();
    fireEvent.click(show);
    expect(calls.fits.at(-1)).toEqual([["x1", "x2"], 0.12, 2400]);
    const drawn = calls.views.at(-1) as { nodes: Map<string, unknown> };
    expect(drawn.nodes.has("x2")).toBe(true);
    expect(drawn.nodes.has("a")).toBe(true);
  });

  it("shows ascendancy points that later stages take as planned, with the stage that takes them", async () => {
    const ascendancy = {
      name: "Fake Ascendancy",
      view: buildTreeView(sampleTree(), GROUPS, { include: (n) => n.ascendancyId === "Fake1" }),
    };
    const stages = buildTimeline([
      {
        key: "s1",
        label: "Campaign",
        levelRange: [1, 10],
        allocationOrder: ids(["a", "b"]),
        respecs: ids([]),
      },
      {
        key: "s2",
        label: "Trial",
        levelRange: [11, 20],
        allocationOrder: ids(["n", "x2"]),
        respecs: ids([]),
      },
    ]);
    const renderAt = async (initialStage: number) => {
      render(
        <PassiveTree
          view={view}
          ascendancy={ascendancy}
          timeline={stages}
          initialStage={initialStage}
          provenance={{ kind: "gamedata", dataRelease: "fake+r1" }}
          allocationSource="Allocation: test fixture"
        />,
      );
      await act(async () => {
        await Promise.resolve();
      });
    };
    await renderAt(0);
    expect(screen.getByText("Ascendancy · planned for later stages")).toBeTruthy();
    expect(screen.getByText(/Node x2/)).toBeTruthy();
    expect(screen.getByText(/Trial/, { selector: ".ef-tree__list--planned *" })).toBeTruthy();
    const last = calls.highlights.at(-1) as { planned?: Set<string> };
    expect([...(last.planned ?? [])]).toEqual(["x2"]);
    // planned nodes are lit like allocated ones, so the ascendancy shows as in Path of Building
    expect((last as { allocated: Set<string> }).allocated.has("x2")).toBe(true);
    cleanup();
    // once the stage that takes the point is reached, it is no longer planned
    await renderAt(1);
    expect(screen.queryByText("Ascendancy · planned for later stages")).toBeNull();
  });

  it("keeps the canvas, and so the camera, when the page hands in new wrapper objects", async () => {
    const ascendancyView = buildTreeView(sampleTree(), GROUPS, {
      include: (n) => n.ascendancyId === "Fake1",
    });
    const stages = buildTimeline([
      {
        key: "s1",
        label: "One",
        levelRange: [1, 10],
        allocationOrder: ids(["a"]),
        respecs: ids([]),
      },
      {
        key: "s2",
        label: "Two",
        levelRange: [11, 20],
        allocationOrder: ids(["n"]),
        respecs: ids([]),
      },
    ]);
    const art = {} as never;
    const element = (stageIndex: number) => (
      <PassiveTree
        view={view}
        // new objects on every render, as a page that builds them inline hands in
        ascendancy={{ name: "Fake Ascendancy", view: ascendancyView }}
        backdrop={{ main: art, ascendancy: art }}
        timeline={stages}
        stageIndex={stageIndex}
        provenance={{ kind: "gamedata", dataRelease: "fake+r1" }}
        allocationSource="Allocation: test fixture"
      />
    );
    const { rerender } = render(element(0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.views).toHaveLength(1);
    rerender(element(1));
    await act(async () => {
      await Promise.resolve();
    });
    // moving to the next stage must not start the canvas over: it would re-centre the camera
    expect(calls.views).toHaveLength(1);
  });

  it("names passives of the plan that the data release does not have", async () => {
    const broken = buildTimeline([
      {
        key: "s1",
        label: "Lost",
        levelRange: [1, 2],
        allocationOrder: ids(["ghost"]),
        respecs: ids([]),
      },
    ]);
    render(
      <PassiveTree
        view={view}
        timeline={broken}
        provenance={{ kind: "gamedata", dataRelease: "fake+r1" }}
        allocationSource="Allocation: test fixture"
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Passive ghost is not in this data release.")).toBeTruthy();
  });
});
