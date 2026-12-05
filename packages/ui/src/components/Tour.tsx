import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import "./tour.css";

export type TourPlacement = "top" | "bottom" | "left" | "right";

export interface TourStepView {
  /** Stable key of the step; a new id restarts the search for the highlighted element. */
  readonly id: string;
  readonly title: string;
  readonly body: ReactNode;
  /**
   * CSS selectors of the element to highlight, tried in order; the first one that is on screen
   * wins. Without a match (or without selectors) the step is a centred card over the dimmed app.
   */
  readonly target?: readonly string[];
  /** Preferred side of the highlighted element; the card flips when there is no room. */
  readonly placement?: TourPlacement;
}

export type TourCloseReason = "finished" | "skipped";

export interface TourProps {
  readonly steps: readonly TourStepView[];
  /** Zero-based index of the step on show. */
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: (reason: TourCloseReason) => void;
}

interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface TourPlace {
  readonly top: number;
  readonly left: number;
  /** The side of the highlighted element the card sits on; "center" has no arrow. */
  readonly side: TourPlacement | "center";
  /** Distance of the arrow tip from the card's top (left/right) or left (top/bottom) edge. */
  readonly arrow?: number;
}

/** Room kept between the card and the window edge, and between the card and the element. */
const MARGIN = 12;
const GAP = 14;
/** How far the spotlight reaches beyond the element it frames. */
const SPOT_PAD = 6;
/** The arrow stays clear of the card's corners. */
const ARROW_INSET = 22;
/** How long a step waits for its element (a page may still be loading) before it centres. */
const FIND_TIMEOUT_MS = 2500;
const POLL_MS = 120;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), Math.max(low, high));

const OPPOSITE: Record<TourPlacement, TourPlacement> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

/**
 * Places the card beside the highlighted element: on the preferred side when it fits, else the
 * opposite side, else a side edge; where nothing fits (an element as large as the window) the
 * card is centred over it. `insetTop` is the room a sticky bar takes at the top of the window.
 */
export function placePopover(
  target: Box | undefined,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: TourPlacement = "bottom",
  insetTop = 0,
): TourPlace {
  const center: TourPlace = {
    side: "center",
    top: Math.max(MARGIN, (viewport.height - card.height) / 2),
    left: Math.max(MARGIN, (viewport.width - card.width) / 2),
  };
  if (target === undefined) return center;
  const spot = {
    top: target.top - SPOT_PAD,
    left: target.left - SPOT_PAD,
    right: target.left + target.width + SPOT_PAD,
    bottom: target.top + target.height + SPOT_PAD,
  };
  const midX = (spot.left + spot.right) / 2;
  const midY = (spot.top + spot.bottom) / 2;
  const order: TourPlacement[] = [
    preferred,
    OPPOSITE[preferred],
    ...(preferred === "top" || preferred === "bottom"
      ? (["right", "left"] as const)
      : (["bottom", "top"] as const)),
  ];
  for (const side of order) {
    if (side === "bottom" && spot.bottom + GAP + card.height > viewport.height - MARGIN) continue;
    if (side === "top" && spot.top - GAP - card.height < MARGIN + insetTop) continue;
    if (side === "right" && spot.right + GAP + card.width > viewport.width - MARGIN) continue;
    if (side === "left" && spot.left - GAP - card.width < MARGIN) continue;
    if (side === "top" || side === "bottom") {
      const left = clamp(midX - card.width / 2, MARGIN, viewport.width - card.width - MARGIN);
      return {
        side,
        left,
        top: side === "bottom" ? spot.bottom + GAP : spot.top - GAP - card.height,
        arrow: clamp(midX - left, ARROW_INSET, card.width - ARROW_INSET),
      };
    }
    const top = clamp(
      midY - card.height / 2,
      MARGIN + insetTop,
      viewport.height - card.height - MARGIN,
    );
    return {
      side,
      top,
      left: side === "right" ? spot.right + GAP : spot.left - GAP - card.width,
      arrow: clamp(midY - top, ARROW_INSET, card.height - ARROW_INSET),
    };
  }
  return center;
}

interface Found {
  readonly stepId: string;
  readonly box: Box | undefined;
  /** The search is over: the element was found, or the wait ran out and the card centres. */
  readonly settled: boolean;
}

const sameBox = (a: Box | undefined, b: Box | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height);

/** Finds the step's element, scrolls it into view and follows it while the page moves. */
function useTargetBox(step: TourStepView): Found {
  const selectors = step.target;
  const [found, setFound] = useState<Found>({ stepId: step.id, box: undefined, settled: false });
  useEffect(() => {
    if (selectors === undefined || selectors.length === 0) return;
    let scrolled: Element | null = null;
    const started = Date.now();
    const locate = (): { element: Element; box: Box } | undefined => {
      for (const selector of selectors) {
        const element = document.querySelector(selector);
        if (element === null) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return {
            element,
            box: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
          };
        }
      }
      return undefined;
    };
    const update = () => {
      const hit = locate();
      if (hit !== undefined && hit.element !== scrolled) {
        scrolled = hit.element;
        // A sticky bar and a card both want the element in view; "center" keeps it clear of both.
        hit.element.scrollIntoView?.({ block: "center", inline: "nearest" });
      }
      const box = hit === undefined ? undefined : locate()?.box;
      const waiting = hit === undefined && Date.now() - started < FIND_TIMEOUT_MS;
      setFound((was) =>
        was.stepId === step.id && sameBox(was.box, box) && was.settled === !waiting
          ? was
          : { stepId: step.id, box, settled: !waiting },
      );
    };
    update();
    const timer = window.setInterval(update, POLL_MS);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [step.id, selectors]);
  // A step without an element has nothing to wait for; for the others the answer of the last
  // step is stale until the search of this one reports.
  if (selectors === undefined || selectors.length === 0) {
    return { stepId: step.id, box: undefined, settled: true };
  }
  return found.stepId === step.id ? found : { stepId: step.id, box: undefined, settled: false };
}

