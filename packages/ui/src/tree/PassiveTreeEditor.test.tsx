import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GROUPS, node } from "./fixtures.test-util";
import { PassiveTreeEditor, type TreeEditorPowerView } from "./PassiveTreeEditor";
import { buildTreeView } from "./tree-model";

// WebGL is not available in jsdom: the renderer is replaced by a recorder.
const calls = vi.hoisted(() => ({
  select: [] as ((id: string | null) => void)[],
  highlights: [] as { heat?: ReadonlyMap<string, unknown>; matches?: ReadonlySet<string> }[],
}));
vi.mock("./renderer", () => ({
  TreeRenderer: {
    create: (_host: unknown, opts: { onSelect?: (id: string | null) => void }) => {
      if (opts.onSelect) calls.select.push(opts.onSelect);
      return Promise.resolve({
        setHighlight: (h: (typeof calls.highlights)[number]) => calls.highlights.push(h),
        setFocus: () => undefined,
        fit: () => undefined,
        zoomBy: () => undefined,
        panBy: () => undefined,
        project: () => ({ x: 10, y: 20 }),
        destroy: () => undefined,
      });
    },
  },
}));

/*
 * Made-up graph (as in tree-edit.test.ts): start 1 of Fakeclass, 2 of another class.
 *   1 – 10 – 11 – 12 – 14
 *         \– 13 –/
 *   2 – 20 – 12
 */
const view = buildTreeView(
  [
    node({ id: "1", x: 0, classStartFor: ["Fakeclass"], connections: ["10"] }),
    node({ id: "2", x: 900, classStartFor: ["Other"], connections: ["20"] }),
    node({ id: "10", x: 100, connections: ["11", "13"] }),
    node({ id: "11", x: 200, connections: ["12"] }),
    node({ id: "13", x: 200, y: 100, kind: "notable", connections: ["12"] }),
    node({ id: "12", x: 300, connections: ["14"] }),
    node({ id: "14", x: 400, connections: ["15"] }),
    node({ id: "15", x: 500, unlockedBy: { nodeIds: ["a3"] } }),
    node({ id: "20", x: 800, connections: ["12"] }),
  ],
  GROUPS,
);

// A made-up ascendancy in its own part of the plane (far from the main tree).
const ascendancyView = buildTreeView(
  [
    node({
      id: "a1",
      x: 0,
      y: -5000,
      ascendancyId: "Asc",
      kind: "ascendancyStart",
      connections: ["a2"],
    }),
    node({ id: "a2", x: 100, y: -5000, ascendancyId: "Asc", connections: ["a3"] }),
    node({ id: "a3", x: 200, y: -5000, ascendancyId: "Asc", kind: "notable" }),
  ],
  GROUPS,
);

// Made-up power values; only the page logic is checked.
const power: TreeEditorPowerView = {
  max: { offence: 0.2, defence: 0.1 },
  nodes: new Map([
    ["14", { change: "allocate", offence: 0.1, defence: 0, distance: 1, deltas: { Life: 5 } }],
    ["13", { change: "allocate", offence: 0, defence: 0.05, distance: 1, deltas: { Life: 20 } }],
    ["12", { change: "remove", offence: -0.1, defence: 0, deltas: {} }],
  ]),
};

