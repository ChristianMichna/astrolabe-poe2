import { SynergyLookupInput } from "@astrolabe/contracts";
import type {
  EntityRef,
  MechanicKey,
  SynergyCandidate,
  SynergyRelation,
} from "@astrolabe/contracts";
import { entityKey } from "./links.js";

/** The filter part of `synergy.lookup` (without run and limit). */
export interface SynergyFilter {
  refs?: readonly EntityRef[] | undefined;
  keys?: readonly MechanicKey[] | undefined;
  relations?: readonly SynergyRelation[] | undefined;
  /** Also candidates PoB cannot measure; default true as in the contract. */
  includeUncalibrated?: boolean | undefined;
}

/** Keeps the order (rank). A candidate matches `refs` with any member and `keys` with any key. */
export function filterCandidates(
  candidates: readonly SynergyCandidate[],
  filter: SynergyFilter,
): SynergyCandidate[] {
  return candidates.filter(candidateMatcher(filter));
}

/** The filter as a predicate. Unknown support (research) counts as measurable. */
export function candidateMatcher(filter: SynergyFilter): (c: SynergyCandidate) => boolean {
  const refs = filter.refs === undefined ? undefined : new Set(filter.refs.map(entityKey));
  const keys = filter.keys === undefined ? undefined : new Set<string>(filter.keys);
  const relations = filter.relations === undefined ? undefined : new Set(filter.relations);
  const uncalibrated = filter.includeUncalibrated ?? true;
  return (c) =>
    (refs === undefined || c.members.some((m) => refs.has(entityKey(m.ref)))) &&
    (keys === undefined || c.keys.some((k) => keys.has(k))) &&
    (relations === undefined || relations.has(c.relation)) &&
    (uncalibrated || c.pobSupport !== "none");
}

/** Filter plus limit, as `synergy.lookup` answers. */
export function selectCandidates(
  candidates: readonly SynergyCandidate[],
  filter: SynergyFilter & { limit?: number | undefined },
): { candidates: SynergyCandidate[]; truncated: boolean } {
  // the contract's own rule: positive, at most SYNERGY_LOOKUP_MAX_RESULTS, default as there
  const limit = SynergyLookupInput.shape.limit.parse(filter.limit);
  const matched = filterCandidates(candidates, filter);
  return { candidates: matched.slice(0, limit), truncated: matched.length > limit };
}
