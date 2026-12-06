import { useEffect, useState } from "react";
import { Button, Callout, Panel } from "@astrolabe/ui";
import { useMcpReach } from "../api/claude-status";
import { getDesktopBridge, type ActionResult } from "../desktop/bridge";
import { copyText } from "../desktop/copy-text";
import { PageHeader } from "../shell/PageHeader";
import { Step } from "./ClaudeConnectionStatus";

/** Remembers that the player has seen or finished the setup, so the start page stops offering it. */
export const SETUP_SEEN_KEY = "astrolabe.claudeSetupSeen";

export function markSetupSeen(): void {
  try {
    window.localStorage.setItem(SETUP_SEEN_KEY, "1");
  } catch {
    // Nothing to do: remembering it is a convenience only.
  }
}

export function setupSeen(): boolean {
  try {
    return window.localStorage.getItem(SETUP_SEEN_KEY) === "1";
  } catch {
    return true; // storage blocked: do not nag on every start
  }
}

/** What the player writes in a new Claude chat to prove the connection; no run is needed. */
export const TEST_SENTENCE =
  "Use the Astrolabe tools: list which tools you can call, and say hello when it works.";

type Way = "desktop" | "code";

/**
 * First start guide for the Claude connection: install the extension (or register the Claude Code
 * command), try it in a chat and watch the connection turn green. It only reports what the local
 * server saw: Astrolabe never touches the player's Claude login.
 */
export function SetupPage() {
  const bridge = getDesktopBridge();
  const [way, setWay] = useState<Way>("desktop");
  const [note, setNote] = useState<ActionResult | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const mcp = useMcpReach(bridge !== undefined);
  const reached = mcp.kind === "reached";
  useEffect(() => {
    if (reached) markSetupSeen();
  }, [reached]);

  if (bridge === undefined) {
    return (
      <div className="page">
        <PageHeader
          kicker="Setup"
          title="Connect Claude"
          subtitle="Astrolabe plans builds together with Claude on your computer."
        />
        <Callout tone="warning" title="Setup needs the desktop app">
          Open Astrolabe from its installer or the desktop shortcut to connect Claude.
        </Callout>
      </div>
    );
  }

  const act = (action: () => Promise<ActionResult>): void => {
    setBusy(true);
    setProblem(undefined);
    action().then(
      (result) => {
        setNote(result);
        setBusy(false);
      },
      (error: unknown) => {
        setProblem(error instanceof Error ? error.message : "That did not work.");
        setBusy(false);
      },
    );
  };
  const copyTest = (): void => {
    copyText(TEST_SENTENCE).then(
      () => {
        setProblem(undefined);
        setCopied(true);
      },
      () => setProblem("The sentence could not be copied. Select and copy it by hand."),
    );
  };

  return (
    <div className="page">
      <PageHeader
        kicker="Setup"
        title="Connect Claude"
        subtitle="Astrolabe plans builds together with Claude on your computer. You need Claude Desktop or Claude Code with your own Claude account; Astrolabe never asks for your Claude login."
      />
      <Panel title="How do you use Claude?" variant="recessed">
        <div className="setup-ways">
          <Button
            variant={way === "desktop" ? "primary" : "secondary"}
            aria-pressed={way === "desktop"}
            onClick={() => setWay("desktop")}
          >
            Claude Desktop
          </Button>
          <Button
            variant={way === "code" ? "primary" : "secondary"}
            aria-pressed={way === "code"}
            onClick={() => setWay("code")}
          >
            Claude Code
          </Button>
        </div>
      </Panel>
      <ol className="setup-steps">
        {way === "desktop" ? (
          <>
            <Step
              state={note?.ok === true || reached ? "done" : "current"}
              title="Add the extension"
            >
              Astrolabe opens the extension file. Open it with Claude Desktop and confirm.
              <br />
              <Button
                size="sm"
                busy={busy}
                onClick={() => act(() => bridge.installClaudeExtension())}
              >
                Install Claude extension
              </Button>
            </Step>
            <Step
              state={reached ? "done" : note?.ok === true ? "current" : "todo"}
              title="Restart Claude Desktop and try it"
            >
              Quit Claude Desktop completely and open it again, start a new chat and send this
              sentence. Astrolabe notices as soon as Claude calls it.
              <br />
              <code>{TEST_SENTENCE}</code>{" "}
              <Button size="sm" variant="secondary" onClick={copyTest}>
                {copied ? "Copied" : "Copy sentence"}
              </Button>
            </Step>
          </>
        ) : (
          <>
            <Step
              state={note?.ok === true || reached ? "done" : "current"}
              title="Register Astrolabe"
            >
              Astrolabe copies one command to your clipboard. Paste it in a terminal once.
              <br />
              <Button
                size="sm"
                busy={busy}
                onClick={() => act(() => bridge.copyClaudeCodeCommand())}
              >
                Copy Claude Code command
              </Button>
            </Step>
            <Step
              state={reached ? "done" : note?.ok === true ? "current" : "todo"}
              title="Start Claude Code and try it"
            >
              Start <code>claude</code> in any folder and send this sentence.
              <br />
              <code>{TEST_SENTENCE}</code>{" "}
              <Button size="sm" variant="secondary" onClick={copyTest}>
                {copied ? "Copied" : "Copy sentence"}
              </Button>
            </Step>
          </>
        )}
        <Step state={reached ? "done" : "todo"} title="Claude is connected">
          {reached
            ? "Claude has called Astrolabe. You are ready."
            : mcp.kind === "error"
              ? "The check did not work. See the note below."
              : "Waiting for Claude’s first call. This page checks every few seconds."}
        </Step>
      </ol>
      {note === undefined ? null : (
        <Callout
          tone={note.ok ? "info" : "warning"}
          title={note.ok ? "Done" : "That did not work"}
          live
        >
          {note.message}
        </Callout>
      )}
      {problem === undefined ? null : (
        <Callout tone="danger" title="Something went wrong" live>
          {problem}
        </Callout>
      )}
      {mcp.kind === "error" ? (
        <Callout tone="warning" title="The connection check failed" live>
          {mcp.message}
        </Callout>
      ) : null}
      {reached ? (
        <Callout tone="success" title="You are ready" live>
          Plan your first build now.{" "}
          <Button size="sm" variant="primary" onClick={() => (window.location.hash = "#/plan")}>
            Plan with Claude
          </Button>
        </Callout>
      ) : (
        <p>
          Stuck? <a href="#/plan">Plan with Claude</a> shows the same steps with more detail while a
          run waits for Claude.
        </p>
      )}
    </div>
  );
}
