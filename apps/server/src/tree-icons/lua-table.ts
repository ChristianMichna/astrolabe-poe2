/**
 * Reads the Lua table literal of a Path of Building data file (`return { ... }`) as plain JSON
 * values. Path of Building 0.25 ships the passive tree as `tree.lua` only; the file is generated,
 * so the grammar is small: tables with `name=`, `["name"]=` and `[number]=` keys, strings, numbers,
 * `true`, `false` and `nil`. Anything else is an error, not a guess. A table whose keys are the
 * numbers 1 to n becomes an array, every other table an object with string keys.
 */

const MAX_DEPTH = 64;

class Reader {
  private at = 0;
  constructor(private readonly text: string) {}

  parse(): unknown {
    this.skip();
    if (!this.text.startsWith("return", this.at)) this.fail("expected `return`");
    this.at += "return".length;
    const value = this.value(0);
    this.skip();
    if (this.at < this.text.length) this.fail("unexpected text after the table");
    return value;
  }

  private fail(message: string): never {
    const line = this.text.slice(0, this.at).split("\n").length;
    throw new Error(`Lua table, line ${line}: ${message}`);
  }

  private skip(): void {
    for (;;) {
      const c = this.text[this.at];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") {
        this.at++;
      } else if (c === "-" && this.text[this.at + 1] === "-") {
        const end = this.text.indexOf("\n", this.at);
        this.at = end < 0 ? this.text.length : end + 1;
      } else {
        return;
      }
    }
  }

  private value(depth: number): unknown {
    if (depth > MAX_DEPTH) this.fail("tables are nested too deeply");
    this.skip();
    const c = this.text[this.at];
    if (c === "{") return this.table(depth);
    if (c === '"') return this.string();
    if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) return this.number();
    for (const [word, value] of [
      ["true", true],
      ["false", false],
      ["nil", null],
    ] as const) {
      if (this.text.startsWith(word, this.at)) {
        this.at += word.length;
        return value;
      }
    }
    return this.fail(`unexpected ${JSON.stringify(c ?? "end of file")}`);
  }

  private number(): number {
    const match = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(
      this.text.slice(this.at, this.at + 40),
    );
    if (match === null) this.fail("bad number");
    this.at += match[0].length;
    return Number(match[0]);
  }

  private string(): string {
    this.at++; // opening quote
    let out = "";
    for (;;) {
      const c = this.text[this.at++];
      if (c === undefined) this.fail("unterminated string");
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const e = this.text[this.at++];
      switch (e) {
        case "n":
          out += "\n";
          break;
        case "t":
          out += "\t";
          break;
        case "r":
          out += "\r";
          break;
        case "\\":
        case '"':
        case "'":
          out += e;
          break;
        default:
          this.fail(`unsupported escape \\${e ?? ""}`);
      }
    }
  }

  private table(depth: number): unknown {
    this.at++; // {
    const entries: [string | number, unknown][] = [];
    let next = 1;
    for (;;) {
      this.skip();
      const c = this.text[this.at];
      if (c === "}") {
        this.at++;
        break;
      }
      let key: string | number;
      if (c === "[") {
        this.at++;
        this.skip();
        key = this.text[this.at] === '"' ? this.string() : this.number();
        this.skip();
        if (this.text[this.at++] !== "]") this.fail("expected `]`");
        this.skip();
        if (this.text[this.at++] !== "=") this.fail("expected `=`");
      } else {
        const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.text.slice(this.at, this.at + 80));
        const after = match === null ? -1 : this.at + match[0].length;
        let probe = after;
        while (probe >= 0 && /\s/.test(this.text[probe] ?? "")) probe++;
        if (match !== null && this.text[probe] === "=") {
          key = match[0];
          this.at = probe + 1;
        } else {
          key = next++; // positional entry
        }
      }
      entries.push([key, this.value(depth + 1)]);
      this.skip();
      const sep = this.text[this.at];
      if (sep === "," || sep === ";") this.at++;
      else if (sep !== "}") this.fail("expected `,` or `}`");
    }
    const isList = entries.length > 0 && entries.every(([key], index) => key === index + 1);
    if (isList) return entries.map(([, value]) => value);
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, value] of entries) out[String(key)] = value;
    return out;
  }
}

/** Parses the table a Path of Building Lua data file returns. */
export function parseLuaTable(text: string): unknown {
  return new Reader(text).parse();
}
