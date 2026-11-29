import type { JsonValue } from "@astrolabe/contracts/common";

/**
 * Task context as shown to Claude: derived numbers keep their `source.kind`,
 * formula and version, but not the list of primary inputs. That provenance is
 * contract data for the stored guide and was making S8/S9/S10 contexts 1.5 MB.
 * The stored plans are not touched; only the copy sent out is smaller.
 */
export function compactProvenance(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(compactProvenance);
  if (value === null || typeof value !== "object") return value;
  const out: { [k: string]: JsonValue } = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "inputs" && "formula" in value && value["kind"] === "derived") continue;
    out[key] = compactProvenance(child);
  }
  return out;
}
