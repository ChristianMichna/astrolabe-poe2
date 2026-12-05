// Allocating and refunding passives by clicking, the way Path of Building does it: a click on an
// unallocated passive takes the shortest path to it, a click on an allocated one refunds it and
// everything that hangs only on it. Pure graph work on the drawn tree; whether the result is a
// tree the game allows is Path of Building's call (the server checks it and says why not).
import type { PassiveTreeView } from "./tree-model";

/**
 * Whether the passive can be taken now: it has no unlock condition, or every passive that unlocks
 * it is allocated (Path of Building refuses it otherwise, whatever path leads there).
 */
export function isUnlocked(
  view: PassiveTreeView,
  allocated: ReadonlySet<string>,
  id: string,
): boolean {
  const lock = view.nodes.get(id)?.unlockedBy;
  return lock === undefined || lock.nodeIds.every((n) => allocated.has(n));
}

/** Starts a path may begin at but never run through (another class's start, a decoration). */
function passable(view: PassiveTreeView, id: string, roots: ReadonlySet<string>): boolean {
  const shape = view.nodes.get(id)?.shape;
  if (shape === undefined || shape === "decoration") return false;
  if (shape === "classStart" || shape === "ascendancyStart") return roots.has(id);
  return true;
}

/**
 * The roots of a view for a class: its class start in the main tree, the ascendancy start in an
 * ascendancy view. Empty when the view has none for this class.
 */
export function rootsOf(view: PassiveTreeView, classId: string): Set<string> {
  const roots = new Set<string>();
  for (const n of view.nodes.values()) {
    if (n.shape === "classStart" && n.classStartFor.includes(classId)) roots.add(n.id);
    if (n.shape === "ascendancyStart") roots.add(n.id);
  }
  return roots;
}

/**
 * The unallocated passives on the shortest path from the allocated tree (or a root) to `target`,
 * nearest first and `target` last; empty when `target` is allocated; undefined when no path exists
 * (also when `target` or a passive on the way is locked behind passives that are not allocated).
 * Among equally short paths the one through the lower node ids wins, so a click always gives the
 * same path.
 */
export function pathTo(
  view: PassiveTreeView,
  roots: ReadonlySet<string>,
  allocated: ReadonlySet<string>,
  target: string,
): string[] | undefined {
  if (allocated.has(target)) return [];
  if (!passable(view, target, roots) || roots.has(target)) return undefined;
  if (!isUnlocked(view, allocated, target)) return undefined;
  const from = new Map<string, string | null>();
  let frontier: string[] = [];
  for (const id of [...roots, ...allocated]) {
    if (view.nodes.has(id) && !from.has(id)) {
      from.set(id, null);
      frontier.push(id);
    }
  }
  while (frontier.length > 0 && !from.has(target)) {
    const next: string[] = [];
    for (const id of frontier.sort(byId)) {
      for (const n of [...(view.neighbours.get(id) ?? [])].sort(byId)) {
        // a passive behind an unlock condition is no way through: Path of Building skips it too
        if (from.has(n) || !passable(view, n, roots) || !isUnlocked(view, allocated, n)) continue;
        from.set(n, id);
        next.push(n);
      }
    }
    frontier = next;
  }
  if (!from.has(target)) return undefined;
  const path: string[] = [];
  for (let at: string | null | undefined = target; at !== null && at !== undefined;) {
    if (allocated.has(at) || roots.has(at)) break;
    path.push(at);
    at = from.get(at);
  }
  return path.reverse();
}

/**
 * The allocated passives that stay when `target` is refunded: those still connected to a root
 * through allocated passives. `target` itself is never among them.
 */
export function refund(
  view: PassiveTreeView,
  roots: ReadonlySet<string>,
  allocated: ReadonlySet<string>,
  target: string,
): Set<string> {
  const kept = new Set<string>();
  const queue = [...roots].filter((id) => view.nodes.has(id));
  const seen = new Set(queue);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const n of view.neighbours.get(id) ?? []) {
      if (seen.has(n) || n === target || !allocated.has(n)) continue;
      seen.add(n);
      kept.add(n);
      queue.push(n);
    }
  }
  // passives of other views (e.g. the ascendancy while editing the main tree) are not touched
  for (const id of allocated) if (!view.nodes.has(id) && id !== target) kept.add(id);
  return kept;
}

function byId(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a < b ? -1 : a > b ? 1 : 0;
}
