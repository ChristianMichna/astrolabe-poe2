import { createHash } from "node:crypto";
import { SynergyCandidateId } from "@astrolabe/contracts";
import type { EntityRef, MechanicKey, SynergyRelation, SynergyRole } from "@astrolabe/contracts";

/**
 * Deterministic candidate id over relation, keys and members (not lines, not the release): the
 * same combination keeps its id across releases, so measurements and notes can find it again.
 */
export function candidateId(
  relation: SynergyRelation,
  keys: readonly MechanicKey[],
  members: readonly { ref: EntityRef; role: SynergyRole }[],
): SynergyCandidateId {
  const canonical = JSON.stringify([
    relation,
    [...keys].sort(),
    members
      .map((m) => [m.ref.kind, m.ref.id, m.role])
      .sort((a, b) => compareStrings(a.join("\u0000"), b.join("\u0000"))),
  ]);
  const hex = createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16);
  return SynergyCandidateId.parse(`syn_${hex}`);
}

/** Code-unit order, independent of locale. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
