import type { Keyword } from "@astrolabe/contracts/catalog";
import { parseKeywordMarkup } from "@astrolabe/contracts/catalog";
import { z } from "zod";
import { readGameDataManifest, readGameDataTable } from "../gamedata/export.ts";
import type { Finding } from "./catalog.ts";

/** The keyword table of the game; Christian approved reading it in CI on 2026-11-29 (F-11). */
export const KEYWORD_TABLE = "KeywordPopups";
/** Game-data texts whose keyword markup tells which forms a keyword takes in running text. */
const MARKED_TEXT_TABLE = "CurrencyItems";

// The tables have unused rows with empty strings; only complete rows become keywords.
const keywordRow = z.object({
  _index: z.int().nonnegative(),
  Id: z.string().nullish(),
  Term: z.string().nullish(),
  Definition: z.string().nullish(),
});
const markedRow = z.object({ Description: z.string().nullish() });

function rows<T extends z.ZodType>(
  table: string,
  raw: readonly unknown[],
  schema: T,
): z.infer<T>[] {
  return raw.map((row, i) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success)
      throw new Error(`game-data ${table} row ${String(i)}: ${z.prettifyError(parsed.error)}`, {
        cause: parsed.error,
      });
    return parsed.data as z.infer<T>;
  });
}

const present = (s: string | null | undefined): s is string =>
  s !== null && s !== undefined && s.trim() !== "";

/**
 * Game mechanics with the game's own explanation, from the keyword table. Their definitions and
 * the currency descriptions mark keywords as `[Id|Form]`; every form found that way joins the
 * keyword's `forms` (with its term), so the app can find the word in Path of Building's texts,
 * which have lost the markup. A mark whose id is neither a keyword's id nor its term is reported,
 * never matched by guesswork. A patch without the table gives no keywords and a finding.
 */
export async function keywordEntities(
  gameDataDir: string,
): Promise<{ keywords: Keyword[]; findings: Finding[] }> {
  const findings: Finding[] = [];
  const manifest = await readGameDataManifest(gameDataDir);
  const has = (name: string) => manifest.tables.some((t) => t.name === name);
  if (!has(KEYWORD_TABLE)) {
    findings.push({
      kind: "keyword",
      id: KEYWORD_TABLE,
      message: "the patch has no keyword table; cards explain no game mechanics",
    });
    return { keywords: [], findings };
  }
  const table = (name: string) => readGameDataTable(gameDataDir, manifest, name);
  const keywordRows = rows(KEYWORD_TABLE, await table(KEYWORD_TABLE), keywordRow);
  const complete: { id: string; term: string; definition: string }[] = [];
  const ids = new Set<string>();
  let incomplete = 0;
  for (const r of keywordRows) {
    if (!(present(r.Id) && present(r.Term) && present(r.Definition))) {
      incomplete += 1;
      continue;
    }
    const id = r.Id.trim();
    if (ids.has(id)) {
      findings.push({
        kind: "keyword",
        id,
        message: `row ${String(r._index)} repeats this id; only the first row is kept`,
      });
      continue;
    }
    ids.add(id);
    complete.push({ id, term: r.Term.trim(), definition: r.Definition });
  }
  if (incomplete > 0)
    findings.push({
      kind: "keyword",
      id: KEYWORD_TABLE,
      message: `${String(incomplete)} rows without id, term or definition are left out`,
    });

  const byKey = new Map<string, string>();
  for (const k of complete) {
    byKey.set(k.id, k.id);
    if (!byKey.has(k.term)) byKey.set(k.term, k.id);
  }
  const forms = new Map(complete.map((k) => [k.id, new Set([k.term])]));
  const unknownMarks = new Set<string>();
  const collect = (text: string): string => {
    const { plain, marks } = parseKeywordMarkup(text);
    for (const mark of marks) {
      const id = byKey.get(mark.keywordId.trim());
      if (id === undefined) unknownMarks.add(mark.keywordId.trim());
      else if (mark.form.trim() !== "") forms.get(id)?.add(mark.form.trim());
    }
    // Line breaks separate the definition's paragraphs and stay; other runs of white space shrink.
    return plain
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter((line) => line !== "")
      .join("\n");
  };
  const definitions = new Map(complete.map((k) => [k.id, collect(k.definition)]));
  if (has(MARKED_TEXT_TABLE))
    for (const r of rows(MARKED_TEXT_TABLE, await table(MARKED_TEXT_TABLE), markedRow))
      if (present(r.Description)) collect(r.Description);
  if (unknownMarks.size > 0)
    findings.push({
      kind: "keyword",
      id: "markup",
      message: `marked texts name ${String(unknownMarks.size)} keywords the table does not have: ${[...unknownMarks].sort().slice(0, 20).join(", ")}`,
    });

  const keywords: Keyword[] = [];
  for (const k of complete) {
    const definition = definitions.get(k.id) ?? "";
    if (definition === "") {
      findings.push({
        kind: "keyword",
        id: k.id,
        message: "definition is empty without markup; left out",
      });
      continue;
    }
    keywords.push({
      id: k.id as Keyword["id"],
      name: k.term,
      definition,
      forms: [...(forms.get(k.id) ?? [k.term])].sort(),
    });
  }
  keywords.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { keywords, findings };
}
