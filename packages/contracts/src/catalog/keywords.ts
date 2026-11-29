/** A place in a text where a keyword's form stands: `text.slice(start, end)` is the form. */
export interface KeywordSpan {
  readonly start: number;
  readonly end: number;
  readonly keywordId: string;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

// Forms sorted longest first, once per forms object (a view reuses one for all its texts).
const sortedForms = new WeakMap<object, string[]>();
function ordered(forms: Readonly<Record<string, string>>): string[] {
  let list = sortedForms.get(forms);
  if (list === undefined) {
    list = Object.keys(forms)
      .filter((f) => f.trim() !== "")
      .sort((a, b) => b.length - a.length || a.localeCompare(b));
    sortedForms.set(forms, list);
  }
  return list;
}

/**
 * Where the forms of keywords (`form` → keyword id) stand in a text, left to right, without
 * overlaps. A form matches as a whole word (letters and digits continue a word; an apostrophe or
 * hyphen ends it, so a possessive still links), case-sensitively as the game writes it; at one place
 * the longest form wins ("Shocked" before "Shock"). The forms come from the data release (the
 * game's own marked texts), so this finds no word the release does not name.
 */
export function keywordSpans(text: string, forms: Readonly<Record<string, string>>): KeywordSpan[] {
  const candidates = ordered(forms);
  const spans: KeywordSpan[] = [];
  let i = 0;
  while (i < text.length) {
    const before = i === 0 ? "" : text.charAt(i - 1);
    const match = WORD_CHAR.test(before)
      ? undefined
      : candidates.find((form) => {
          if (!text.startsWith(form, i)) return false;
          const after = text.charAt(i + form.length);
          return after === "" || !WORD_CHAR.test(after);
        });
    const keywordId = match === undefined ? undefined : forms[match];
    if (match === undefined || keywordId === undefined) {
      i += 1;
      continue;
    }
    spans.push({ start: i, end: i + match.length, keywordId });
    i += match.length;
  }
  return spans;
}

/**
 * The game's keyword markup in a text: `[Id|Form]` and `[Id]` (form = id). `plain` is the text as
 * the game shows it; `marks` are the keyword ids with the form each place shows, in order.
 */
export function parseKeywordMarkup(text: string): {
  plain: string;
  marks: { keywordId: string; form: string }[];
} {
  const marks: { keywordId: string; form: string }[] = [];
  const plain = text.replace(/\[([^\]|]+)(?:\|([^\]]*))?\]/g, (_m, id: string, form?: string) => {
    const shown = form ?? id;
    marks.push({ keywordId: id, form: shown });
    return shown;
  });
  return { plain, marks };
}
