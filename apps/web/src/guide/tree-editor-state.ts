import type { z } from "zod";
import type { TreeState } from "@astrolabe/contracts/build";

/*
 * The editor works on a set of passive ids; the server takes a `TreeState`. Converting keeps the
 * weapon set and attribute choice of every passive the known tree already has, so a changed tree
 * only differs where the player clicked. A newly taken passive gets PoB's defaults (weapon set 0,
 * PoB's own attribute default), which the server checks against what PoB then holds.
 */

/** A tree as sent to the server (the contract's input side: plain ids, defaults left out). */
export type TreeInput = z.input<typeof TreeState>;

/** Every allocated passive of a tree, main and ascendancy. */
export function passiveIds(tree: TreeState | TreeInput): Set<string> {
  return new Set<string>([...tree.allocated.map((a) => a.nodeId), ...(tree.ascendancy ?? [])]);
}

/**
 * The tree of `ids`: ascendancy passives (those `isAscendancy` names) in `ascendancy`, the others in
 * `allocated` with the choices `known` has for them. Both lists sorted by id.
 */
export function treeOfIds(
  ids: ReadonlySet<string>,
  known: TreeState | TreeInput,
  isAscendancy: (id: string) => boolean,
): TreeInput {
  const choices = new Map<string, TreeInput["allocated"][number]>(
    known.allocated.map((a): [string, TreeInput["allocated"][number]] => [a.nodeId, a]),
  );
  const allocated: TreeInput["allocated"] = [];
  const ascendancy: string[] = [];
  for (const id of [...ids].sort(byId)) {
    if (isAscendancy(id)) {
      ascendancy.push(id);
      continue;
    }
    const known = choices.get(id);
    allocated.push(
      known === undefined
        ? { nodeId: id }
        : {
            nodeId: id,
            ...(known.weaponSet === undefined ? {} : { weaponSet: known.weaponSet }),
            ...(known.attribute === undefined ? {} : { attribute: known.attribute }),
          },
    );
  }
  return { allocated, ascendancy };
}

/** Whether two id sets hold the same passives. */
export function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function byId(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a < b ? -1 : a > b ? 1 : 0;
}

/** The choices of both trees, `later` winning (its passives keep their newest weapon set and attribute). */
export function mergedChoices(
  earlier: TreeState | TreeInput,
  later: TreeState | TreeInput,
): TreeInput {
  return {
    allocated: [...earlier.allocated, ...later.allocated],
    ascendancy: [...(earlier.ascendancy ?? []), ...(later.ascendancy ?? [])],
  };
}
