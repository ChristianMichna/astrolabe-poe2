import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createAppProtocolHandler, safeContentDisposition } from "../src/main/app-protocol.js";
import { CONTENT_SECURITY_POLICY } from "../src/main/security.js";

let webRoot: string;
beforeAll(async () => {
  const parent = await mkdtemp(join(tmpdir(), "ef-desktop-"));
  webRoot = join(parent, "web");
  await mkdir(join(webRoot, "assets"), { recursive: true });
  await writeFile(join(webRoot, "index.html"), "<html>app</html>");
  await writeFile(join(webRoot, "assets", "a.js"), "console.log(1)");
  await writeFile(join(parent, "secret.txt"), "secret");
});

function handler(overrides: { fetch?: typeof fetch; ready?: boolean } = {}) {
  const upstream = vi.fn<typeof fetch>(
    async () => new Response('{"ok":true}', { headers: { "content-type": "application/json" } }),
  );
  const fetchFn = overrides.fetch ?? upstream;
  const ready = overrides.ready ?? true;
  return {
    upstream: fetchFn as ReturnType<typeof vi.fn<typeof fetch>>,
    handle: createAppProtocolHandler({
      webRoot,
      serverUrl: () => (ready ? "http://127.0.0.1:47615" : undefined),
      token: () => (ready ? "tok" : undefined),
      fetch: fetchFn,
    }),
  };
}
const req = (path: string, init?: RequestInit) => new Request(`astrolabe://app${path}`, init);

describe("static files", () => {
  it("serves index.html at / with CSP and nosniff", async () => {
    const res = await handler().handle(req("/"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>app</html>");
    expect(res.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("serves assets with their type", async () => {
    const res = await handler().handle(req("/assets/a.js"));
    expect(res.headers.get("content-type")).toContain("text/javascript");
  });

  it.each([
    "/../secret.txt",
    "/%2e%2e/secret.txt",
    "/assets/..%2f..%2fsecret.txt",
    "/a%5c..%5csecret.txt",
    "/%00",
  ])("refuses path %s", async (path) => {
    const res = await handler().handle(req(path));
    expect([400, 404]).toContain(res.status);
    expect(await res.text()).not.toContain("secret");
  });

  it("answers 404 for a missing file and for a folder", async () => {
    expect((await handler().handle(req("/nope.js"))).status).toBe(404);
    expect((await handler().handle(req("/assets"))).status).toBe(404);
  });
});

describe("api proxy", () => {
  it("adds the token and forwards only whitelisted headers", async () => {
    const { handle, upstream } = handler();
    const res = await handle(
      req("/api/runs?x=1", {
        method: "POST",
        body: '{"a":1}',
        headers: {
          "content-type": "application/json",
          cookie: "evil",
          authorization: "Bearer page",
        },
      }),
    );
    expect(res.status).toBe(200);
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(url).toBe("http://127.0.0.1:47615/api/runs?x=1");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("does not forward the MCP endpoint or other paths", async () => {
    const { handle, upstream } = handler();
    expect((await handle(req("/mcp", { method: "POST", body: "{}" }))).status).toBe(405);
    expect((await handle(req("/mcp"))).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("forwards DELETE (removing a comment) and refuses other methods", async () => {
    const { handle, upstream } = handler();
    await handle(req("/api/guides/g/comments/c", { method: "DELETE" }));
    expect(upstream).toHaveBeenCalledWith(
      expect.stringContaining("/api/guides/g/comments/c"),
      expect.objectContaining({ method: "DELETE" }),
    );
    const res = await handler().handle(req("/api/runs/x", { method: "PUT" }));
    expect(res.status).toBe(405);
  });

  it("reports 503 while the server is not running", async () => {
    const res = await handler({ ready: false }).handle(req("/api/health"));
    expect(res.status).toBe(503);
  });

  it("reports 502 with the cause when the server cannot be reached", async () => {
    const res = await handler({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }).handle(req("/api/health"));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("ECONNREFUSED");
  });

  it("passes server errors through with their status", async () => {
    const res = await handler({
      fetch: async () => new Response('{"error":{"code":"unauthorized"}}', { status: 401 }),
    }).handle(req("/api/runs/x"));
    expect(res.status).toBe(401);
  });

  it("rejects a body over the limit", async () => {
    const res = await handler().handle(
      req("/api/runs", { method: "POST", body: "x".repeat(1_000_001) }),
    );
    expect(res.status).toBe(413);
  });

  it("forwards only whitelisted response headers", async () => {
    const res = await handler({
      fetch: async () =>
        new Response("# Guide", {
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "cache-control": "no-store",
            "set-cookie": "a=b",
            "access-control-allow-origin": "*",
            location: "https://example.com",
          },
        }),
    }).handle(req("/api/guides/g1/markdown"));
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("api proxy: content-disposition", () => {
  const withDisposition = (value: string) =>
    handler({
      fetch: async () =>
        new Response("# Guide", {
          headers: { "content-type": "text/markdown", "content-disposition": value },
        }),
    }).handle(req("/api/guides/g1/markdown"));

  it.each([
    'attachment; filename="Frost-Witch_Act-1.md"',
    'attachment; filename="guide.md"',
    'attachment; filename="stage-endgame.build"',
  ])("forwards the export file name %s", async (value) => {
    const res = await withDisposition(value);
    expect(res.headers.get("content-disposition")).toBe(value);
  });

  it.each([
    ["path traversal", 'attachment; filename="../../evil.md"'],
    ["a slash", 'attachment; filename="dir/evil.md"'],
    ["a backslash", 'attachment; filename="..\\evil.md"'],
    ["another extension", 'attachment; filename="evil.exe"'],
    ["a double extension", 'attachment; filename="evil.exe.md"'],
    ["no extension", 'attachment; filename="evil"'],
    ["an empty stem", 'attachment; filename=".md"'],
    ["inline", 'inline; filename="guide.md"'],
    ["an unquoted name", "attachment; filename=guide.md"],
    ["filename*", "attachment; filename*=UTF-8''evil.md"],
    ["a second parameter", "attachment; filename=\"guide.md\"; filename*=UTF-8''evil.exe"],
    ["spaces", 'attachment; filename="my guide.md"'],
    ["non-ASCII", 'attachment; filename="gu\u00efde.md"'],
    ["a quote", 'attachment; filename="gui"de.md"'],
    ["surrounding text", 'xattachment; filename="guide.md"'],
    ["an overlong name", `attachment; filename="${"a".repeat(201)}.md"`],
  ])("drops a value with %s", async (_label, value) => {
    const res = await withDisposition(value);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(await res.text()).toBe("# Guide");
  });

  it("accepts a name at the length limit", async () => {
    const value = `attachment; filename="${"a".repeat(200)}.md"`;
    expect((await withDisposition(value)).headers.get("content-disposition")).toBe(value);
  });

  it.each([
    'attachment; filename="a.md"\r\nset-cookie: x=y',
    'attachment; filename="a.md"\n',
    'attachment; filename="a\r.md"',
    'attachment; filename="a.md"\0',
  ])("rejects CR, LF and NUL in the value itself (%j)", (value) => {
    // Headers refuses such values already; the filter must not rely on that.
    expect(safeContentDisposition(value)).toBeUndefined();
  });

  it("logs a dropped value so a missing file name is not silent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await withDisposition('attachment; filename="../evil.md"');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("content-disposition"));
    warn.mockRestore();
  });
});
