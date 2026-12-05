import type { GuideCommentAnchor } from "@astrolabe/contracts/guide";

/*
 * Element comments: how a click in the guide becomes "this exact element of this section".
 *
 * The guide page marks its parts with attributes instead of the comment code knowing the page:
 *  - `data-comment-section="S9.mechanics"` (+ `data-comment-label`) on a container that Claude can
 *    redo as one task (a prose section, a stage text, a gear slot, the tree, ...);
 *  - `data-comment-anchor="gem:Spark"` (+ `data-comment-label="Gem: Spark"`) on a small element that
 *    is worth its own comment (an entity name, a gear slot, a modifier line).
 * Any text block (paragraph, list item, heading, table cell) inside a section is a target too, so
 * every line of the guide can be commented on without marking it.
 *
 * An anchor id says where the element is (`<section>|<kind>#<index>~<text hash>`), so the app finds
 * the element again after a reload; when the text was rewritten the pin falls back to its section.
 */

export const SECTION_ATTR = "data-comment-section";
export const ANCHOR_ATTR = "data-comment-anchor";
export const LABEL_ATTR = "data-comment-label";

/** Props that mark a container as one commentable section. */
export function commentSection(key: string, label: string): Record<string, string> {
  return { [SECTION_ATTR]: key, [LABEL_ATTR]: label };
}

/** Props that mark a small element (an entity, a slot, a modifier) as its own comment target. */
export function commentAnchor(kind: string, label: string): Record<string, string> {
  return { [ANCHOR_ATTR]: kind, [LABEL_ATTR]: label };
}

/** Text blocks that are comment targets without being marked. */
const BLOCKS = "p, li, h2, h3, h4, h5, dt, dd, td, th, blockquote, figcaption";
/** Things a click is meant to operate; they are never a target unless marked. */
const INTERACTIVE =
  'button, a[href], input, select, textarea, summary, [role="tab"], [role="button"], [role="switch"]';
/** The comment UI itself and the floating cards: never a target. */
const IGNORED = "[data-comment-ui], .ef-hovercard__card, [data-find-skip]";
const CANDIDATES = `${BLOCKS}, [${ANCHOR_ATTR}]`;

/** Names for parts of the guide that are text blocks of a known kind, instead of "Text in …". */
const KNOWN_PARTS: readonly (readonly [string, string])[] = [
  [".ef-item__mod", "Modifier"],
  [".craft-step", "Crafting step"],
];

/** Anchors of things that are drawn, not elements (a tree node): they are pinned on their section. */
const VIRTUAL = "virtual:";

const MAX_KIND = 120;
const MAX_EXCERPT = 300;

/** The element, the section it belongs to and what to store on the comment. */
export interface CommentTarget {
  readonly element: HTMLElement;
  /** Section key the comment is routed by (the nearest section the guide can change). */
  readonly section: string;
  readonly sectionLabel: string;
  /** Absent: the comment is about the whole section. */
  readonly anchor?: GuideCommentAnchor;
}

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Short stable hash of a text (FNV-1a), so a changed text is a different anchor. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (const ch of squash(text).toLowerCase()) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const kindOf = (el: Element): string =>
  (el.getAttribute(ANCHOR_ATTR) ?? el.tagName.toLowerCase()).slice(0, MAX_KIND);

const isExplicit = (el: Element): boolean => el.hasAttribute(ANCHOR_ATTR);

/** The section container an element belongs to, whatever the section list says. */
const ownerOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>(`[${SECTION_ATTR}]`);

/** The candidates owned by `owner` (not by a section nested in it), in document order. */
function ownedCandidates(owner: HTMLElement): HTMLElement[] {
  return [...owner.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (el) => ownerOf(el) === owner && el.closest(IGNORED) === null,
  );
}

function idOf(owner: HTMLElement, element: HTMLElement, siblings: readonly HTMLElement[]): string {
  const key = owner.getAttribute(SECTION_ATTR) ?? "";
  const kind = kindOf(element);
  const same = siblings.filter((el) => kindOf(el) === kind);
  const index = same.indexOf(element);
  // A marked element is told apart by its kind and place; a text block also by its text.
  return `${key}|${kind}#${String(index)}${isExplicit(element) ? "" : `~${textHash(element.textContent)}`}`;
}

/**
 * What a pointer is over, as a comment target. `accept` says which section keys the guide can
 * change; the nearest accepted section above the element is the one the comment is routed to.
 * Interactive controls (buttons, links, tabs) are not targets, so the guide stays usable while the
 * comment tool is on, unless the control is marked as an anchor on purpose.
 */
