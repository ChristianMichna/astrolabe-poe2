import { useEffect, useId, useRef, useState } from "react";
import type { NavGroup, RouteId } from "./route";

/**
 * A drop-down of the top bar: one button that opens a short list of related pages. It closes on
 * a choice, on Escape (focus returns to the button), on a click elsewhere and when focus leaves.
 */
export function NavMenu({ group, route }: { group: NavGroup; route: RouteId }) {
  // The list is open for the page it was opened on, so going to another page (by link or back
  // button) closes it without further bookkeeping.
  const [openOn, setOpenOn] = useState<RouteId | undefined>(undefined);
  const open = openOn === route;
  const setOpen = (next: boolean | ((was: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    setOpenOn(value ? route : undefined);
  };
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = group.items.some((item) => item.id === route);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node))
        setOpenOn(undefined);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  return (
    <div
      ref={root}
      className="nav-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          button.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="nav__link nav-menu__button"
        data-tour={`nav-${group.group}`}
        aria-expanded={open}
        aria-controls={listId}
        aria-current={current ? "true" : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        {group.label}
        <span className="nav-menu__caret" aria-hidden="true" />
      </button>
      <ul id={listId} className="nav-menu__list" hidden={!open}>
        {group.items.map((item) => (
          <li key={item.id}>
            <a
              className="nav-menu__item"
              href={item.href}
              aria-current={item.id === route ? "page" : undefined}
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
