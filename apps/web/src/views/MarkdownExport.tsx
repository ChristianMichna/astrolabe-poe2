import { useEffect, useRef, useState } from "react";
import { Button, Callout } from "@astrolabe/ui";
import { ApiError } from "../api/client";
import { loadGuideMarkdown, type MarkdownExport } from "../api/markdown";

interface Problem {
  readonly code: string | undefined;
  readonly message: string;
}

function save(file: MarkdownExport): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.click();
  // The save starts synchronously on click; the URL is not needed afterwards.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Saves a finished guide as a Markdown file; a refused export shows the server's code and reason. */
export function MarkdownExportButton({ guideId }: { guideId: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const run = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProblem(undefined);
    loadGuideMarkdown(guideId, controller.signal)
      .then((file) => {
        if (controller.signal.aborted) return;
        save(file);
        setBusy(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setBusy(false);
        setProblem({
          code: error instanceof ApiError ? error.code : undefined,
          message: error instanceof Error ? error.message : "The export failed.",
        });
      });
  };

  return (
    <div>
      <Button size="sm" onClick={run} disabled={busy}>
        {busy ? "Exporting…" : "Export Markdown"}
      </Button>
      {problem === undefined ? null : (
        <Callout tone="danger" title="The Markdown file could not be created" live>
          {problem.code === undefined ? null : (
            <>
              <code>{problem.code}</code>{" "}
            </>
          )}
          <span>{problem.message}</span>
        </Callout>
      )}
    </div>
  );
}
