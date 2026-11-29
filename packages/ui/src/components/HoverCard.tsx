import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./hover-card.css";

/** Delay before a card opens, so moving the pointer across a paragraph does not flash cards. */
const OPEN_DELAY_MS = 140;
/** Delay before it closes, so moving from one name to the next does not flicker. */
const CLOSE_DELAY_MS = 80;

export interface HoverCardProps {
  /** The card shown while the reader points at (or focuses) the trigger. */
  readonly card: ReactNode;
  /** The trigger: usually the entity's name in running text. */
  readonly children: ReactNode;
  readonly className?: string;
}

interface Place {
  readonly top: number;
  readonly left: number;
}

/**
 * Places the card below the trigger, or above when there is more room there, and keeps it inside
 * the window. The space a sticky app bar takes at the top comes from the card's computed
 * `scroll-margin-top` (`--ef-hovercard-inset-top`), so the app decides it and the card never
 * opens underneath the bar.
 */
export function placeCard(
  trigger: { top: number; bottom: number; left: number; width: number },
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  insetTop: number,
  gap: number,
): Place {
  const below = viewport.height - trigger.bottom - gap;
  const above = trigger.top - gap - insetTop;
  const fitsBelow = card.height <= below;
  const top =
    fitsBelow || below >= above
      ? Math.min(trigger.bottom + gap, Math.max(insetTop, viewport.height - card.height - gap))
      : Math.max(insetTop, trigger.top - gap - card.height);
  const centred = trigger.left + trigger.width / 2 - card.width / 2;
  const left = Math.min(Math.max(gap, centred), Math.max(gap, viewport.width - card.width - gap));
  return { top, left };
}

/**
 * An inline trigger with a card that opens on hover, on keyboard focus and on tap, like the item
 * and gem tooltips of community guides. The card is drawn in a layer above the page (portal), so
 * columns and panels with hidden overflow do not cut it off. Escape and scrolling close it.
 * The card only shows text and takes no pointer events, so it closes as soon as the pointer
 * leaves the name; it never covers what the reader moves to next.
 */
export function HoverCard({ card, children, className }: HoverCardProps) {
  const id = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tapping = useRef(false);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);

  const schedule = useCallback((next: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => {
        setOpen(next);
        if (!next) setPlace(null);
      },
      next ? OPEN_DELAY_MS : CLOSE_DELAY_MS,
    );
  }, []);
  const close = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
    setPlace(null);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  // Measures the card where it is and places it; again whenever its size changes (an image that
  // loads after opening makes it taller), so it never runs over the edge of the window.
  const measure = useCallback(() => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    const panel = cardRef.current;
    if (trigger === undefined || panel === null) return;
    const rect = panel.getBoundingClientRect();
    const style = getComputedStyle(panel);
    setPlace(
      placeCard(
        trigger,
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        parseFloat(style.scrollMarginTop) || 0,
        parseFloat(style.scrollMarginBottom) || 0,
      ),
    );
  }, []);

  useLayoutEffect(() => {
    if (open && place === null) measure();
  }, [open, place, measure]);

  useEffect(() => {
    const panel = cardRef.current;
    if (!open || panel === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // With the name focused the card is the innermost layer: Escape closes it and nothing
      // around it. Opened by the mouse, Escape still closes it but stays with whoever has focus.
      if (document.activeElement === triggerRef.current) e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  return (
    <>
      <span
        ref={triggerRef}
        className={["ef-hovercard", open ? "ef-hovercard--open" : "", className]
          .filter(Boolean)
          .join(" ")}
        tabIndex={0}
        aria-describedby={open ? id : undefined}
        // Hover is a mouse thing: touch and pen get the emulated enter/leave and focus events
        // of a tap too, which would reopen a card the tap just closed. They toggle on tap only.
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") schedule(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") schedule(false);
        }}
        onPointerDown={(e) => {
          tapping.current = e.pointerType !== "mouse";
        }}
        onFocus={() => {
          if (!tapping.current) schedule(true);
        }}
        onBlur={() => {
          tapping.current = false;
          close();
        }}
        onPointerUp={(e) => {
          if (e.pointerType === "mouse") return;
          if (open) close();
          else {
            clearTimeout(timer.current);
            setOpen(true);
          }
        }}
      >
        {children}
      </span>
      {open
        ? createPortal(
            <div
              ref={cardRef}
              id={id}
              role="tooltip"
              className="ef-hovercard__card"
              style={
                place === null
                  ? { visibility: "hidden", top: 0, left: 0 }
                  : { top: place.top, left: place.left }
              }
            >
              {card}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
