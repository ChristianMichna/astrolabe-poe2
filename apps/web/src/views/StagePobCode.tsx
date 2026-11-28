import { useEffect, useRef, useState } from "react";
import { Button, Callout } from "@astrolabe/ui";
import { loadStagePobCode, type StagePobCode } from "../api/pob-code";

/*
 * "Open this stage in Path of Building": the server's PoB exports the stage's build
 * on request (it costs engine time, so not before the reader asks). The code is
 * shown in a read-only field as well as copied, because the clipboard can be
 * refused; then the field is selected for Ctrl+C.
 */

type CopyState = "idle" | "copied" | "refused";

/** Copies with the Clipboard API and, where that is refused, with the selected field. */
async function copyFrom(field: HTMLTextAreaElement, text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The Clipboard API is refused (permission or no secure context): copy the selection instead.
    field.focus();
    field.select();
    return document.execCommand("copy");
  }
}

export function StagePobCodeExport({ guideId, stageKey }: { guideId: string; stageKey: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<StagePobCode | undefined>(undefined);
  const [copy, setCopy] = useState<CopyState>("idle");
  const field = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const doCopy = (code: string) => {
    const target = field.current;
    if (target === null) return;
    copyFrom(target, code)
      .then((ok) => {
        setCopy(ok ? "copied" : "refused");
        if (!ok) target.select();
      })
      .catch(() => {
        setCopy("refused");
        target.select();
      });
  };

  const load = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProblem(undefined);
    setCopy("idle");
    loadStagePobCode(guideId, stageKey, controller.signal)
      .then((answer) => {
        if (controller.signal.aborted) return;
        setResult(answer);
        setBusy(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setBusy(false);
        setProblem(error instanceof Error ? error.message : "The export failed.");
      });
  };

  return (
    <div className="pob-code">
      <h3>In Path of Building</h3>
      {result === undefined ? (
        <>
          <p className="pob-code__hint">
            Get this stage as a Path of Building code: the same build the numbers of this stage were
            calculated on.
          </p>
          <div>
            <Button size="sm" onClick={load} busy={busy}>
              {busy ? "Exporting…" : "Get Path of Building code"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <label className="pob-code__field">
            <span>
              Path of Building code · {result.label} · PoB {result.pobVersion}
            </span>
            <textarea
              ref={field}
              readOnly
              rows={3}
              value={result.code}
              spellCheck={false}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <div className="pob-code__actions">
            <Button size="sm" variant="primary" onClick={() => doCopy(result.code)}>
              Copy code
            </Button>
            <p className="pob-code__status" role="status">
              {copy === "copied"
                ? "Copied. Paste it into Path of Building under Import/Export Build."
                : copy === "refused"
                  ? "The app may not use the clipboard. The code is selected: press Ctrl+C."
                  : ""}
            </p>
          </div>
        </>
      )}
      {problem === undefined ? null : (
        <Callout tone="danger" title="The Path of Building code could not be created" live>
          {problem}
        </Callout>
      )}
    </div>
  );
}
