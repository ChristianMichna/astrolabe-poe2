import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildDiagnostics,
  openLogFile,
  readTail,
  redact,
  teeStream,
} from "../src/main/diagnostics.js";
import { buildMenuTemplate } from "../src/main/menu.js";

describe("log file", () => {
  it("appends and moves the file aside when it grows past the limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "astrolabe-log-"));
    const log = openLogFile({ dir, fileName: "a.log", maxBytes: 10 }, (e) => {
      throw e;
    });
    log.append("0123456789ab\n");
    log.append("second\n");
    expect(await readFile(join(dir, "a.1.log"), "utf8")).toBe("0123456789ab\n");
    expect(await readFile(log.path, "utf8")).toBe("second\n");
  });

  it("reports a write error once and stops instead of throwing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "astrolabe-log-"));
    // a file where the folder should be
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "x");
    const onError = vi.fn();
    const log = openLogFile(
      { dir: join(blocker, "logs"), fileName: "a.log", maxBytes: 100 },
      onError,
    );
    log.append("lost");
    log.append("lost too");
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("copies what a stream receives and still passes it on", async () => {
    const dir = await mkdtemp(join(tmpdir(), "astrolabe-log-"));
    const log = openLogFile({ dir, fileName: "a.log", maxBytes: 1000 }, (e) => {
      throw e;
    });
    const seen: string[] = [];
    const stream = { write: (chunk: string | Uint8Array) => (seen.push(String(chunk)), true) };
    const undo = teeStream(stream, log);
    stream.write("line\n");
    undo();
    stream.write("after\n");
    expect(seen).toEqual(["line\n", "after\n"]);
    expect(await readFile(log.path, "utf8")).toBe("line\n");
  });

  it("reads the end of a log as whole lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "astrolabe-log-"));
    const path = join(dir, "a.log");
    await writeFile(path, "one\ntwo\nthree\n");
    expect(await readTail(path, 8)).toBe("three\n");
    expect(await readTail(path, 1000)).toBe("one\ntwo\nthree\n");
    expect(await readTail(join(dir, "none.log"), 10)).toBe("");
  });
});

describe("diagnostics text", () => {
  it("removes tokens, e-mail addresses and the user's folder", () => {
    const text = redact(
      'Authorization: Bearer abcdef123456 {"token":"s3cr3t-value-1"} UA (+me@example.com) C:\\Users\\Friend\\AppData',
      "C:\\Users\\Friend",
    );
    expect(text).not.toContain("abcdef123456");
    expect(text).not.toContain("s3cr3t-value-1");
    expect(text).not.toContain("me@example.com");
    expect(text).not.toContain("Friend");
    expect(text).toContain("~\\AppData");
  });

  it("also removes keys, passwords, other-case paths, short names and encoded names", () => {
    const text = redact(
      "x-api-key: sk-ant-abcdefgh1234 password=hunter2 Authorization: Basic dXNlcjpwdw== c:\\users\\friend\\a C:\\Users\\FRIEND~1\\Temp /Max%20Friend/",
      "C:\\Users\\Friend",
    );
    for (const leaked of ["sk-ant", "hunter2", "dXNlcjpwdw", "friend"]) {
      expect(text.toLowerCase()).not.toContain(leaked);
    }
  });

  it("removes the game account's session cookie in a header, an assignment or a JSON field", () => {
    const text = redact(
      'cookie: POESESSID=0123456789abcdef0123456789abcdef; other POESESSID=fedcba9876543210fedcba9876543210 {"POESESSID":"aaaabbbbccccddddaaaabbbbccccdddd"}',
      "C:\\Users\\Friend",
    );
    for (const leaked of ["0123456789abcdef", "fedcba9876543210", "aaaabbbbcccc"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("holds versions, the status and the log end", () => {
    const text = buildDiagnostics({
      now: new Date("2026-11-30T12:00:00Z"),
      packaged: true,
      versions: { electron: "45", chrome: "140", node: "22" },
      platform: "win32",
      osRelease: "10.0.26100",
      arch: "x64",
      status: {
        appVersion: "0.9.1",
        server: { state: "failed", message: "port in use" },
        update: { state: "idle" },
        data: { state: "idle" },
        patch: { state: "unknown" },
      },
      logPath: "C:\\Users\\Friend\\AppData\\Roaming\\Astrolabe\\logs\\astrolabe.log",
      logTail: '{"level":"error","message":"server failed to start"}\n',
      homeDir: "C:\\Users\\Friend",
      telemetry: "Run 0000 (done)\n  S5: 3 attempts",
    });
    expect(text).toContain("Recent runs (local telemetry)");
    expect(text).toContain("S5: 3 attempts");
    expect(text).toContain("App: 0.9.1");
    expect(text).toContain("win32 10.0.26100 x64");
    expect(text).toContain("port in use");
    expect(text).toContain("server failed to start");
    expect(text).not.toContain("Friend");
  });
});

describe("menu", () => {
  it("offers copy diagnostics and the log folder in the Help menu", () => {
    const actions = { copyDiagnostics: vi.fn(), openLogFolder: vi.fn() };
    const help = buildMenuTemplate(actions).find((m) => m.label === "Help");
    const items = help?.submenu as { label: string; click: () => void }[];
    expect(items.map((i) => i.label)).toEqual(["Copy diagnostics", "Open log folder"]);
    items[0]?.click();
    expect(actions.copyDiagnostics).toHaveBeenCalledOnce();
  });
});
