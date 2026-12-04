import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as Ui from "@astrolabe/ui";
import type { DesktopBridge } from "../desktop/bridge";
import fixture from "../fixtures/passive-tree.json";
import { editorHref, editorSourceOf, parseRoute } from "../shell/route";
import { loadTreeWithArt } from "./tree-art";
import { TreeEditorPage } from "./TreeEditorPage";

/*
 * Fantasy numbers and a made-up allocation on the fixture's passives: the page is checked (what it
 * asks PoB, what it shows, how it reverts), not PoB's numbers.
 */

interface SeenProps {
  allocated: ReadonlySet<string>;
  start: ReadonlySet<string>;
  power?: { nodes: ReadonlyMap<string, unknown> };
  powerNote?: string;
  busy?: boolean;
  onChange: (next: ReadonlySet<string>) => void;
  side?: React.ReactNode;
  actions?: React.ReactNode;
}
const seen: SeenProps[] = [];
const last = (): SeenProps => {
  const props = seen.at(-1);
  if (props === undefined) throw new Error("the editor was not drawn");
  return props;
};

vi.mock("@astrolabe/ui", async (original) => ({
  ...(await original<typeof Ui>()),
  PassiveTreeEditor: (props: SeenProps) => {
    seen.push(props);
    return (
      <div data-testid="editor">
        {props.side}
        {props.actions}
      </div>
    );
  },
}));
vi.mock("./tree-art", () => ({ loadTreeWithArt: vi.fn() }));

const [A, B, C] = fixture.sampleStages[0]?.allocationOrder ?? [];
if (A === undefined || B === undefined || C === undefined) throw new Error("fixture too small");

const result = (stats: Record<string, number>, profile = "mapping") => ({
  calcId: `calc-${profile}-${JSON.stringify(stats)}`,
  pobVersion: "v0.0.1-test",
  dataReleaseId: fixture.dataRelease,
  calcProfile: profile,
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats,
  warnings: [],
  unsupportedMods: [],
});
const startTree = { allocated: [{ nodeId: A, weaponSet: 0 }], ascendancy: [] };
const answer = (tree: { allocated: { nodeId: string }[] }, stats: Record<string, number>) => ({
  pobVersion: "v0.0.1-test",
  dataReleaseId: fixture.dataRelease,
  profiles: ["mapping", "pinnacle"],
  loadWarnings: [],
  start: { classId: fixture.classId, level: 20, tree: startTree },
  tree: { ascendancy: [], ...tree },
  result: result(stats),
  missingMetrics: [],
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

let requests: Record<string, unknown>[] = [];
let respond: (body: Record<string, unknown>) => Promise<Response>;

beforeEach(() => {
  const bridge = {
    getStatus: () => Promise.resolve({ server: { state: "ready" } }),
    onStatus: () => () => undefined,
  } as unknown as DesktopBridge;
  Object.defineProperty(window, "astrolabe", { value: bridge, configurable: true });
  window.location.hash = "#/editor";
  vi.mocked(loadTreeWithArt).mockResolvedValue({
    data: {
      dataReleaseId: fixture.dataRelease,
      passiveNodes: fixture.passiveNodes,
      passiveGroups: fixture.passiveGroups,
      skipped: [],
    } as never,
  });
  requests = [];
  respond = (body) => {
    const tree = (body.tree as { allocated: { nodeId: string }[] } | undefined) ?? startTree;
    const view = answer(tree, { CombinedDPS: 100 + tree.allocated.length, TotalEHP: 500 });
    return json(
      body.power === true
        ? {
            ...view,
            power: {
              max: { offence: 0.2, defence: 0.1 },
              nodes: [
                ...tree.allocated.map((a) => ({
                  nodeId: a.nodeId,
                  change: "remove",
                  defence: 0,
                  deltas: {},
                })),
                {
                  nodeId: C,
                  change: "allocate",
                  offence: 0.1,
                  defence: 0,
                  distance: 1,
                  deltas: {},
                },
              ].filter((n, i, all) => all.findIndex((m) => m.nodeId === n.nodeId) === i),
            },
          }
        : view,
    );
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url !== "/api/tree-editor/calc") return json({ error: { message: "unexpected" } }, 404);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      return respond(body);
    }),
  );
});

afterEach(() => {
  cleanup();
  seen.length = 0;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete (window as { astrolabe?: unknown }).astrolabe;
  window.location.hash = "";
});

async function openPasted() {
  render(<TreeEditorPage />);
  fireEvent.change(await screen.findByLabelText("Path of Building code"), {
    target: { value: "  CODE  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open in the editor" }));
  await screen.findByTestId("editor");
}

