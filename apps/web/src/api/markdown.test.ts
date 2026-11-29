import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client";
import { loadGuideMarkdown, markdownFileNameOf } from "./markdown";

const GUIDE_ID = "00000000-0000-4000-8000-000000000001";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("markdownFileNameOf", () => {
  it("takes the quoted or plain file name", () => {
    expect(markdownFileNameOf('attachment; filename="Fixture_Skill.md"')).toBe("Fixture_Skill.md");
    expect(markdownFileNameOf("attachment; filename=Fixture-Skill.md")).toBe("Fixture-Skill.md");
  });

  it("falls back to guide.md without a header or a safe name", () => {
    expect(markdownFileNameOf(null)).toBe("guide.md");
    expect(markdownFileNameOf("attachment")).toBe("guide.md");
    expect(markdownFileNameOf('attachment; filename="../evil.md"')).toBe("guide.md");
    expect(markdownFileNameOf('attachment; filename="run.exe"')).toBe("guide.md");
    expect(markdownFileNameOf('attachment; filename=".md"')).toBe("guide.md");
    expect(markdownFileNameOf(`attachment; filename="${"a".repeat(200)}.md"`)).toBe("guide.md");
  });
});

describe("loadGuideMarkdown", () => {
  it("asks the server and returns its text with the file name it sent", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(() =>
      Promise.resolve(
        new Response("# Guide\n", {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "content-disposition": 'attachment; filename="Fixture_Skill.md"',
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadGuideMarkdown(GUIDE_ID)).resolves.toEqual({
      fileName: "Fixture_Skill.md",
      text: "# Guide\n",
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`/api/guides/${GUIDE_ID}/markdown`]);
  });

  it("names the file guide.md when the answer has no Content-Disposition", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("# Guide\n", { status: 200, headers: { "content-type": "text/markdown" } }),
      ),
    );
    await expect(loadGuideMarkdown(GUIDE_ID)).resolves.toMatchObject({ fileName: "guide.md" });
  });

  it("throws the server's code and message", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "unknown_run", message: "No stored guide x." } }),
          { status: 404 },
        ),
      ),
    );
    const error = await loadGuideMarkdown(GUIDE_ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: "unknown_run",
      message: "No stored guide x.",
      status: 404,
    });
  });

  it("names the HTTP status when the error answer is not understood", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("oops", { status: 401 })));
    const error = await loadGuideMarkdown(GUIDE_ID).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: undefined, message: "The server answered HTTP 401." });
  });

  it("refuses a 200 that is not Markdown or is empty instead of saving it", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }),
      ),
    );
    await expect(loadGuideMarkdown(GUIDE_ID)).rejects.toMatchObject({ status: 502 });
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("  \n", { status: 200, headers: { "content-type": "text/markdown" } }),
      ),
    );
    await expect(loadGuideMarkdown(GUIDE_ID)).rejects.toMatchObject({ status: 502 });
  });
});
