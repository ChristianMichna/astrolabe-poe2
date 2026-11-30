import { useEffect, useState } from "react";
import { PassiveGroup, PassiveNode } from "@astrolabe/contracts/catalog";
import { PassiveNodeId } from "@astrolabe/contracts/common";
import type { PassiveTreeView, TreeIconSheet, TreeTimeline } from "@astrolabe/ui";
import { Callout, PassiveTree, buildTimeline, buildTreeView } from "@astrolabe/ui";
import { z } from "zod";
import type { PassiveTreeData } from "@astrolabe/contracts/guide";
import {
  loadPassiveTree,
  loadTreeBackdrop,
  loadTreeIconSheet,
  type LoadedTreeBackdrop,
} from "../api/guides";
import { getDesktopBridge } from "../desktop/bridge";
import { PageHeader } from "../shell/PageHeader";
import { useReleasedImages } from "./use-released-image";

// The fixture is generated from a data release by
// apps/web/scripts/make-tree-fixture.mjs. Geometry and passives are game
// data; the allocation is a made-up sample (see the script).
const TreeFixture = z.object({
  dataRelease: z.string().min(1),
  pobVersion: z.string().min(1),
  classId: z.string().min(1),
  ascendancy: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  passiveNodes: z.array(PassiveNode),
  passiveGroups: z.array(PassiveGroup),
  // the timeline fields of ProgressionStage (whose refined schema cannot be picked)
  sampleStages: z.array(
    z.object({
      key: z.string().min(1).max(64),
      label: z.string().min(1).max(120),
      levelRange: z.tuple([z.int().positive(), z.int().positive()]),
      allocationOrder: z.array(PassiveNodeId),
      respecs: z.array(PassiveNodeId),
    }),
  ),
});

interface Loaded {
  readonly main: PassiveTreeView;
  readonly ascendancy: { readonly name: string; readonly view: PassiveTreeView };
  readonly timeline: TreeTimeline;
  readonly dataRelease: string;
  readonly classId: string;
}

type State =
  { status: "loading" } | { status: "ready"; data: Loaded } | { status: "error"; message: string };

/** The node pictures come from the local server, so only the desktop app has them. */
type Icons =
  | { status: "none" }
  | { status: "ready"; sheet: TreeIconSheet }
  | { status: "error"; message: string };

/** Connections and backgrounds of the tree, also from the local server (desktop app only). */
type Backdrop =
  | { status: "none" }
  | { status: "ready"; backdrop: LoadedTreeBackdrop }
  | { status: "error"; message: string };

type Fixture = z.infer<typeof TreeFixture>;

async function loadFixture(): Promise<Fixture> {
  const raw: unknown = (await import("../fixtures/passive-tree.json")).default;
  return TreeFixture.parse(raw);
}

/**
 * The sample tree: the fixture's own release in a browser; in the desktop app the tree of the
 * release the server runs with, so the node icons (cut from that release's tree) belong to the
 * nodes they are drawn on. The made-up allocation keeps only nodes that release knows.
 */
async function load(server: PassiveTreeData | undefined): Promise<Loaded> {
  const fixture = await loadFixture();
  const nodes = server?.passiveNodes ?? fixture.passiveNodes;
  const groups = server?.passiveGroups ?? fixture.passiveGroups;
  const known = new Set<string>(nodes.map((n) => n.id));
  const ascId = fixture.ascendancy.id;
  return {
    main: buildTreeView(nodes, groups, { include: (n) => n.ascendancyId === undefined }),
    ascendancy: {
      name: fixture.ascendancy.name,
      view: buildTreeView(nodes, groups, { include: (n) => n.ascendancyId === ascId }),
    },
    timeline: buildTimeline(
      fixture.sampleStages.map((stage) => ({
        ...stage,
        allocationOrder: stage.allocationOrder.filter((id) => known.has(id)),
        respecs: stage.respecs.filter((id) => known.has(id)),
      })),
    ),
    dataRelease: server?.dataReleaseId ?? fixture.dataRelease,
    classId: fixture.classId,
  };
}

