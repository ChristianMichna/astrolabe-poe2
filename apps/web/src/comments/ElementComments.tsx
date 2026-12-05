import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { FormEvent, RefObject } from "react";
import { createPortal } from "react-dom";
import { Badge, Button } from "@astrolabe/ui";
import { GUIDE_COMMENT_MAX_LENGTH, type GuideComment } from "@astrolabe/contracts/guide";
import {
  EFFECT_HINT,
  HandOffResult,
  STATUS_TEXT,
  STATUS_TONE,
  isOpen,
  useComments,
  useHandOff,
} from "../views/SectionComments";
import { locate, resolveTarget, type CommentTarget, type Located } from "./anchors";

/*
 * Element comments on the guide: a comment tool (key C) that lets the player click any line, gear
 * slot, gem, modifier or passive of the guide, write what should change and see the comment as a
 * numbered pin on that element. The comment goes to Claude with the element it is about (see
 * `GuideCommentAnchor`); the section it belongs to decides which task redoes it.
 */

/** Size the composer is kept inside the window with. */
const COMPOSER_WIDTH = 340;
const COMPOSER_HEIGHT = 300;
const EDGE = 8;
const PIN_SIZE = 22;
/** How long a revealed element keeps its highlight. */
const FLASH_MS = 1600;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), Math.max(low, high));

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

interface Placed {
  readonly comment: GuideComment;
  readonly number: number;
  readonly located: Located | undefined;
}

const NO_PLACES: ReadonlyMap<string, Located | undefined> = new Map();

interface Composer {
  readonly target: CommentTarget;
  readonly x: number;
  readonly y: number;
}

/** Page position of the top right corner of an element, where its pins stand. */
function cornerOf(element: HTMLElement): { left: number; top: number } {
  const rect = element.getBoundingClientRect();
  return { left: rect.right + window.scrollX, top: rect.top + window.scrollY };
}

