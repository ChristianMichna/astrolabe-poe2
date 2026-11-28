export { SynergyConfig, parseSynergyConfig } from "./config.js";
export { createSynergyCatalog } from "./catalog.js";
export type { SynergyCatalog, SynergyCatalogInput } from "./catalog.js";
export { deriveCandidates, prepareSynergyIndex } from "./derive.js";
export type {
  DeriveOptions,
  FilterReason,
  PreparedSynergyIndex,
  SynergyBuildContext,
  SynergyDerivation,
} from "./derive.js";
export type { SkipReason, SkippedKey } from "./links.js";
export { candidateMatcher, filterCandidates, selectCandidates } from "./select.js";
export type { SynergyFilter } from "./select.js";
export { buildContext, createSynergyCandidateSource } from "./source.js";
export type { CandidateSourceInput, CatalogLookup, SynergyCandidateSource } from "./source.js";
export { candidateId } from "./id.js";
export { SynergyInputError, SynergyLimitError } from "./errors.js";