export function PassiveTreePage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [icons, setIcons] = useState<Icons>({ status: "none" });
  const [backdrop, setBackdrop] = useState<Backdrop>({ status: "none" });
  useReleasedImages(backdrop.status === "ready" ? backdrop.backdrop.bitmaps : undefined);
  useEffect(() => {
    if (getDesktopBridge() === undefined) {
      load(undefined).then(
        (data) => setState({ status: "ready", data }),
        (cause: unknown) =>
          setState({
            status: "error",
            message: cause instanceof Error ? cause.message : String(cause),
          }),
      );
      return;
    }
    const controller = new AbortController();
    let sheet: TreeIconSheet | undefined;
    loadPassiveTree(controller.signal)
      .then((tree) => load(tree))
      .then(
        (data) => {
          if (!controller.signal.aborted) setState({ status: "ready", data });
        },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          setState({
            status: "error",
            message: cause instanceof Error ? cause.message : String(cause),
          });
        },
      );
    loadTreeIconSheet(controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) {
          if (typeof ImageBitmap !== "undefined" && loaded.image instanceof ImageBitmap) {
            loaded.image.close();
          }
          return;
        }
        sheet = loaded;
        setIcons({ status: "ready", sheet: loaded });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setIcons({
          status: "error",
          message: error instanceof Error ? error.message : "The icons could not be loaded.",
        });
      },
    );
    loadFixture()
      .then((fixture) => loadTreeBackdrop(fixture.ascendancy.id, controller.signal))
      .then(
        (loaded) => {
          if (controller.signal.aborted) {
            for (const bitmap of loaded.bitmaps) bitmap.close();
            return;
          }
          setBackdrop({ status: "ready", backdrop: loaded });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setBackdrop({
            status: "error",
            message:
              error instanceof Error ? error.message : "The tree backdrop could not be loaded.",
          });
        },
      );
    return () => {
      controller.abort();
      // the page owns the picture; it is released when the page goes away
      if (typeof ImageBitmap !== "undefined" && sheet?.image instanceof ImageBitmap) {
        sheet.image.close();
      }
    };
  }, []);

  return (
    <div className="page page--wide page--compact">
      <PageHeader
        kicker="Sample build · made-up allocation"
        title="Passive Tree"
        subtitle={
          state.status === "ready"
            ? `${state.data.classId} · ${state.data.ascendancy.name} · scrub the timeline to watch the tree grow`
            : "Loading"
        }
      />
      {state.status === "loading" ? (
        <p className="tree-page__status" role="status">
          Loading tree data…
        </p>
      ) : null}
      {state.status === "error" ? (
        <Callout tone="danger" title="Tree data could not be loaded">
          {state.message}
        </Callout>
      ) : null}
      {icons.status === "error" ? (
        <Callout tone="warning" title="Node pictures are not available">
          {icons.message} The tree is drawn with plain shapes.
        </Callout>
      ) : null}
      {backdrop.status === "error" ? (
        <Callout tone="warning" title="Tree connections and background are not available">
          {backdrop.message} The connections are drawn as plain lines.
        </Callout>
      ) : null}
      {state.status === "ready" ? (
        <PassiveTree
          view={state.data.main}
          {...(icons.status === "ready" ? { iconSheet: icons.sheet } : {})}
          {...(backdrop.status === "ready"
            ? {
                backdrop: {
                  main: backdrop.backdrop.main,
                  ascendancy: backdrop.backdrop.ascendancy,
                },
              }
            : {})}
          ascendancy={state.data.ascendancy}
          timeline={state.data.timeline}
          initialStage={1}
          provenance={{ kind: "gamedata", dataRelease: state.data.dataRelease }}
          allocationSource="Allocation: sample fixture"
        />
      ) : null}
      {state.status === "ready" && icons.status === "ready" ? (
        // Marks that the node pictures are loaded (read by the installer end-to-end run).
        <span hidden data-node-icons="ready" />
      ) : null}
    </div>
  );
}
