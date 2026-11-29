import type { GuideView } from "@astrolabe/contracts/guide";

/**
 * True when names, gear and the tree of the guide come from the game data the app runs with:
 * the guide was built with it, or a patch check carried it over from an older release.
 */
export function showsAppData(view: Pick<GuideView, "current" | "carriedOver">): boolean {
  return view.current || view.carriedOver !== undefined;
}
