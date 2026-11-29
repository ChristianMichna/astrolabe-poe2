import type { JsonValue } from "@astrolabe/contracts/common";

/**
 * Task context as shown to Claude: derived numbers keep their `source.kind`,
 * formula and version, but not the list of primary inputs. That provenance is
 * contract data for the stored guide and was making S8/S9/S10 contexts 1.5 MB.
 * The stored plans are not touched; only the copy sent out is smaller.
 */
/** Keeps only the PoB calc ids of derived inputs, so the guide can still cite them. */
function citableInputs(inputs: JsonValue): JsonValue {
  if (!Array.isArray(inputs)) return [];
  const out: JsonValue[] = [];
  for (const i of inputs) {
    if (i !== null && typeof i === "object" && !Array.isArray(i) && i["kind"] === "pob") {
      out.push({ kind: "pob", calcId: i["calcId"] ?? null });
    }
  }
  return out;
}

export function compactProvenance(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(compactProvenance);
  if (value === null || typeof value !== "object") return value;
  const out: { [k: string]: JsonValue } = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "inputs" && "formula" in value && value["kind"] === "derived") {
      out[key] = citableInputs(child);
      continue;
    }
    out[key] = compactProvenance(child);
  }
  return out;
}
