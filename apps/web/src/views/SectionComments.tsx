import {
  createContext,
  useRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import { Button, Callout } from "@astrolabe/ui";
import {
  type GuideComment,
  type GuideCommentAnchor,
  type GuideCommentsView,
  type GuideSectionKey,
} from "@astrolabe/contracts/guide";
import { deleteGuideComment, loadGuideComments, postGuideComment } from "../api/guide-comments";
import { getDesktopBridge, type OpenClaudeResult } from "../desktop/bridge";

/** How often the comment states are read again while Claude still has comments to work off. */
const POLL_MS = 4000;

export type State =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly view: GuideCommentsView };

export interface CommentsApi {
  readonly state: State;
  /** Sends a comment on a section, pinned to one element of it when `anchor` is given. */
  send(section: GuideSectionKey, text: string, anchor?: GuideCommentAnchor): Promise<void>;
  /** Removes a local note (guides from a file only). */
  remove(commentId: string): Promise<void>;
}

const CommentsContext = createContext<CommentsApi | undefined>(undefined);

/** The comments of the guide on screen; undefined outside a `GuideCommentsProvider`. */
export function useComments(): CommentsApi | undefined {
  return useContext(CommentsContext);
}

/** Number of earlier revisions of the guide and whether comments still wait, once loaded. */
export function useCommentRevisions(): { revisions: number; open: boolean } | undefined {
  const api = useContext(CommentsContext);
  if (api === undefined || api.state.status !== "ready") return undefined;
  return {
    revisions: api.state.view.revisions,
    open: api.state.view.comments.some(isOpen),
  };
}

export const isOpen = (c: GuideComment): boolean => c.status === "queued" || c.status === "working";

/** Loads the comments of a guide once and keeps them current while Claude works on them. */
export function GuideCommentsProvider({
  guideId,
  onApplied,
  children,
}: {
  guideId: string;
  /** Called when the last open comment is applied: the guide is a new revision and is read again. */
  onApplied?: () => void;
  children: ReactNode;
}) {
  const [state, setState] = useState<State>({ status: "loading" });

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const view = await loadGuideComments(guideId, signal);
        if (!signal?.aborted) setState({ status: "ready", view });
      } catch (error) {
        if (signal?.aborted) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "The comments could not be loaded.",
        });
      }
    },
    [guideId],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadGuideComments(guideId, controller.signal).then(
      (view) => {
        if (!controller.signal.aborted) setState({ status: "ready", view });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "The comments could not be loaded.",
        });
      },
    );
    return () => controller.abort();
  }, [guideId]);

  const open = state.status === "ready" && state.view.comments.some(isOpen);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) onApplied?.();
    wasOpen.current = open;
  }, [open, onApplied]);
  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    const timer = setInterval(() => void refresh(controller.signal), POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [open, refresh]);

  const api = useMemo<CommentsApi>(
    () => ({
      state,
      send: async (section, text, anchor) => {
        const view = await postGuideComment(guideId, section, text, anchor);
        setState({ status: "ready", view });
      },
      remove: async (commentId) => {
        const view = await deleteGuideComment(guideId, commentId);
        setState({ status: "ready", view });
      },
    }),
    [guideId, state],
  );
  return <CommentsContext.Provider value={api}>{children}</CommentsContext.Provider>;
}

export const STATUS_TEXT: Record<GuideComment["status"], string> = {
  queued: "Waiting for Claude",
  working: "Claude is rewriting",
  applied: "Applied",
  failed: "Stopped",
  note: "Note",
  reverted: "Undone",
};
export const STATUS_TONE = {
  queued: "warning",
  working: "info",
  applied: "success",
  failed: "danger",
  note: "neutral",
  reverted: "neutral",
} as const;

/** What a comment sets off beyond rewriting text, by effect (rewrite needs no hint). */
export const EFFECT_HINT: Record<"rewrite" | "remeasure" | "rebuild", string | undefined> = {
  rewrite: undefined,
  remeasure: "Claude plans this again and the simulator and prices measure it again.",
  rebuild:
    "Claude changes this choice (for the tree: it turns your comment into nodes the search must take or avoid), Path of Building measures everything from here on again, and the crafting, texts and costs that depend on it are rewritten. You will see a before/after comparison.",
};

/** The hand-over to Claude Desktop: opens it and puts the start sentence on the clipboard. */
export function useHandOff(): {
  readonly available: boolean;
  readonly busy: boolean;
  readonly opened: OpenClaudeResult | undefined;
  readonly failure: string | undefined;
  start(runId: string): void;
} {
  const bridge = getDesktopBridge();
  const [opened, setOpened] = useState<OpenClaudeResult | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  return {
    available: bridge !== undefined,
    busy,
    opened,
    failure,
    start: (runId) => {
      if (bridge === undefined) return;
      setBusy(true);
      setFailure(undefined);
      bridge.openClaude(runId).then(
        (result) => {
          setOpened(result);
          setBusy(false);
        },
        (error: unknown) => {
          setFailure(error instanceof Error ? error.message : "Claude could not be opened.");
          setBusy(false);
        },
      );
    },
  };
}

/** What the player does next after the hand-over, or why it failed. */
export function HandOffResult({
  opened,
  failure,
}: {
  opened: OpenClaudeResult | undefined;
  failure: string | undefined;
}) {
  return (
    <>
      {opened !== undefined ? (
        <p>
          {opened.claudeDesktopOpened
            ? "Paste the start sentence from your clipboard into a new Claude chat."
            : `${opened.notOpenedReason ?? "Open Claude yourself."} The start sentence is on your clipboard.`}{" "}
          Session code <code>{opened.sessionCode}</code>.
        </p>
      ) : null}
      {failure !== undefined ? <p role="alert">{failure}</p> : null}
    </>
  );
}

/** Banner above the guide: tells the player when comments wait and how to hand them to Claude. */
export function CommentsBanner() {
  const api = useContext(CommentsContext);
  const handOff = useHandOff();
  if (api === undefined) return null;
  if (api.state.status === "error") {
    return (
      <Callout tone="warning" title="Comments are not available" live>
        {api.state.message}
      </Callout>
    );
  }
  if (api.state.status !== "ready") return null;
  const { view } = api.state;
  // A guide from a file (example or import) has no run Claude could work in: its comments are
  // notes on this computer, and the banner says so.
  if (view.runId === undefined && view.reason !== undefined) {
    return (
      <Callout tone="info" title="Comments on this guide are notes">
        {view.reason}
      </Callout>
    );
  }
  const waiting = view.comments.filter(isOpen).length;
  if (waiting === 0) return null;
  return (
    <Callout tone="info" title="Claude has work from your comments" live>
      {waiting === 1 ? "One comment is" : `${String(waiting)} comments are`} waiting. Claude
      rewrites each commented section, Astrolabe checks it again with Path of Building and the guide
      becomes a new revision. Until then the guide stays as it is.{" "}
      {handOff.available && view.runId !== undefined ? (
        <Button
          size="sm"
          variant="primary"
          busy={handOff.busy}
          onClick={() => {
            if (view.runId !== undefined) handOff.start(view.runId);
          }}
        >
          Send to Claude
        </Button>
      ) : null}
      <HandOffResult opened={handOff.opened} failure={handOff.failure} />
    </Callout>
  );
}
