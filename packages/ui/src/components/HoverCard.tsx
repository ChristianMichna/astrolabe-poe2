import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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

/**
 * An open card and the cards opened from inside it. A pinned card stays open while a click lands
 * in itself or in one of its sub-cards; Escape closes the innermost card first.
 */
interface Layer {
  readonly children: Set<Layer>;
  contains(target: Node): boolean;
  element(): HTMLElement | null;
  /** Places the card again; a card calls it on its sub-cards each time it moves itself. */
  reposition(): void;
}

/** What Tab can reach inside a pinned card (its close button and the names in it). */
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

const LayerContext = createContext<Layer | null>(null);

interface Place {
  readonly top: number;
  readonly left: number;
}

/**
 * Places a sub-card next to the card it was opened from: to its right, else to its left, level
 * with the trigger; where neither side has room, like a top-level card. The parent card stays
 * readable that way.
 */
export function placeBeside(
  trigger: { top: number; bottom: number; left: number; width: number },
  parent: { left: number; right: number },
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  insetTop: number,
  gap: number,
): Place {
  const top = Math.min(
    Math.max(insetTop, trigger.top - gap),
    Math.max(insetTop, viewport.height - card.height - gap),
  );
  if (parent.right + gap + card.width <= viewport.width - gap)
    return { top, left: parent.right + gap };
  if (parent.left - gap - card.width >= gap) return { top, left: parent.left - gap - card.width };
  return placeCard(trigger, card, viewport, insetTop, gap);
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
 * An inline trigger with a card, like the item and gem tooltips of community guides. Pointing at
 * the name (or focusing it) shows the card for as long as the pointer stays; a click or tap, or
 * Enter on the focused name, pins it. A pinned card stays until its close button, Escape or a
 * click outside it, and names inside it open their own cards next to it (sub-cards), so a reader
 * can look up a node or a mechanic without losing the first card.
 *
 * The card is drawn in a layer above the page (portal), so columns and panels with hidden
 * overflow do not cut it off. A card that is only shown takes no pointer events and closes when
 * the pointer leaves the name; it never covers what the reader moves to next.
 */
export function HoverCard({ card, children, className }: HoverCardProps) {
  const id = useId();
  const triggerId = useId();
  const parent = useContext(LayerContext);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tapping = useRef(false);
  const focusOnPin = useRef(false);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const measureRef = useRef<() => void>(() => undefined);
  const [layer] = useState<Layer>(() => {
    const self: Layer = {
      children: new Set(),
      element: () => cardRef.current,
      reposition: () => measureRef.current(),
      contains: (target) =>
        (cardRef.current?.contains(target) ?? false) ||
        [...self.children].some((c) => c.contains(target)),
    };
    return self;
  });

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
    focusOnPin.current = false;
    setOpen(false);
    setPinned(false);
    setPlace(null);
  }, []);
  const togglePin = useCallback(
    (fromKeyboard: boolean) => {
      if (pinned) {
        close();
        return;
      }
      clearTimeout(timer.current);
      focusOnPin.current = fromKeyboard;
      setOpen(true);
      setPinned(true);
    },
    [pinned, close],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  // An open card is a layer of the card it was opened from, so clicks there keep both open.
  useEffect(() => {
    if (!open || parent === null) return;
    parent.children.add(layer);
    return () => {
      parent.children.delete(layer);
    };
  }, [open, parent, layer]);

  // Measures the card where it is and places it; again whenever its size changes (an image that
  // loads after opening makes it taller), so it never runs over the edge of the window.
  const measure = useCallback(() => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    const panel = cardRef.current;
    if (trigger === undefined || panel === null) return;
    const rect = panel.getBoundingClientRect();
    const style = getComputedStyle(panel);
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const insetTop = parseFloat(style.scrollMarginTop) || 0;
    const gap = parseFloat(style.scrollMarginBottom) || 0;
    const parentCard = parent?.element()?.getBoundingClientRect();
    setPlace(
      parentCard === undefined
        ? placeCard(trigger, rect, viewport, insetTop, gap)
        : placeBeside(trigger, parentCard, rect, viewport, insetTop, gap),
    );
  }, [parent]);
  useLayoutEffect(() => {
    measureRef.current = measure;
  }, [measure]);

  useLayoutEffect(() => {
    if (open && place === null) measure();
  }, [open, place, measure]);

  // Sub-cards sit next to this card: once it has moved (scroll, a resize, an image that loaded),
  // they are placed again against where it is now, not where it was.
  useLayoutEffect(() => {
    if (place === null) return;
    for (const child of layer.children) child.reposition();
  }, [place, layer]);

  useEffect(() => {
    const panel = cardRef.current;
    if (!open || panel === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, measure]);

  // A card pinned from the keyboard takes the focus, so its own names can be reached with Tab.
  useEffect(() => {
    if (pinned && place !== null && focusOnPin.current) {
      focusOnPin.current = false;
      closeRef.current?.focus();
    }
  }, [pinned, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // The innermost open card answers first; its parents wait for their own Escape.
      if (e.key !== "Escape" || layer.children.size > 0) return;
      const focusInside =
        document.activeElement === triggerRef.current ||
        (document.activeElement !== null && layer.contains(document.activeElement));
      // With the name or the card focused the card is the innermost layer: Escape closes it and
      // nothing around it. Opened by the mouse, Escape still closes it but stays with the focus.
      if (focusInside) e.stopPropagation();
      if (focusInside && document.activeElement !== triggerRef.current) {
        triggerRef.current?.focus();
      }
      close();
    };
    // A shown card goes with scrolling and resizing; a pinned one follows its name. A sub-card
    // waits for its parent card, which places it again once the parent itself has moved.
    const onMove = () => {
      if (!pinned) close();
      else if (parent === null) measure();
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || layer.contains(target)) return;
      close();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("scroll", onMove, { capture: true, passive: true });
    window.addEventListener("resize", onMove);
    if (pinned) document.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("scroll", onMove, { capture: true });
      window.removeEventListener("resize", onMove);
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [open, pinned, close, measure, layer, parent]);

  // The pinned card lives at the end of the page (portal): Tab past its last name, or Shift+Tab
  // before its close button, goes back to the name it was opened from, so the reader goes on
  // reading where they were.
  const onCardKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || cardRef.current === null) return;
    const focusable = [...cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const atEdge = e.shiftKey ? document.activeElement === first : document.activeElement === last;
    if (!atEdge) return;
    e.preventDefault();
    triggerRef.current?.focus();
  };

  return (
    <>
      <span
        ref={triggerRef}
        id={triggerId}
        className={[
          "ef-hovercard",
          open ? "ef-hovercard--open" : "",
          pinned ? "ef-hovercard--pinned" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        // A name in running text that opens a card on click: a button for assistive technology,
        // but a span, so it wraps with the line like the text around it.
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-expanded={pinned}
        aria-controls={pinned ? id : undefined}
        aria-describedby={open && !pinned ? id : undefined}
        // Hover is a mouse thing: touch and pen get the emulated enter/leave and focus events
        // of a tap too, which would reopen a card the tap just closed. They pin on tap only.
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" && !pinned) schedule(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" && !pinned) schedule(false);
        }}
        onPointerDown={(e) => {
          tapping.current = e.pointerType !== "mouse";
        }}
        onFocus={() => {
          if (!tapping.current && !pinned) schedule(true);
        }}
        onBlur={() => {
          tapping.current = false;
          if (!pinned) close();
        }}
        onClick={(e) => {
          e.preventDefault();
          togglePin(false);
        }}
        onKeyDown={(e: ReactKeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          togglePin(true);
        }}
      >
        {children}
      </span>
      {open
        ? createPortal(
            <div
              ref={cardRef}
              id={id}
              role={pinned ? "dialog" : "tooltip"}
              aria-labelledby={pinned ? triggerId : undefined}
              // A card that is only shown cannot be used: names in it are not reachable by Tab.
              inert={!pinned}
              onKeyDown={pinned ? onCardKeyDown : undefined}
              className={
                pinned ? "ef-hovercard__card ef-hovercard__card--pinned" : "ef-hovercard__card"
              }
              style={
                place === null
                  ? { visibility: "hidden", top: 0, left: 0 }
                  : { top: place.top, left: place.left }
              }
            >
              {/* First in the card, so Tab from it walks the card's names in reading order. */}
              {pinned ? (
                <button
                  ref={closeRef}
                  type="button"
                  className="ef-hovercard__close"
                  aria-label="Close"
                  onClick={() => {
                    close();
                    triggerRef.current?.focus();
                  }}
                >
                  <span aria-hidden="true">×</span>
                </button>
              ) : null}
              <LayerContext.Provider value={layer}>{card}</LayerContext.Provider>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
