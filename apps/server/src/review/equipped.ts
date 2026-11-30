import type { BaseItem } from "@astrolabe/contracts/catalog";
import type { CatalogPort } from "../ports/catalog.js";

/*
 * Which base item class each gear slot of a Path of Building build holds, read from the build as
 * PoB saves it (its XML: the active item set's <Slot name itemId> and the <Item> texts). PoB's item
 * text names the base on the line after the item name (rare, unique) or as the name itself
 * (normal); a magic name carries the base inside it. Only the catalog maps a base name to its
 * class. Anything that cannot be read is left out, never guessed.
 */

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

const decode = (text: string): string =>
  text.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m] ?? m);

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** Slot name → item id of the build's active item set; slots holding nothing (id 0) are left out. */
function activeSlots(xml: string): Map<string, string> {
  const items = /<Items\b[^>]*>/.exec(xml)?.[0];
  const active = items === undefined ? undefined : attr(items, "activeItemSet");
  const slots = new Map<string, string>();
  for (const set of xml.matchAll(/<ItemSet\b([^>]*)>([\s\S]*?)<\/ItemSet>/g)) {
    if (active !== undefined && attr(set[1] ?? "", "id") !== active) continue;
    for (const slot of (set[2] ?? "").matchAll(/<Slot\b[^>]*\/?>/g)) {
      const name = attr(slot[0], "name");
      const itemId = attr(slot[0], "itemId");
      if (name !== undefined && itemId !== undefined && itemId !== "0") {
        slots.set(decode(name), itemId);
      }
    }
    break;
  }
  return slots;
}

/** Item id → the item's text lines (tags such as <ModRange> stripped, blank lines dropped). */
function itemTexts(xml: string): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  for (const item of xml.matchAll(/<Item\b([^>]*)>([\s\S]*?)<\/Item>/g)) {
    const id = attr(item[1] ?? "", "id");
    if (id === undefined) continue;
    const lines = decode((item[2] ?? "").replace(/<[^>]*>/g, ""))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "");
    texts.set(id, lines);
  }
  return texts;
}

/** The class of the base the item text names, if the catalog knows that base unambiguously. */
function classOf(
  lines: readonly string[],
  byName: ReadonlyMap<string, string>,
): string | undefined {
  const rarity = /^Rarity:\s*(\w+)/i.exec(lines[0] ?? "")?.[1]?.toUpperCase();
  if (rarity === "RARE" || rarity === "UNIQUE") return byName.get(lines[2] ?? "");
  if (rarity === "NORMAL") return byName.get(lines[1] ?? "");
  if (rarity === "MAGIC") {
    const name = lines[1] ?? "";
    // The longest base name inside the magic name; a shorter one may be part of it.
    let best: { name: string; cls: string } | undefined;
    for (const [base, cls] of byName) {
      if (name.includes(base) && (best === undefined || base.length > best.name.length)) {
        best = { name: base, cls };
      }
    }
    return best?.cls;
  }
  return undefined;
}

/** Slot → base item class of what the build holds there (PoB's XML of the build). */
export function equippedClasses(xml: string, catalog: CatalogPort): Map<string, string> {
  // A base name shared by bases of different classes cannot tell the class.
  const byName = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const entry of catalog.list("baseItem")) {
    const base = entry.entity as BaseItem;
    const known = byName.get(base.name);
    if (known !== undefined && known !== base.itemClass) ambiguous.add(base.name);
    byName.set(base.name, base.itemClass);
  }
  for (const name of ambiguous) byName.delete(name);
  const texts = itemTexts(xml);
  const classes = new Map<string, string>();
  for (const [slot, itemId] of activeSlots(xml)) {
    const lines = texts.get(itemId);
    const cls = lines === undefined ? undefined : classOf(lines, byName);
    if (cls !== undefined) classes.set(slot, cls);
  }
  return classes;
}

/** Slot names that hold an item in the build's active item set. */
export function filledSlots(xml: string): Set<string> {
  return new Set(activeSlots(xml).keys());
}
