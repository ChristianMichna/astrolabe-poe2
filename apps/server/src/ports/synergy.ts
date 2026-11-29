import type { BuildState } from "@astrolabe/contracts/build";
import type { EntityRef } from "@astrolabe/contracts/common";
import type { MechanicKey, MechanicsIndex } from "@astrolabe/contracts/catalog";
import type { SynergyCandidate, SynergyNote, SynergyRelation } from "@astrolabe/contracts/synergy";

/*
 * Port for synergy candidate generation (ADR-0008). packages/synergy fills it
 * (`createSynergyCandidateSource`); the server only hands over checked inputs and checks the
 * candidates it gets back against the contract.
 */

export interface SynergyCandidateFilter {
  refs?: readonly EntityRef[];
  keys?: readonly MechanicKey[];
  relations?: readonly SynergyRelation[];
  includeUncalibrated: boolean;
}

export interface SynergyCandidateInput {
  /** Checked against hash, contract and catalog; the same object for the whole release. */
  index: MechanicsIndex;
  catalog: { get(ref: EntityRef): { entity: unknown } | undefined };
  filter: SynergyCandidateFilter;
  /** With a run: the run's target build (S5). */
  build?: BuildState;
  /** Notes of the release, valid and stale; a source of `research` candidates. */
  notes: readonly SynergyNote[];
  /** Rarity ids of the release (ascending), when the release has them. */
  rarityIds?: readonly string[];
  /** Item slot ids of the release, when the release has them. */
  slotIds?: readonly string[];
  /** Mechanic keys the build already satisfies; absent = unknown, nothing is filtered on it. */
  satisfiedKeys?: readonly MechanicKey[];
}

export interface SynergyCandidateSource {
  /**
   * Every matching candidate, best first; the caller pages through them. A source may refuse a
   * filter that matches more than it is configured to return by throwing; the server turns
   * `SynergyLimitError` into `invalid_request` so Claude narrows the filter.
   */
  candidates(input: SynergyCandidateInput): readonly SynergyCandidate[];
}