describe("TreeEditorPage", () => {
  it("opens a pasted build, then asks PoB to measure every passive", async () => {
    await openPasted();
    expect(requests[0]).toMatchObject({ code: "CODE" });
    expect(requests[0]?.tree).toBeUndefined();
    expect(requests[0]?.power).toBeUndefined();
    expect([...last().allocated]).toEqual([A]);
    expect(last().powerNote).toMatch(/measuring/);
    await waitFor(() => expect(last().power?.nodes.has(C)).toBe(true), { timeout: 3000 });
    expect(requests.at(-1)).toMatchObject({ power: true, profile: "mapping" });
    expect(screen.getByText("Damage per second")).toBeTruthy();
  });

  it("calculates a clicked tree, shows the change and undoes it", async () => {
    await openPasted();
    last().onChange(new Set([A, B]));
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    const edit = requests.find((r) => r.tree !== undefined && r.power === undefined);
    expect(edit?.tree).toEqual({
      allocated: [{ nodeId: A, weaponSet: 0 }, { nodeId: B }].sort(
        (x, y) => Number(x.nodeId) - Number(y.nodeId),
      ),
      ascendancy: [],
    });
    await screen.findByText("+1");
    await waitFor(() => expect(last().busy).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    // the opened tree needs no new calculation of its own
    await waitFor(() => expect([...last().allocated]).toEqual([A]));
    expect(screen.queryByText("+1")).toBeNull();
  });

  it("goes back to the last calculated tree when PoB refuses one", async () => {
    await openPasted();
    const ok = respond;
    respond = (body) =>
      JSON.stringify(body.tree ?? "").includes(`"${C}"`)
        ? json({ error: { message: "Fixture: not connected", code: "invalid_request" } }, 400)
        : ok(body);
    last().onChange(new Set([A, C]));
    expect(await screen.findByText("Path of Building did not take this tree")).toBeTruthy();
    expect(screen.getByText("Fixture: not connected")).toBeTruthy();
    await waitFor(() => expect([...last().allocated]).toEqual([A]));
    // the power report of the kept tree comes back, the page does not stay at "measuring"
    await waitFor(() => expect(last().power?.nodes.has(C)).toBe(true), { timeout: 4000 });
    expect(last().powerNote).toBeUndefined();
  });

  it("can undo a reset", async () => {
    await openPasted();
    last().onChange(new Set([A, B]));
    await waitFor(() => expect(last().allocated.size).toBe(2));
    await waitFor(() => expect(last().busy).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect([...last().allocated]).toEqual([A]));
    await waitFor(() => expect(last().busy).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(last().allocated.size).toBe(2));
  });

  it("opens a guide stage named in the link", async () => {
    window.location.hash = "#/editor/g1/act-1";
    const calc = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === "/api/guides/g1/stages/act-1/pob-code"
        ? json({ stageKey: "act-1", label: "Act 1", pobVersion: "v0.0.1-test", code: "STAGE" })
        : (calc as typeof fetch)(url, init),
    );
    render(<TreeEditorPage />);
    await screen.findByTestId("editor");
    expect(screen.getByText("Guide g1 · Act 1")).toBeTruthy();
    expect(requests[0]).toMatchObject({ code: "STAGE" });
  });

  it("says when the build cannot be opened", async () => {
    respond = () => json({ error: { message: "Fixture: bad code" } }, 400);
    render(<TreeEditorPage />);
    fireEvent.change(await screen.findByLabelText("Path of Building code"), {
      target: { value: "BAD" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open in the editor" }));
    expect(await screen.findByText("This build could not be opened")).toBeTruthy();
    expect(screen.queryByTestId("editor")).toBeNull();
    // the same code again is a new try
    respond = () => json(answer(startTree, { CombinedDPS: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Open in the editor" }));
    await screen.findByTestId("editor");
  });

  it("needs the desktop app", () => {
    delete (window as { astrolabe?: unknown }).astrolabe;
    render(<TreeEditorPage />);
    expect(screen.getByText("The tree editor needs the desktop app")).toBeTruthy();
  });
});

describe("editor route", () => {
  it("names a guide stage", () => {
    expect(parseRoute("#/editor")).toBe("editor");
    expect(parseRoute("#/editor/g%201/act-1")).toBe("editor");
    expect(editorSourceOf(editorHref("g 1/x", "act-1"))).toEqual({
      guideId: "g 1/x",
      stageKey: "act-1",
    });
    expect(editorSourceOf("#/editor")).toBeUndefined();
    expect(editorSourceOf("#/editor/only")).toBeUndefined();
    expect(editorSourceOf("#/editor/%E0%A4%A/x")).toBeUndefined();
  });
});