export function resolveTarget(
  node: EventTarget | null,
  root: HTMLElement,
  accept: (sectionKey: string) => boolean,
): CommentTarget | undefined {
  if (!(node instanceof Element) || !root.contains(node) || node.closest(IGNORED) !== null) {
    return undefined;
  }
  const marked = node.closest<HTMLElement>(`[${ANCHOR_ATTR}]`);
  let element: HTMLElement | null = null;
  if (marked !== null && root.contains(marked)) {
    element = marked;
  } else if (node instanceof HTMLCanvasElement) {
    element = node;
  } else if (node.closest(INTERACTIVE) === null) {
    const block = node.closest<HTMLElement>(BLOCKS);
    element = block !== null && root.contains(block) ? block : ownerOf(node);
  }
  if (element === null || !root.contains(element)) return undefined;
  const owner = ownerOf(element);
  if (owner === null) return undefined;
  // The comment goes to the nearest part Claude can redo.
  let routed: HTMLElement | null = owner;
  while (routed !== null && !accept(routed.getAttribute(SECTION_ATTR) ?? "")) {
    routed = routed.parentElement === null ? null : ownerOf(routed.parentElement);
  }
  if (routed === null) return undefined;
  const section = routed.getAttribute(SECTION_ATTR) ?? "";
  const sectionLabel = routed.getAttribute(LABEL_ATTR) ?? section;
  // The passive tree is a canvas: the node under the pointer is the one its hover card names.
  const drawnNode = treeNodeOf(element, owner);
  if (drawnNode !== undefined) {
    return {
      element,
      section,
      sectionLabel,
      anchor: {
        id: `${owner.getAttribute(SECTION_ATTR) ?? ""}|${VIRTUAL}passive:${drawnNode.name}`.slice(
          0,
          240,
        ),
        label: `Passive: ${drawnNode.name}`.slice(0, 160),
        ...(drawnNode.stats === "" ? {} : { excerpt: drawnNode.stats.slice(0, MAX_EXCERPT) }),
      },
    };
  }
  if (element === owner) return { element, section, sectionLabel };
  const text = squash(element.textContent);
  const explicit = element.getAttribute(LABEL_ATTR);
  const where = owner.getAttribute(LABEL_ATTR) ?? sectionLabel;
  const label = isExplicit(element)
    ? (explicit ?? kindOf(element))
    : /^H[2-5]$/.test(element.tagName)
      ? `Heading in ${where}`
      : `${KNOWN_PARTS.find(([selector]) => element.matches(selector))?.[1] ?? "Text"} in ${where}`;
  const anchor: GuideCommentAnchor = {
    id: idOf(owner, element, ownedCandidates(owner)),
    label: label.slice(0, 160),
    ...(text === "" ? {} : { excerpt: text.slice(0, MAX_EXCERPT) }),
  };
  return { element, section, sectionLabel, anchor };
}

/** The tree node whose card is open, when the element is the tree's canvas. */
function treeNodeOf(
  element: HTMLElement,
  owner: HTMLElement,
): { name: string; stats: string } | undefined {
  if (element.tagName !== "CANVAS") return undefined;
  const card = owner.querySelector(".ef-tree-card");
  const name = squash(card?.querySelector(".ef-tree-card__name")?.textContent ?? "");
  if (card === null || name === "") return undefined;
  return {
    name,
    stats: [...card.querySelectorAll(".ef-tree-card__stats li")]
      .map((li) => squash(li.textContent))
      .join("; "),
  };
}

/** Where a comment sits now: the element it was made on, or its section when that is gone. */
export interface Located {
  readonly element: HTMLElement;
  /** False when the element could not be found again (the text changed): the pin sits on the section. */
  readonly exact: boolean;
}

const visible = (el: HTMLElement): boolean => el.getClientRects().length > 0;

/** Finds the element of a comment in `root`, or its section container, or nothing (not shown now). */
export function locate(
  root: HTMLElement,
  section: string,
  anchor: GuideCommentAnchor | undefined,
): Located | undefined {
  const containers = (key: string): HTMLElement[] =>
    [...root.querySelectorAll<HTMLElement>(`[${SECTION_ATTR}]`)].filter(
      (el) => el.getAttribute(SECTION_ATTR) === key && visible(el),
    );
  if (anchor !== undefined) {
    const ownerKey = anchor.id.split("|", 1)[0] ?? "";
    const drawn = anchor.id.slice(ownerKey.length + 1).startsWith(VIRTUAL);
    for (const owner of containers(ownerKey)) {
      if (drawn) return { element: owner, exact: true };
      const siblings = ownedCandidates(owner);
      const found = siblings.find((el) => idOf(owner, el, siblings) === anchor.id);
      if (found !== undefined && visible(found)) return { element: found, exact: true };
    }
  }
  const container = containers(section)[0];
  return container === undefined ? undefined : { element: container, exact: anchor === undefined };
}