export function ElementComments({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  const api = useComments();
  const [mode, setMode] = useState(false);
  const [panel, setPanel] = useState(false);
  const [hover, setHover] = useState<CommentTarget | undefined>(undefined);
  const [composer, setComposer] = useState<Composer | undefined>(undefined);
  const [thread, setThread] = useState<{ id: string; x: number; y: number } | undefined>(undefined);
  const [filter, setFilter] = useState<"open" | "all">("all");
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [version, tick] = useReducer((n: number) => n + 1, 0);
  const [located, setLocated] = useState<ReadonlyMap<string, Located | undefined>>(NO_PLACES);
  const [handOffCard, setHandOffCard] = useState(false);
  const handOff = useHandOff();
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);

  const view = api?.state.status === "ready" ? api.state.view : undefined;
  const sectionKeys = useMemo(() => new Set(view?.sections.map((s) => s.key) ?? []), [view]);
  // A guide from a file keeps notes for any part of it; a run can only redo the parts it lists.
  const notesOnly = view !== undefined && view.runId === undefined;
  const accept = useCallback(
    (key: string): boolean => notesOnly || sectionKeys.has(key),
    [notesOnly, sectionKeys],
  );
  const available = view !== undefined && (view.runId !== undefined || notesOnly);

  // Pins follow the layout: it changes with the window, the stage and the gear tab.
  useEffect(() => {
    if (!available) return undefined;
    let frame = 0;
    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        tick();
      });
    };
    const root = rootRef.current;
    const resize = new ResizeObserver(schedule);
    resize.observe(document.body);
    const mutation = new MutationObserver(schedule);
    if (root !== null) {
      resize.observe(root);
      mutation.observe(root, { childList: true, subtree: true, characterData: true });
    }
    window.addEventListener("resize", schedule);
    window.addEventListener("load", schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("load", schedule);
    };
  }, [available, rootRef]);

  const targetAt = useCallback(
    (node: EventTarget | null): CommentTarget | undefined => {
      const root = rootRef.current;
      return root === null ? undefined : resolveTarget(node, root, accept);
    },
    [rootRef, accept],
  );

  const leaveMode = useCallback((): void => {
    setMode(false);
    setHover(undefined);
    setComposer(undefined);
  }, []);

  // The comment tool: key C, Escape, and a click on an element opens the composer.
  useEffect(() => {
    if (!available) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        if (composer !== undefined || thread !== undefined) {
          setComposer(undefined);
          setThread(undefined);
        } else if (mode) {
          leaveMode();
        }
        return;
      }
      if (e.key.toLowerCase() !== "c" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) {
        return;
      }
      e.preventDefault();
      if (mode) leaveMode();
      else setMode(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [available, mode, composer, thread, leaveMode]);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-comment-mode", mode);
    return () => document.documentElement.removeAttribute("data-comment-mode");
  }, [mode]);

  useEffect(() => {
    if (!mode) return undefined;
    const resolveAt = (): void => {
      const at = pointer.current;
      if (at === undefined) return;
      const next = targetAt(document.elementFromPoint(at.x, at.y));
      setHover((old) => (old?.element === next?.element ? old : next));
    };
    const onMove = (e: PointerEvent): void => {
      pointer.current = { x: e.clientX, y: e.clientY };
      resolveAt();
    };
    const onClick = (e: MouseEvent): void => {
      const target = targetAt(e.target);
      if (target === undefined) return;
      // The click picks the element; it does not also operate it.
      e.preventDefault();
      e.stopPropagation();
      setThread(undefined);
      setNotice(undefined);
      setComposer({ target, x: e.clientX, y: e.clientY });
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("click", onClick, true);
    window.addEventListener("scroll", resolveAt, { passive: true });
    return () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", resolveAt);
      setHover(undefined);
    };
  }, [mode, targetAt]);

  // Where each comment sits is read from the page after every layout change.
  useEffect(() => {
    const root = rootRef.current;
    if (view === undefined || root === null) {
      setLocated((old) => (old.size === 0 ? old : NO_PLACES));
      return;
    }
    const next = new Map(
      view.comments.map((c) => [c.commentId, locate(root, c.section, c.anchor)] as const),
    );
    setLocated((old) =>
      old.size === next.size &&
      [...next].every(
        ([id, spot]) =>
          old.has(id) &&
          old.get(id)?.element === spot?.element &&
          old.get(id)?.exact === spot?.exact,
      )
        ? old
        : next,
    );
  }, [view, version, rootRef]);
  // The comments themselves come from the view; only their places depend on the page.
  const items: Placed[] = (view?.comments ?? []).map((comment, i) => ({
    comment,
    number: i + 1,
    located: located.get(comment.commentId),
  }));

  const reveal = (item: Placed): void => {
    setNotice(undefined);
    const spot = locate(
      rootRef.current ?? document.body,
      item.comment.section,
      item.comment.anchor,
    );
    if (spot === undefined) {
      setNotice(
        "That part of the guide is not on screen. Switch to its stage or gear tab to see the pin.",
      );
      return;
    }
    spot.element.scrollIntoView({ block: "center", behavior: "smooth" });
    spot.element.setAttribute("data-comment-flash", "");
    window.setTimeout(() => spot.element.removeAttribute("data-comment-flash"), FLASH_MS);
    const corner = cornerOf(spot.element);
    setThread({
      id: item.comment.commentId,
      x: corner.left - window.scrollX,
      y: corner.top - window.scrollY + 40,
    });
  };

  if (api === undefined || view === undefined || !available) return null;
  const open = items.filter((i) => isOpen(i.comment)).length;
  const listed = filter === "open" ? items.filter((i) => isOpen(i.comment)) : items;
  const shownThread = items.find((i) => i.comment.commentId === thread?.id);
  const perElement = new Map<HTMLElement, number>();

  return createPortal(
    <div className="cmt" data-comment-ui>
      <div className="cmt__layer" aria-hidden={false}>
        {mode && hover !== undefined ? <HoverOutline target={hover} /> : null}
        {items.map((item) => {
          if (item.located === undefined) return null;
          const corner = cornerOf(item.located.element);
          const seen = perElement.get(item.located.element) ?? 0;
          perElement.set(item.located.element, seen + 1);
          const left = Math.min(
            corner.left - PIN_SIZE / 3 + seen * (PIN_SIZE + 2),
            document.documentElement.clientWidth + window.scrollX - PIN_SIZE - EDGE,
          );
          return (
            <button
              key={item.comment.commentId}
              type="button"
              className="cmt__pin"
              data-status={item.comment.status}
              data-selected={thread?.id === item.comment.commentId ? "" : undefined}
              data-approximate={item.located.exact ? undefined : ""}
              style={{ left, top: Math.max(corner.top - PIN_SIZE + 4, 0) }}
              aria-label={`Comment ${String(item.number)}: ${item.comment.anchor?.label ?? "whole section"}, ${STATUS_TEXT[item.comment.status]}`}
              onClick={() => {
                setComposer(undefined);
                setThread((t) =>
                  t?.id === item.comment.commentId
                    ? undefined
                    : {
                        id: item.comment.commentId,
                        x: left - window.scrollX + PIN_SIZE,
                        y: corner.top - window.scrollY + PIN_SIZE,
                      },
                );
              }}
            >
              {item.number}
            </button>
          );
        })}
      </div>

      <div className="cmt__toolbar" role="toolbar" aria-label="Comments">
        <button
          type="button"
          className="cmt__tool"
          aria-pressed={mode}
          title="Click anything in the guide to comment on it (C)"
          onClick={() => (mode ? leaveMode() : setMode(true))}
        >
          <span className="cmt__glyph" aria-hidden="true">
            ✎
          </span>
          Comment
          <kbd>C</kbd>
        </button>
        <button
          type="button"
          className="cmt__tool"
          aria-pressed={panel}
          aria-expanded={panel}
          onClick={() => setPanel((p) => !p)}
        >
          Comments
          <span className="cmt__count" data-open={open > 0 ? "" : undefined}>
            {items.length}
          </span>
        </button>
        <button
          type="button"
          className="cmt__tool cmt__tool--send"
          aria-expanded={handOffCard}
          disabled={handOff.busy}
          title={
            notesOnly
              ? "This guide came from a file, so Claude cannot rewrite it."
              : open === 0
                ? "No comments are waiting for Claude."
                : "Hand the waiting comments to Claude"
          }
          data-ready={!notesOnly && open > 0 ? "" : undefined}
          onClick={() => {
            if (!notesOnly && open > 0 && handOff.available && view.runId !== undefined) {
              handOff.start(view.runId);
            }
            setHandOffCard((c) => !c);
          }}
        >
          Send to Claude
          {open > 0 && !notesOnly ? (
            <span className="cmt__count" data-open="">
              {open}
            </span>
          ) : null}
        </button>
      </div>

      {handOffCard ? (
        <div className="cmt__card cmt__handoff" role="status">
          {notesOnly ? (
            <p>
              This guide came from a file, so Claude cannot rewrite it. Your comments stay as notes
              on this computer. Make a guide yourself to have Claude work on comments.
            </p>
          ) : open === 0 ? (
            <p>
              No comments are waiting. Comment on any part of the guide first (press C), then send
              the comments to Claude here.
            </p>
          ) : !handOff.available ? (
            <p>
              Your {open === 1 ? "comment is" : `${String(open)} comments are`} waiting. Handing
              them to Claude works in the Astrolabe app: open the guide there and press this button
              again.
            </p>
          ) : (
            <>
              <p>
                {open === 1 ? "One comment is" : `${String(open)} comments are`} ready for Claude.
              </p>
              <HandOffResult opened={handOff.opened} failure={handOff.failure} />
            </>
          )}
          <div className="cmt__actions">
            <Button size="sm" variant="ghost" onClick={() => setHandOffCard(false)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}

      {mode && composer === undefined ? (
        <p className="cmt__hint" role="status">
          {notesOnly
            ? "Click any part of the guide to leave a note. Esc to stop."
            : "Click any part of the guide to tell Claude what to change. Esc to stop."}
        </p>
      ) : null}

      {composer !== undefined ? (
        <ComposerCard
          key={`${composer.target.section}/${composer.target.anchor?.id ?? ""}/${String(composer.x)}`}
          composer={composer}
          notesOnly={notesOnly}
          effect={view.sections.find((s) => s.key === composer.target.section)?.effect}
          onCancel={() => setComposer(undefined)}
          onSend={(text) =>
            api.send(composer.target.section, text, composer.target.anchor).then(() => {
              setComposer(undefined);
            })
          }
        />
      ) : null}

      {shownThread !== undefined && thread !== undefined ? (
        <ThreadCard
          item={shownThread}
          x={thread.x}
          y={thread.y}
          onClose={() => setThread(undefined)}
          onRemove={
            shownThread.comment.status === "note"
              ? () => api.remove(shownThread.comment.commentId).then(() => setThread(undefined))
              : undefined
          }
        />
      ) : null}

      {panel ? (
        <aside className="cmt__panel" aria-label="All comments">
          <header className="cmt__panel-head">
            <h2>Comments</h2>
            <div className="cmt__filter" role="group" aria-label="Show">
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={filter === "open"}
                onClick={() => setFilter("open")}
              >
                Open{open > 0 ? ` (${String(open)})` : ""}
              </button>
            </div>
            <button
              type="button"
              className="cmt__close"
              aria-label="Close"
              onClick={() => setPanel(false)}
            >
              ×
            </button>
          </header>
          {notice === undefined ? null : (
            <p className="cmt__notice" role="status">
              {notice}
            </p>
          )}
          {listed.length === 0 ? (
            <p className="cmt__empty">
              {items.length === 0
                ? "No comments yet. Press C, then click any part of the guide."
                : "Nothing is waiting for Claude."}
            </p>
          ) : (
            <ol className="cmt__list">
              {listed.map((item) => (
                <li key={item.comment.commentId}>
                  <button type="button" className="cmt__item" onClick={() => reveal(item)}>
                    <span className="cmt__num" data-status={item.comment.status}>
                      {item.number}
                    </span>
                    <span className="cmt__item-body">
                      <span className="cmt__item-where">
                        {item.comment.anchor?.label ?? "Whole section"}
                      </span>
                      <span className="cmt__item-text">{item.comment.text}</span>
                    </span>
                    <Badge tone={STATUS_TONE[item.comment.status]}>
                      {STATUS_TEXT[item.comment.status]}
                    </Badge>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </aside>
      ) : null}
    </div>,
    document.body,
  );
}

function HoverOutline({ target }: { target: CommentTarget }) {
  const rect = target.element.getBoundingClientRect();
  return (
    <div
      className="cmt__outline"
      style={{
        left: rect.left + window.scrollX,
        top: rect.top + window.scrollY,
        width: rect.width,
        height: rect.height,
      }}
    >
      <span className="cmt__outline-label">{target.anchor?.label ?? target.sectionLabel}</span>
    </div>
  );
}

function ComposerCard({
  composer,
  notesOnly,
  effect,
  onCancel,
  onSend,
}: {
  composer: Composer;
  notesOnly: boolean;
  effect: "rewrite" | "remeasure" | "rebuild" | undefined;
  onCancel: () => void;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const { target } = composer;
  const hint = notesOnly ? undefined : effect === undefined ? undefined : EFFECT_HINT[effect];
  const submit = (e?: FormEvent): void => {
    e?.preventDefault();
    if (text.trim() === "" || busy) return;
    setBusy(true);
    setFailure(undefined);
    onSend(text.trim()).catch((error: unknown) => {
      setFailure(error instanceof Error ? error.message : "The comment could not be sent.");
      setBusy(false);
    });
  };
  return (
    <form
      className="cmt__card cmt__composer"
      role="dialog"
      aria-label="New comment"
      style={{
        left: clamp(composer.x + 14, EDGE, window.innerWidth - COMPOSER_WIDTH - EDGE),
        top: clamp(composer.y + 14, EDGE, window.innerHeight - COMPOSER_HEIGHT - EDGE),
      }}
      onSubmit={submit}
    >
      <p className="cmt__where">
        <strong>{target.anchor?.label ?? target.sectionLabel}</strong>
        {target.anchor === undefined ? null : <span> in {target.sectionLabel}</span>}
      </p>
      {target.anchor?.excerpt === undefined ? null : (
        <blockquote className="cmt__excerpt">{target.anchor.excerpt}</blockquote>
      )}
      <textarea
        autoFocus
        value={text}
        rows={4}
        maxLength={GUIDE_COMMENT_MAX_LENGTH}
        aria-label="Your comment"
        placeholder={
          notesOnly
            ? "Write a note for yourself…"
            : "What should change here? Be specific about what is wrong and what you want instead."
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
        }}
      />
      {notesOnly ? (
        <p className="cmt__hint-line">
          Saved as a note on this computer. Claude does not rewrite this guide.
        </p>
      ) : hint !== undefined ? (
        <p className="cmt__hint-line">{hint}</p>
      ) : null}
      {failure === undefined ? null : <p role="alert">{failure}</p>}
      <div className="cmt__actions">
        <Button type="submit" variant="primary" size="sm" busy={busy} disabled={text.trim() === ""}>
          {notesOnly ? "Save note" : "Add comment"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ThreadCard({
  item,
  x,
  y,
  onClose,
  onRemove,
}: {
  item: Placed;
  x: number;
  y: number;
  onClose: () => void;
  onRemove: (() => Promise<void>) | undefined;
}) {
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const { comment } = item;
  return (
    <div
      className="cmt__card cmt__thread"
      role="dialog"
      aria-label={`Comment ${String(item.number)}`}
      style={{
        left: clamp(x, EDGE, window.innerWidth - COMPOSER_WIDTH - EDGE),
        top: clamp(y, EDGE, window.innerHeight - COMPOSER_HEIGHT - EDGE),
      }}
    >
      <p className="cmt__where">
        <span className="cmt__num" data-status={comment.status}>
          {item.number}
        </span>
        <strong>{comment.anchor?.label ?? "Whole section"}</strong>
        <Badge tone={STATUS_TONE[comment.status]}>{STATUS_TEXT[comment.status]}</Badge>
      </p>
      {comment.anchor?.excerpt === undefined ? null : (
        <blockquote className="cmt__excerpt">{comment.anchor.excerpt}</blockquote>
      )}
      <p className="cmt__text">{comment.text}</p>
      {item.located?.exact === false && comment.anchor !== undefined ? (
        <p className="cmt__hint-line">
          The text this comment was made on is gone or changed, so its pin sits on the section.
        </p>
      ) : null}
      {failure === undefined ? null : <p role="alert">{failure}</p>}
      <div className="cmt__actions">
        {onRemove === undefined ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void onRemove().catch((error: unknown) =>
                setFailure(
                  error instanceof Error ? error.message : "The note could not be removed.",
                ),
              )
            }
          >
            Remove
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
