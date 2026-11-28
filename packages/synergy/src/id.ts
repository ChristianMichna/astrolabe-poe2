import { createHash } from "node:crypto";
import { SynergyCandidateId, synergyCandidateKey } from "@astrolabe/contracts";

/**
 * Deterministic candidate id: `syn_` and the first 16 hex digits of the SHA-256 of the contract's
 * `synergyCandidateKey` (relation, keys, members with role, slot requirement; not lines, not the
 * release), so the same combination keeps its id across releases.
 */
export function candidateId(c: Parameters<typeof synergyCandidateKey>[0]): SynergyCandidateId {
  const hex = createHash("sha256")
    .update(synergyCandidateKey(c), "utf8")
    .digest("hex")
    .slice(0, 16);
  return SynergyCandidateId.parse(`syn_${hex}`);
}

/** Code-unit order, independent of locale. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
