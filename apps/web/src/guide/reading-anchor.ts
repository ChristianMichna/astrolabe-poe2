/*
 * Keeps the reader's place when a choice changes what is above it (F-11): the stage picker swaps
 * the stage text, the gear budget and the tree at once, and their heights differ, so the section
 * being read would jump. Before the change the section at the reader's eye line is noted with its
 * distance from the top of the window; after it the page scrolls by however far it moved.
 */

/** Where the reader's eye is: this share of the window height from its top. */
export const EYE_LINE = 0.3;

export interface ReadingAnchor {
  readonly element: Element;
  readonly top: number;
}

/** The last of `sections` under `root` that starts above the eye line, or null. */
export function readingAnchor(
  root: Element | null,
  selector = ".guide-section",
  eyeLine: number = window.innerHeight * EYE_LINE,
): ReadingAnchor | null {
  if (root === null) return null;
  let found: ReadingAnchor | null = null;
  for (const element of root.querySelectorAll(selector)) {
    const top = element.getBoundingClientRect().top;
    if (top > eyeLine) break;
    found = { element, top };
  }
  return found;
}

/** Scrolls the window so the anchor is where it was; returns the distance scrolled. */
export function restoreAnchor(anchor: ReadingAnchor | null): number {
  if (anchor === null || !anchor.element.isConnected) return 0;
  const moved = Math.round(anchor.element.getBoundingClientRect().top - anchor.top);
  if (moved !== 0) window.scrollBy(0, moved);
  return moved;
}