const FOCUSABLE = "button:not([disabled]), [href], input, select, textarea";

/**
 * A guided tour: the app dims, the element of the current step stays lit and a card beside it
 * explains it ("Step 2 of 8", Back and Next, Skip). Arrow keys step through, Escape skips; the
 * app behind cannot be clicked while the tour runs. The caller owns the step index and what a
 * close means (remembering that the tour was seen, for instance).
 */
export function Tour({ steps, index, onIndexChange, onClose }: TourProps) {
  const total = steps.length;
  const current = Math.min(Math.max(index, 0), total - 1);
  const step = steps[current];
  const titleId = useId();
  const bodyId = useId();
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<TourPlace | undefined>(undefined);
  const [windowSize, setWindowSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const placeholder: TourStepView = { id: "", title: "", body: null };
  const found = useTargetBox(step ?? placeholder);
  const last = current === total - 1;

  const next = useCallback(() => {
    if (current >= total - 1) onClose("finished");
    else onIndexChange(current + 1);
  }, [current, total, onClose, onIndexChange]);
  const back = useCallback(() => {
    if (current > 0) onIndexChange(current - 1);
  }, [current, onIndexChange]);

  // The element that had focus comes back to it when the tour ends.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose("skipped");
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        back();
      } else if (event.key === "Tab" && card.current !== null) {
        // Focus stays on the card: the app behind it is not reachable during the tour.
        const items = Array.from(card.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        const first = items[0];
        const final = items[items.length - 1];
        const active = document.activeElement;
        if (first === undefined || final === undefined) return;
        if (!card.current.contains(active)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && (active === first || active === card.current)) {
          event.preventDefault();
          final.focus();
        } else if (!event.shiftKey && active === final) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [next, back, onClose]);

  useEffect(() => {
    const onResize = () => setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Each step moves focus to its card, so a screen reader reads the new step.
  const stepId = step?.id;
  useEffect(() => {
    if (found.settled) card.current?.focus({ preventScroll: true });
  }, [stepId, found.settled]);

  const box = found.box;
  const preferred = step?.placement;
  useLayoutEffect(() => {
    const element = card.current;
    if (element === null || !found.settled) return;
    const inset = Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
    const spot = placePopover(
      box,
      { width: element.offsetWidth, height: element.offsetHeight },
      windowSize,
      preferred,
      inset,
    );
    setPlace((was) =>
      was !== undefined &&
      was.top === spot.top &&
      was.left === spot.left &&
      was.side === spot.side &&
      was.arrow === spot.arrow
        ? was
        : spot,
    );
  }, [box, found.settled, windowSize, preferred, stepId]);

  if (step === undefined) return null;
  const ready = found.settled && place !== undefined;
  const spotlight =
    box === undefined
      ? undefined
      : {
          top: box.top - SPOT_PAD,
          left: box.left - SPOT_PAD,
          width: box.width + 2 * SPOT_PAD,
          height: box.height + 2 * SPOT_PAD,
        };

  return createPortal(
    <div className="ef-tour" data-testid="tour">
      <div className="ef-tour__shield" />
      {spotlight === undefined ? (
        <div className="ef-tour__dim" />
      ) : (
        <div className="ef-tour__spot" style={spotlight} />
      )}
      <div
        ref={card}
        className={`ef-tour__card${place !== undefined ? ` ef-tour__card--${place.side}` : ""}`}
        style={{
          top: place?.top ?? 0,
          left: place?.left ?? 0,
          visibility: ready ? "visible" : "hidden",
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
      >
        {place?.arrow !== undefined && place.side !== "center" ? (
          <span
            className="ef-tour__arrow"
            aria-hidden="true"
            style={
              place.side === "top" || place.side === "bottom"
                ? { left: place.arrow }
                : { top: place.arrow }
            }
          />
        ) : null}
        <p className="ef-tour__kicker">
          Step {current + 1} of {total}
        </p>
        <h2 id={titleId} className="ef-tour__title">
          {step.title}
        </h2>
        <div id={bodyId} className="ef-tour__body">
          {step.body}
        </div>
        <ol className="ef-tour__progress" aria-hidden="true">
          {steps.map((entry, position) => (
            <li
              key={entry.id}
              className={
                position < current
                  ? "ef-tour__tick ef-tour__tick--done"
                  : position === current
                    ? "ef-tour__tick ef-tour__tick--now"
                    : "ef-tour__tick"
              }
            />
          ))}
        </ol>
        <div className="ef-tour__footer">
          {last ? (
            <span />
          ) : (
            <button type="button" className="ef-tour__skip" onClick={() => onClose("skipped")}>
              Skip tour
            </button>
          )}
          <div className="ef-tour__nav">
            <Button
              size="sm"
              variant="ghost"
              onClick={back}
              disabled={current === 0}
              aria-label="Previous step"
            >
              ‹ Back
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={next}
              aria-label={last ? "Finish tour" : "Next step"}
            >
              {last ? "Finish" : "Next ›"}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
