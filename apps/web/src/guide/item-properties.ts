import { z } from "zod";
import type { ItemPropertyView, ItemRequirementView } from "@astrolabe/ui";
import type { GuideItemCard } from "@astrolabe/contracts/guide";
import raw from "../../../../config/web/item-properties.json";
import { formatNumber } from "./RichTextView";

/** Which base properties an item card shows and how (config/web/item-properties.json). */
const Shown = z.discriminatedUnion("format", [
  z.object({
    label: z.string().min(1),
    format: z.literal("range"),
    min: z.string().min(1),
    max: z.string().min(1),
  }),
  z.object({
    label: z.string().min(1),
    format: z.enum(["number", "percent", "seconds"]),
    id: z.string().min(1),
  }),
]);

const ItemPropertiesConfig = z.object({
  version: z.string().min(1),
  properties: z.array(Shown),
  /** Base fields the card knows and leaves out on purpose; they do not count as "not shown". */
  hidden: z.array(z.string().min(1)),
  attributes: z.record(z.string().min(1), z.string().min(1)),
});

export const ITEM_PROPERTIES = ItemPropertiesConfig.parse(raw);

type Properties = NonNullable<GuideItemCard["baseProperties"]>;

/** Whether a property holds a value: Path of Building stores 0 for what a base does not have. */
function present(value: Properties[string] | undefined): boolean {
  if (value === undefined) return false;
  return typeof value === "number" ? value !== 0 : value.min !== 0 || value.max !== 0;
}

/** A property as one number: a fixed value, or the shown text of a min–max range. */
function single(value: Properties[string]): string {
  if (typeof value === "number") return formatNumber(value);
  return value.min === value.max
    ? formatNumber(value.min)
    : `(${formatNumber(value.min)}–${formatNumber(value.max)})`;
}

/**
 * The base properties as card lines, in config order. A property the base does not have (absent,
 * or 0 in Path of Building's data) has no line; a range keeps its 0 end ("0–5").
 */
export function propertyViews(
  properties: Properties | undefined,
  config = ITEM_PROPERTIES,
): ItemPropertyView[] {
  if (properties === undefined) return [];
  return config.properties.flatMap((p): ItemPropertyView[] => {
    if (p.format === "range") {
      const min = properties[p.min];
      const max = properties[p.max];
      if (!present(min) && !present(max)) return [];
      return [
        {
          label: p.label,
          value: `${min === undefined ? "?" : single(min)}–${max === undefined ? "?" : single(max)}`,
        },
      ];
    }
    const value = properties[p.id];
    if (value === undefined || !present(value)) return [];
    const suffix = p.format === "percent" ? "%" : p.format === "seconds" ? " sec" : "";
    return [{ label: p.label, value: `${single(value)}${suffix}` }];
  });
}

/**
 * How many values of the base the config has neither a line nor a `hidden` entry for: the card
 * says so, never drops them.
 */
export function unshownPropertyCount(
  properties: Properties | undefined,
  config = ITEM_PROPERTIES,
): number {
  if (properties === undefined) return 0;
  const shown = new Set(
    config.properties.flatMap((p) => (p.format === "range" ? [p.min, p.max] : [p.id])),
  );
  const hidden = new Set(config.hidden);
  return Object.entries(properties).filter(
    ([id, v]) => !shown.has(id) && !hidden.has(id) && present(v),
  ).length;
}

/**
 * Level and attribute requirements as card lines; zero requirements are left out. The guide does
 * not know the reader's character, so no line is marked as unmet (`met: true` is the plain look).
 */
export function requirementViews(
  requirements: GuideItemCard["baseRequirements"],
  config = ITEM_PROPERTIES,
): ItemRequirementView[] {
  if (requirements === undefined) return [];
  const level =
    requirements.level === undefined || requirements.level === 0
      ? []
      : [{ label: "Level", value: formatNumber(requirements.level), met: true }];
  const attributes = Object.entries(requirements.attributes)
    .filter(([, v]) => v > 0)
    .map(([id, v]) => ({ label: config.attributes[id] ?? id, value: formatNumber(v), met: true }));
  return [...level, ...attributes];
}
