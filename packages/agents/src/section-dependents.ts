import { S5_GEMS_KEY, S5_STEER_KEY } from "./stages/s5-target.js";
import { S6_NOTES_KEY } from "./stages/s6-progression.js";
import { S7_GEAR_PREFIX } from "./stages/s7-gear.js";
import { S8_CRAFT_PREFIX, S8_PLAN_KEY } from "./stages/s8-craft.js";
import { craftDetailKey } from "./stages/s9-detail.js";
import { CUT_KEY_PREFIX, VOICE_KEY_PREFIX, cutKey, voiceKey } from "./stages/s9-cut.js";
import { OUTLINE_KEY_PREFIX } from "./stages/s9-outline.js";

/**
 * What a comment on a section of a finished guide sets off (validation S10 and publishing S11
 * always run again):
 * - `rewrite`: Claude writes the section again; only its own result (and its cut) is dropped.
 * - `remeasure`: Claude plans a crafting strategy again; the priced plans and the text about the
 *   plan go with it, so the simulator and the price feed measure it again.
 * - `rebuild`: Claude chooses again (gem setup, gear of a tier) and everything built on the choice
 *   is calculated and written again from that stage on (the engine drops by stage order).
 * Undefined for a key that is no commentable section.
 */
export type CommentEffect =
  | { effect: "rewrite" | "remeasure"; drop: readonly string[] }
  | { effect: "rebuild"; from: string };

export function commentEffect(section: string): CommentEffect | undefined {
  // The content plan is one whole across its areas and the parts written from it; it is not a
  // section of the guide, so a comment goes to the part that shows the text instead.
  if (section.startsWith(OUTLINE_KEY_PREFIX)) return undefined;
  // A cut is the shortened view of its part: the comment goes to the part, whose cut is then
  // asked again (its fingerprint no longer fits).
  if (section.startsWith(CUT_KEY_PREFIX) || section.startsWith(VOICE_KEY_PREFIX)) return undefined;
  // The cut of the part goes with it: the comment may ask for what the cut had deleted.
  if (section.startsWith("S9.")) {
    return { effect: "rewrite", drop: [section, cutKey(section), voiceKey(section)] };
  }
  if (section.startsWith(S8_CRAFT_PREFIX)) {
    return { effect: "remeasure", drop: [section, S8_PLAN_KEY, craftDetailKey(section)] };
  }
  if (section === S5_GEMS_KEY || section === S6_NOTES_KEY || section.startsWith(S7_GEAR_PREFIX)) {
    return { effect: "rebuild", from: section };
  }
  // The tree is chosen by the optimiser; a comment sets the node constraints it keeps to. The
  // section exists once the tree does, so the first comment has no stored result to drop: the
  // search and everything built on the tree start again from S5.tree.
  if (section === S5_STEER_KEY) return { effect: "rebuild", from: "S5.tree" };
  return undefined;
}
