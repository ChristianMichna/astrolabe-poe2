/*
 * Find text on the guide page (Ctrl+F). Works on what is in the page: the text nodes below a
 * root, case-insensitive, across inline elements (a name inside a sentence) but never across
 * blocks. The browser has no find of its own in the desktop app.
 */

const BLOCKS =
  "p,li,h1,h2,h3,h4,h5,h6,td,th,dt,dd,summary,figcaption,blockquote,pre,div,section,article,header,footer,label";
/** Not part of the guide's text: hidden parts, pop-up cards (they repeat what the page says) and the search itself. */
const SKIPPED =
  "script,style,[hidden],[aria-hidden='true'],[role='tooltip'],[role='dialog'],[data-find-skip]";

export const MIN_QUERY_LENGTH = 2;

interface Piece {
  readonly node: Text;
  /** Offset of the node's first character in the joined text. */
  readonly start: number;
}

/** Ranges of every match below `root` in reading order, at most `limit`. */
export function findMatches(root: Element, query: string, limit: number): Range[] {
  const needle = normalise(query);
  if (needle.length < MIN_QUERY_LENGTH) return [];
  const pieces: Piece[] = [];
  let joined = "";
  let lastBlock: Element | null = null;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(SKIPPED) === null && (node.nodeValue ?? "") !== ""
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT,
  });
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text;
    const block = text.parentElement?.closest(BLOCKS) ?? null;
    // A line break keeps a match from running from one paragraph into the next.
    if (pieces.length > 0 && block !== lastBlock) joined += "\n";
    lastBlock = block;
    pieces.push({ node: text, start: joined.length });
    joined += text.data;
  }
  // Only the query is trimmed: trimming the page text would shift every offset.
  const haystack = joined.toLowerCase();
  // Lower-casing can change the length of rare characters; then the offsets would be wrong.
  if (haystack.length !== joined.length) return [];
  const ranges: Range[] = [];
  for (let at = haystack.indexOf(needle); at !== -1 && ranges.length < limit;) {
    const range = root.ownerDocument.createRange();
    const from = pieceAt(pieces, at);
    const to = pieceAt(pieces, at + needle.length - 1);
    if (from !== undefined && to !== undefined) {
      range.setStart(from.node, at - from.start);
      range.setEnd(to.node, at + needle.length - to.start);
      ranges.push(range);
    }
    at = haystack.indexOf(needle, at + needle.length);
  }
  return ranges;
}

/** How often `query` occurs in `text` (both compared without case); 0 for a query that is too short. */
export function countOccurrences(text: string, query: string): number {
  const needle = normalise(query);
  if (needle.length < MIN_QUERY_LENGTH) return 0;
  const haystack = text.toLowerCase();
  let count = 0;
  for (
    let at = haystack.indexOf(needle);
    at !== -1;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    count += 1;
  }
  return count;
}

function normalise(text: string): string {
  return text.toLowerCase().trim();
}

/** The piece whose text holds position `at` (the last one that starts at or before it). */
function pieceAt(pieces: readonly Piece[], at: number): Piece | undefined {
  let low = 0;
  let high = pieces.length - 1;
  let found: Piece | undefined;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const piece = pieces[mid];
    if (piece === undefined) return undefined;
    if (piece.start <= at) {
      found = piece;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** Whether the match is still in the page (a stage change removes the nodes of the old stage). */
export function isLive(range: Range): boolean {
  return range.startContainer.isConnected && range.endContainer.isConnected;
}

/** Opens the folds around a match and scrolls it to the middle of the window. */
export function revealRange(range: Range): void {
  const element = range.startContainer.parentElement;
  if (element === null) return;
  for (
    let fold = element.closest("details");
    fold !== null;
    fold = fold.parentElement?.closest("details") ?? null
  ) {
    fold.open = true;
  }
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
}

const ALL = "guide-find";
const CURRENT = "guide-find-current";

/** Marks the matches in the page (CSS Custom Highlight API); the current one stands out. */
export function paintMatches(ranges: readonly Range[], current: number): void {
  if (typeof Highlight === "undefined" || typeof CSS === "undefined" || !("highlights" in CSS))
    return;
  clearMatches();
  if (ranges.length === 0) return;
  CSS.highlights.set(ALL, new Highlight(...ranges));
  const now = ranges[current];
  if (now !== undefined) CSS.highlights.set(CURRENT, new Highlight(now));
}

export function clearMatches(): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(CURRENT);
}
