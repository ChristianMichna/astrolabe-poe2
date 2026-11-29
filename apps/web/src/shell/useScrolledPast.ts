import { useEffect, useState } from "react";

/*
 * Whether the page is scrolled away from its top, for the app bar that slims down while the reader
 * is further down. Two thresholds (hysteresis) keep it from flickering at the edge; the bar keeps
 * its place in the layout, so slimming never moves the content and cannot feed back into scrolling.
 */

/** Slim the bar once the page is scrolled past this many CSS pixels … */
export const CONDENSE_AFTER_PX = 96;
/** … and restore it only once it is back above this many. */
export const EXPAND_BEFORE_PX = 24;

export function nextScrolled(previous: boolean, scrollY: number): boolean {
  if (previous) return scrollY > EXPAND_BEFORE_PX;
  return scrollY > CONDENSE_AFTER_PX;
}

export function useScrolledPast(): boolean {
  const [scrolled, setScrolled] = useState(() =>
    typeof window === "undefined" ? false : nextScrolled(false, window.scrollY),
  );
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setScrolled((previous) => nextScrolled(previous, window.scrollY));
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, []);
  return scrolled;
}
