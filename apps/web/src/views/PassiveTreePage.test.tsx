import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { PassiveTreeData } from "@astrolabe/contracts/guide";
import type * as Ui from "@astrolabe/ui";
import fixture from "../fixtures/passive-tree.json";
import { loadPassiveTree, loadTreeIconSheet } from "../api/guides";
import { PassiveTreePage } from "./PassiveTreePage";

interface SeenProps {
  iconSheet?: unknown;
  provenance: { dataRelease: string };
  timeline: { steps: { nodeId: string }[] };
}
const seen: SeenProps[] = [];

vi.mock("@astrolabe/ui", async (original) => ({
  ...(await original<typeof Ui>()),
  PassiveTree: (props: SeenProps) => {
    seen.push(props);
    return <div data-testid="tree" />;
  },
}));
vi.mock("../api/guides", () => ({ loadPassiveTree: vi.fn(), loadTreeIconSheet: vi.fn() }));
const tree = vi.mocked(loadPassiveTree);
const icons = vi.mocked(loadTreeIconSheet);

afterEach(() => {
  cleanup();
  seen.length = 0;
  vi.clearAllMocks();
  delete (window as { astrolabe?: unknown }).astrolabe;
});

const sheet = { image: {}, cell: 96, columns: 1, icons: {} } as never;

describe("PassiveTreePage", () => {
  it("draws the fixture without pictures in a plain browser", async () => {
    render(<PassiveTreePage />);
    await screen.findByTestId("tree");
    expect(tree).not.toHaveBeenCalled();
    expect(icons).not.toHaveBeenCalled();
    expect(seen.at(-1)?.iconSheet).toBeUndefined();
    expect(seen.at(-1)?.provenance.dataRelease).toBe(fixture.dataRelease);
    expect(screen.queryByText(/Grinding Gear Games/)).toBeNull();
  });

  it("draws the running release's tree with its icons in the desktop app", async () => {
    (window as { astrolabe?: unknown }).astrolabe = {};
    // the running release knows only part of the sample allocation
    const keep = new Set(fixture.sampleStages[0]?.allocationOrder.slice(0, 2));
    const running = {
      dataReleaseId: "poe2-9.9.9+r9",
      passiveNodes: fixture.passiveNodes.filter(
        (n) =>
          keep.has(n.id) || !fixture.sampleStages.some((s) => s.allocationOrder.includes(n.id)),
      ),
      passiveGroups: fixture.passiveGroups,
      skipped: [],
    } as unknown as PassiveTreeData;
    tree.mockResolvedValue(running);
    icons.mockResolvedValue(sheet);
    render(<PassiveTreePage />);
    await waitFor(() => expect(seen.at(-1)?.iconSheet).toBe(sheet));
    expect(seen.at(-1)?.provenance.dataRelease).toBe("poe2-9.9.9+r9");
    const steps = seen.at(-1)?.timeline.steps.map((x) => x.nodeId) ?? [];
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((id) => running.passiveNodes.some((n) => n.id === id))).toBe(true);
    // The credit lives in the footer and the credits page, not under every tree.
    expect(screen.queryByText(/Node icons © Grinding Gear Games/)).toBeNull();
  });

  it("says so when the pictures cannot be loaded", async () => {
    (window as { astrolabe?: unknown }).astrolabe = {};
    tree.mockResolvedValue({
      dataReleaseId: "poe2-9.9.9+r9",
      passiveNodes: fixture.passiveNodes,
      passiveGroups: fixture.passiveGroups,
      skipped: [],
    } as unknown as PassiveTreeData);
    icons.mockRejectedValue(new Error("The server answered HTTP 502 for the icon image."));
    render(<PassiveTreePage />);
    expect(await screen.findByText("Node pictures are not available")).toBeTruthy();
    expect(screen.getByText(/HTTP 502/)).toBeTruthy();
  });
});
