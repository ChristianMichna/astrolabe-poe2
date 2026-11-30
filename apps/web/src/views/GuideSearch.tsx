import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "@astrolabe/ui";
import { getDesktopBridge } from "../desktop/bridge";
import {
  clearMatches,
  countOccurrences,
  findMatches,
  MIN_QUERY_LENGTH,
  isLive,
  paintMatches,
  revealRange,
} from "../guide/find";

/** At most this many matches are marked and counted ("500+" is shown); nobody steps through more. */
const MATCH_LIMIT = 500;

export interface SearchableStage {
  readonly key: string;
  readonly label: string;
  /** All text of the stage (see `stageSearchText`). */
  readonly text: string;
}

/**
 * Find in the guide: Ctrl+F (and Ctrl+K) opens it, Enter steps through the matches, Esc closes.
 * It marks matches in what the page shows and lists the other stages that mention the word, since
 * only the chosen stage is on the page.
 */
export function GuideSearch({
  rootRef,
  stages,
  stageKey,
  onPickStage,
}: {
  rootRef: RefObject<HTMLElement | null>;
  stages: readonly SearchableStage[];
  stageKey: string;
  onPickStage: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);
  const returnFocus = useRef<Element | null>(null);
  // Jump to the first match after typing or after choosing another stage, not after other renders.
  const jump = useRef(false);

  const show = useCallback((at: number) => {
    const range = ranges.current[at];
    paintMatches(ranges.current, at);
    if (range !== undefined) revealRange(range);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      // The desktop app has no find of its own; in a browser Ctrl+F stays the browser's.
      const find = event.key.toLowerCase() === "f" && getDesktopBridge() !== undefined;
      if (mod && !event.altKey && (find || event.key.toLowerCase() === "k")) {
        event.preventDefault();
        if (!open) returnFocus.current = document.activeElement;
        setOpen(true);
        input.current?.focus();
        input.current?.select();
      } else if (event.key === "Escape" && open && !event.defaultPrevented) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (open) input.current?.focus();
    else {
      clearMatches();
      if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus();
      returnFocus.current = null;
    }
  }, [open]);

  // Look again when the words or the stage on the page change.
  useEffect(() => {
    const root = rootRef.current;
    if (!open || root === null) return;
    ranges.current = findMatches(root, query, MATCH_LIMIT);
    setCount(ranges.current.length);
    setIndex(0);
    if (jump.current) show(0);
    else paintMatches(ranges.current, 0);
    jump.current = false;
  }, [open, query, stageKey, rootRef, show]);

  useEffect(() => clearMatches, []);

  const step = (by: number) => {
    const root = rootRef.current;
    // The page changed under the matches (other stage, content that loaded): look again first.
    if (root !== null && ranges.current.some((r) => !isLive(r))) {
      ranges.current = findMatches(root, query, MATCH_LIMIT);
      setCount(ranges.current.length);
      setIndex(0);
      show(0);
      return;
    }
    if (ranges.current.length === 0) return;
    const next = (index + by + ranges.current.length) % ranges.current.length;
    setIndex(next);
    show(next);
  };

  const elsewhere = useMemo(
    () =>
      query.trim().length < MIN_QUERY_LENGTH
        ? []
        : stages
            .filter((s) => s.key !== stageKey)
            .map((s) => ({ key: s.key, label: s.label, hits: countOccurrences(s.text, query) }))
            .filter((s) => s.hits > 0),
    [stages, stageKey, query],
  );

  if (!open) return null;
  const searching = query.trim().length >= MIN_QUERY_LENGTH;
  return (
    <div className="guide-search" role="search" aria-label="Find in guide" data-find-skip>
      <div className="guide-search__row">
        <input
          ref={input}
          className="guide-search__input"
          type="search"
          value={query}
          placeholder="Find in guide"
          aria-label="Find in guide"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            jump.current = true;
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <span className="guide-search__count" aria-live="polite">
          {!searching
            ? ""
            : count === 0
              ? "No matches"
              : `${index + 1} / ${count >= MATCH_LIMIT ? `${MATCH_LIMIT}+` : count}`}
        </span>
        <Button variant="ghost" size="sm" aria-label="Previous match" onClick={() => step(-1)}>
          ↑
        </Button>
        <Button variant="ghost" size="sm" aria-label="Next match" onClick={() => step(1)}>
          ↓
        </Button>
        <Button variant="ghost" size="sm" aria-label="Close search" onClick={() => setOpen(false)}>
          ×
        </Button>
      </div>
      {elsewhere.length === 0 ? null : (
        <div className="guide-search__stages">
          <span>Also in</span>
          {elsewhere.map((s) => (
            <button
              key={s.key}
              type="button"
              className="guide-search__stage"
              onClick={() => {
                jump.current = true;
                onPickStage(s.key);
              }}
            >
              {s.label} ({s.hits})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
