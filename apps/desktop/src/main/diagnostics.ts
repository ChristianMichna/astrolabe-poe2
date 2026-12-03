import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AppStatus } from "../shared/bridge.js";

/*
 * Log file and "Copy diagnostics" (a friend sends the text when something does not work). The
 * report holds versions, the app status and the end of the log; secrets are removed before it
 * leaves the log folder.
 */

export interface LogFileOptions {
  readonly dir: string;
  readonly fileName: string;
  /** The file moves to `<name>.1.log` (replacing an older one) when it grows past this. */
  readonly maxBytes: number;
}

export interface LogFile {
  readonly path: string;
  append(text: string): void;
  /** Ends the file's use; later appends are ignored. */
  close(): void;
}

/** Appends to `<dir>/<fileName>`. A write error is passed to `onError` once; logging then stops. */
export function openLogFile(options: LogFileOptions, onError: (error: unknown) => void): LogFile {
  const path = join(options.dir, options.fileName);
  const older = join(options.dir, options.fileName.replace(/\.log$/, ".1.log"));
  let size = 0;
  let failed = false;
  const fail = (error: unknown) => {
    failed = true;
    onError(error);
  };
  try {
    mkdirSync(options.dir, { recursive: true });
    size = statSizeOrZero(path);
    if (size > options.maxBytes) {
      renameSync(path, older);
      size = 0;
    }
  } catch (error) {
    fail(error);
  }
  return {
    path,
    append(text) {
      if (failed) return;
      try {
        if (size > options.maxBytes) {
          renameSync(path, older);
          size = 0;
        }
        appendFileSync(path, text);
        size += Buffer.byteLength(text);
      } catch (error) {
        fail(error);
      }
    },
    close() {
      failed = true;
    },
  };
}

function statSizeOrZero(path: string): number {
  try {
    return statSync(path).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** Copies everything written to `stream` into the log file too; returns the undo function. */
export function teeStream(
  stream: { write: (chunk: string | Uint8Array, ...rest: never[]) => boolean },
  log: LogFile,
): () => void {
  const original = stream.write.bind(stream);
  stream.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    log.append(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return original(chunk, ...rest);
  }) as typeof stream.write;
  return () => {
    stream.write = original as typeof stream.write;
  };
}

/** The last `maxBytes` of a file as whole lines; empty text when there is no file yet. */
export async function readTail(path: string, maxBytes: number): Promise<string> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new Error(`Cannot read the log file ${path}`, { cause: error });
  }
  const start = Math.max(0, size - maxBytes);
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    // The cut usually lands inside a line: start at the next one.
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    await handle.close();
  }
}

/** Removes what must not travel in a message: tokens, keys, e-mail addresses, the user's folder and name. */
export function redact(text: string, homeDir: string): string {
  let out = text
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "<redacted>")
    // the game account's session cookie (F-29), as header, assignment or JSON field
    .replace(/(POESESSID["']?\s*[=:]\s*["']?)[^\s;"',}]+/gi, "$1<redacted>")
    .replace(/(\bcookie["']?\s*[:=]\s*["']?)[^\r\n"',}]+/gi, "$1<redacted>")
    .replace(
      /(["']?(?:access[_-]?)?(?:token|api[_-]?key|x-api-key|password|secret)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi,
      "$1<redacted>",
    )
    .replace(/([?&](?:access_)?(?:token|key)=)[^&\s"']+/gi, "$1<redacted>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "<email>");
  if (homeDir.length > 3) {
    const forms = new Set([
      homeDir,
      homeDir.replaceAll("\\", "\\\\"),
      homeDir.replaceAll("\\", "/"),
    ]);
    for (const form of forms) out = replaceAllIgnoreCase(out, form, "~");
    // The name alone also appears in 8.3 short paths (FRIEND~1) and URL-encoded.
    const name = basename(homeDir.replaceAll("\\", "/"));
    if (name.length > 2) {
      out = replaceAllIgnoreCase(out, name, "<user>");
      out = replaceAllIgnoreCase(out, encodeURIComponent(name), "<user>");
      const short = name.replace(/\s/g, "").slice(0, 6);
      if (short.length > 2) out = replaceAllIgnoreCase(out, `${short}~`, "<user>~");
    }
  }
  return out;
}

function replaceAllIgnoreCase(text: string, find: string, by: string): string {
  const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(escaped, "gi"), by);
}

export interface DiagnosticsInput {
  readonly now: Date;
  readonly packaged: boolean;
  readonly versions: { readonly electron: string; readonly chrome: string; readonly node: string };
  readonly platform: string;
  readonly osRelease: string;
  readonly arch: string;
  readonly status: AppStatus;
  readonly logPath: string;
  readonly logTail: string;
  readonly homeDir: string;
  /** Telemetry of the newest runs (`/api/telemetry/report`), or why there is none. */
  readonly telemetry: string;
}

/** The text "Copy diagnostics" puts on the clipboard. */
export function buildDiagnostics(input: DiagnosticsInput): string {
  const { status, versions } = input;
  const lines = [
    "Astrolabe diagnostics",
    `Created: ${input.now.toISOString()}`,
    `App: ${status.appVersion}${input.packaged ? "" : " (not installed, development run)"}`,
    `System: ${input.platform} ${input.osRelease} ${input.arch}`,
    `Electron ${versions.electron}, Chrome ${versions.chrome}, Node ${versions.node}`,
    "",
    "Status",
    JSON.stringify(status, null, 2),
    "",
    "Recent runs (local telemetry)",
    input.telemetry === "" ? "(none)" : input.telemetry.trimEnd(),
    "",
    `Log (${input.logPath}), newest lines last`,
    input.logTail === "" ? "(the log is empty)" : input.logTail.trimEnd(),
    "",
  ];
  return redact(lines.join("\n"), input.homeDir);
}
