import { z } from "zod";
import { ApiError } from "./client";

/*
 * The finished guide as Markdown (server: GET /api/guides/:guideId/markdown). The text is
 * passed on as the server wrote it; names and numbers in it come from the release and the
 * stored PoB results, never from the app.
 */

const ErrorBody = z.object({
  error: z.object({ code: z.string().optional(), message: z.string() }),
});

/** File name used when the answer names none, or one that is not safe. */
export const MARKDOWN_FALLBACK_FILE_NAME = "guide.md";
/** A plain file name: letters, digits, space, `_`, `-` and `.`, ending in `.md`, no leading dot. */
const SAFE_FILE_NAME = /^[\p{L}\p{N} _-][\p{L}\p{N} _.-]*\.md$/u;
const MAX_FILE_NAME_CHARS = 120;
const QUOTED_FILE_NAME = /filename\s*=\s*"([^"]*)"/i;
const TOKEN_FILE_NAME = /filename\s*=\s*([^;\s]+)/i;

export interface MarkdownExport {
  readonly fileName: string;
  readonly text: string;
}

/** The file name from a Content-Disposition header, or `guide.md` when it has no safe one. */
export function markdownFileNameOf(contentDisposition: string | null): string {
  if (contentDisposition === null) return MARKDOWN_FALLBACK_FILE_NAME;
  const match =
    QUOTED_FILE_NAME.exec(contentDisposition) ?? TOKEN_FILE_NAME.exec(contentDisposition);
  const name = match?.[1]?.trim() ?? "";
  return name.length <= MAX_FILE_NAME_CHARS && SAFE_FILE_NAME.test(name)
    ? name
    : MARKDOWN_FALLBACK_FILE_NAME;
}

export async function loadGuideMarkdown(
  guideId: string,
  signal?: AbortSignal,
): Promise<MarkdownExport> {
  const response = await fetch(`/api/guides/${encodeURIComponent(guideId)}/markdown`, {
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
      parsed.success && parsed.data.error.code !== undefined
        ? { code: parsed.data.error.code }
        : undefined,
    );
  }
  // a 200 that is not Markdown (e.g. an HTML fallback page) or is empty must not be saved as a guide
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("text/markdown")) {
    throw new ApiError(
      `The server answered with ${contentType || "no content type"}, not Markdown.`,
      502,
    );
  }
  const text = await response.text();
  if (text.trim() === "") {
    throw new ApiError("The server answered with an empty Markdown export.", 502);
  }
  return {
    fileName: markdownFileNameOf(response.headers.get("content-disposition")),
    text,
  };
}
