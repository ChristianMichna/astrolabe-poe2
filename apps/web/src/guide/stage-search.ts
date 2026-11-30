import type { ProgressionStage, RichText } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { nameOf } from "./RichTextView";

/** Text of rich text as read: prose and entity names; numbers and citations are left out. */
function plain(text: RichText, view: GuideView): string {
  return text
    .map((segment) =>
      segment.type === "text"
        ? segment.text
        : segment.type === "entity"
          ? (nameOf(view, segment.ref) ?? "")
          : "",
    )
    .join("");
}

/**
 * Everything a reader finds in one stage's text, one line per item, so the search can say which
 * stages other than the shown one also mention a word.
 */
export function stageSearchText(stage: ProgressionStage, view: GuideView): string {
  const lines: string[] = [stage.label];
  const add = (text: RichText) => lines.push(plain(text, view));
  stage.tasks.forEach(add);
  stage.dangers.forEach(add);
  for (const r of stage.rationale) {
    if (r.subject !== undefined) lines.push(nameOf(view, r.subject) ?? "");
    add(r.reason);
  }
  for (const skill of stage.state.skills) {
    for (const gem of [skill.gem, ...skill.supports]) {
      lines.push(nameOf(view, { kind: "gem", id: gem.gemId }) ?? "");
    }
  }
  const guide = stage.guide;
  if (guide !== undefined) {
    add(guide.intro);
    for (const n of guide.treeNotes) {
      if (n.subject !== undefined) lines.push(nameOf(view, n.subject) ?? "");
      add(n.reason);
    }
    for (const c of guide.gemChanges) {
      lines.push(nameOf(view, c.gem) ?? "");
      add(c.reason);
    }
    guide.gearNotes.forEach(add);
    guide.checklist.forEach(add);
    if (guide.nextStep !== undefined) add(guide.nextStep);
  }
  return lines.join("\n");
}