// jsdom does not inherit custom properties, so the colour tokens are answered here.
let tokens: Record<string, string> = {};
const realStyle = window.getComputedStyle.bind(window);
beforeEach(() => {
  tokens = {
    "--ef-tree-power-offence": "#ff0000",
    "--ef-tree-power-defence": "#0000ff",
    "--ef-tree-power-both": "#00ff00",
  };
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = realStyle(element, pseudo);
    return new Proxy(style, {
      get: (target, key) =>
        key === "getPropertyValue"
          ? (name: string) => tokens[name] ?? target.getPropertyValue(name)
          : (Reflect.get(target, key) as unknown),
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  calls.select.length = 0;
  calls.highlights.length = 0;
});

async function renderEditor(props: {
  allocated: string[];
  busy?: boolean;
  withPower?: boolean;
  withAscendancy?: boolean;
  onChange?: (next: ReadonlySet<string>) => void;
}) {
  const onChange = props.onChange ?? vi.fn();
  render(
    <PassiveTreeEditor
      view={view}
      {...(props.withAscendancy === true
        ? { ascendancy: { name: "Fake Ascendancy", view: ascendancyView } }
        : {})}
      classId="Fakeclass"
      allocated={new Set(props.allocated)}
      start={new Set(props.allocated)}
      {...(props.withPower === true ? { power } : {})}
      metrics={[{ stat: "Life", label: "Life", format: "integer" }]}
      heatOptions={[
        { id: "combined", label: "Damage and defence", mode: { kind: "combined" } },
        { id: "stat:Life", label: "Life", mode: { kind: "stat", stat: "Life" } },
      ]}
      onChange={onChange}
      busy={props.busy ?? false}
      provenance={{ kind: "pob", pobVersion: "0.0.1-test", calcProfile: "mapping" }}
      title="Fakeclass"
      topCount={5}
      searchMinChars={2}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return onChange;
}

const clickNode = (id: string) =>
  act(() => {
    for (const select of calls.select) select(id);
  });

describe("PassiveTreeEditor", () => {
  it("allocates the shortest path to a clicked passive", async () => {
    const onChange = vi.fn();
    await renderEditor({ allocated: [], onChange });
    clickNode("12");
    expect([...(onChange.mock.calls[0]?.[0] as Set<string>)].sort()).toEqual(["10", "11", "12"]);
  });

  it("draws the ascendancy in the one tree and allocates its nodes from there", async () => {
    const onChange = vi.fn();
    await renderEditor({ allocated: [], withAscendancy: true, onChange });
    // one canvas: no second tree for the ascendancy
    expect(calls.select).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Show ascendancy · Fake Ascendancy" })).toBeTruthy();
    clickNode("a3");
    expect([...(onChange.mock.calls[0]?.[0] as Set<string>)].sort()).toEqual(["a2", "a3"]);
  });

  it("does not allocate a passive that an unallocated passive unlocks, and says why", async () => {
    const onChange = vi.fn();
    await renderEditor({ allocated: ["10", "11", "12", "14"], withAscendancy: true, onChange });
    clickNode("15");
    expect(onChange).not.toHaveBeenCalled();
    const card = screen.getByRole("tooltip");
    expect(within(card).getByText("Locked")).toBeTruthy();
    expect(within(card).getByText(/needs a3 first/)).toBeTruthy();
  });

  it("allocates that passive once its unlocking passive is allocated", async () => {
    const onChange = vi.fn();
    await renderEditor({
      allocated: ["10", "11", "12", "14", "a2", "a3"],
      withAscendancy: true,
      onChange,
    });
    clickNode("15");
    expect([...(onChange.mock.calls[0]?.[0] as Set<string>)]).toContain("15");
  });

  it("refunds a clicked allocated passive with what hangs on it", async () => {
    const onChange = vi.fn();
    await renderEditor({ allocated: ["10", "11", "12", "14"], onChange });
    clickNode("11");
    expect([...(onChange.mock.calls[0]?.[0] as Set<string>)]).toEqual(["10"]);
  });

  it("ignores clicks while Path of Building calculates", async () => {
    const onChange = vi.fn();
    await renderEditor({ allocated: [], busy: true, onChange });
    clickNode("12");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lists the best passives and colours them like PoB's heat map", async () => {
    await renderEditor({ allocated: ["10", "11", "12"], withPower: true });
    const list = screen.getByRole("list", { name: "" }).closest("ol") ?? screen.getByRole("list");
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([expect.stringContaining("Node 14"), expect.stringContaining("Node 13")]);
    expect(screen.getByText("+10.0% damage")).toBeTruthy();
    expect(screen.getByText("Stronger")).toBeTruthy();
    expect([...(calls.highlights.at(-1)?.heat?.keys() ?? [])].sort()).toEqual(["13", "14"]);
  });

  it("colours one stat and turns the heat map off", async () => {
    await renderEditor({ allocated: ["10", "11", "12"], withPower: true });
    fireEvent.change(screen.getByLabelText("Colour by"), { target: { value: "stat:Life" } });
    expect(screen.getByText("More life")).toBeTruthy();
    expect(screen.getByText("+20 Life")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Colour by"), { target: { value: "off" } });
    expect(screen.queryByText("Stronger")).toBeNull();
    expect(calls.highlights.at(-1)?.heat).toBeUndefined();
  });

  it("turns only the heat map off when a colour token is broken", async () => {
    tokens["--ef-tree-power-both"] = "green";
    await renderEditor({ allocated: ["10", "11", "12"], withPower: true });
    expect(screen.getByRole("alert").textContent).toMatch(/Heat map unavailable/);
    expect(calls.highlights.at(-1)?.heat).toBeUndefined();
    expect(screen.getByText(/Node 14/)).toBeTruthy();
  });

  it("filters passives by text and kind", async () => {
    await renderEditor({ allocated: [], withPower: true });
    fireEvent.change(screen.getByLabelText("Search passives"), { target: { value: "of 14" } });
    expect([...(calls.highlights.at(-1)?.matches ?? [])]).toEqual(["14"]);
    fireEvent.change(screen.getByLabelText("Search passives"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "notable" } });
    expect([...(calls.highlights.at(-1)?.matches ?? [])]).toEqual(["13"]);
  });
});
