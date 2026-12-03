import { join } from "node:path";
import { z } from "zod";
import type {
  ActionResult,
  AppStatus,
  OpenClaudeResult,
  PoeAccountStatus,
  PoeCharacter,
  PoeGear,
} from "../shared/bridge.js";
import { buildClaudeCodeCommand, buildStartSentence, openClaudeDesktop } from "./claude.js";
import type { DesktopConfig } from "./config.js";
import type { DataSyncController } from "./data-sync.js";
import type { PatchCheckController } from "./patch-check.js";
import type { UpdateController } from "./updater.js";

/** How long the Claude Code command (with token) may stay on the clipboard. */
const CLIPBOARD_CLEAR_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const ServerError = z.object({ error: z.object({ message: z.string() }) });
const NotifyKindArg = z.enum(["run-finished", "run-question", "run-failed"]);
const NOTIFICATION_TEXT: Record<z.infer<typeof NotifyKindArg>, string> = {
  "run-finished": "Your guide is ready.",
  "run-question": "Claude has a question for you.",
  "run-failed": "The run stopped with an error. Open Astrolabe to see why.",
};
const RunIdArg = z.string().min(1).max(100);
const SessionCodeReply = z.object({ sessionCode: z.string().min(1), expiresAt: z.iso.datetime() });

export interface HandlerDeps {
  config: DesktopConfig;
  getStatus(): AppStatus;
  /** Server URL and token once the server runs. */
  server(): { url: string; token: string } | undefined;
  fetch: typeof fetch;
  clipboardWrite(text: string): void;
  clipboardRead(): string | Promise<string>;
  openExternal(url: string): Promise<void>;
  /** Shows a file selected in the file manager (Explorer on Windows). */
  revealPath(path: string): void;
  /** Copies a file, creating the target folder; rejects with the cause. */
  copyFile(from: string, to: string): Promise<void>;
  /** Folder the user finds easily (Documents), where the extension file is placed. */
  documentsDir(): string;
  extensionPath: string;
  updates(): UpdateController | undefined;
  /** Game data sync; undefined when switched off. */
  dataSync?(): DataSyncController | undefined;
  /** Game patch check; undefined when switched off. Its result shows in the status, not here. */
  patchCheck?(): PatchCheckController | undefined;
  /** Shows a system notification; undefined when the system cannot (nothing is shown then). */
  showNotification?(title: string, body: string): void;
  /** Whether the app window is in front. */
  windowFocused?(): boolean;
  /** Gear import from the player's account (F-29); undefined when switched off. */
  poeAccount?: {
    status(): Promise<PoeAccountStatus>;
    save(entry: unknown): Promise<void>;
    clear(): Promise<void>;
    listCharacters(): Promise<PoeCharacter[]>;
    gear(character: unknown): Promise<PoeGear>;
  };
  /** Restarts the whole app (the new data release is read at start). */
  relaunch?(): void;
}

/** The actions the renderer may trigger. Arguments are validated here, not trusted. */
export function createHandlers(deps: HandlerDeps) {
  const poeAccount = () => {
    if (deps.poeAccount === undefined) throw new Error("The account import is not available.");
    return deps.poeAccount;
  };
  return {
    getStatus: (): AppStatus => deps.getStatus(),

    async openClaude(runIdArg: unknown): Promise<OpenClaudeResult> {
      const runId = RunIdArg.parse(runIdArg);
      const server = deps.server();
      if (server === undefined) throw new Error("The local server is not running.");
      const response = await deps.fetch(
        `${server.url}/api/runs/${encodeURIComponent(runId)}/session-code`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${server.token}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        const detail = await response.json().catch(() => undefined);
        const message = ServerError.safeParse(detail);
        throw new Error(
          `The server refused to issue a session code: ${message.success ? message.data.error.message : `HTTP ${response.status}`}`,
        );
      }
      const parsed = SessionCodeReply.safeParse(await response.json());
      if (!parsed.success) throw new Error("The server sent an unexpected session code answer.");
      const issued = parsed.data;
      const startSentence = buildStartSentence(
        deps.config.claude.startSentence,
        issued.sessionCode,
      );
      deps.clipboardWrite(startSentence);
      const outcome = await openClaudeDesktop(
        deps.openExternal,
        deps.config.claude.desktopUrl,
        deps.config.claude.allowedSchemes,
      );
      return {
        sessionCode: issued.sessionCode,
        expiresAt: issued.expiresAt,
        startSentence,
        claudeDesktopOpened: outcome.opened,
        ...(outcome.reason === undefined ? {} : { notOpenedReason: outcome.reason }),
      };
    },

    copyClaudeCodeCommand(): ActionResult {
      const server = deps.server();
      if (server === undefined) return { ok: false, message: "The local server is not running." };
      const command = buildClaudeCodeCommand(server.url, server.token);
      deps.clipboardWrite(command);
      // The command holds the token: remove it from the clipboard again unless something else was copied.
      const timer = setTimeout(() => {
        void Promise.resolve(deps.clipboardRead())
          .then((current) => {
            if (current === command) deps.clipboardWrite("");
          })
          .catch((error: unknown) => console.error("clipboard clear failed", error));
      }, CLIPBOARD_CLEAR_MS);
      timer.unref();
      return {
        ok: true,
        message:
          "Command copied (it contains your access token and leaves the clipboard after 60 seconds). Paste it into a terminal where Claude Code is installed.",
      };
    },

    async installClaudeExtension(): Promise<ActionResult> {
      // Windows has no default app for .mcpb, so opening the file only shows an "open with"
      // dialog. The file is shown in the file manager instead; the user installs it in Claude.
      const steps =
        'In Claude Desktop open Settings > Extensions and drag the file "astrolabe.mcpb" into the window (or use "Advanced settings" > "Install Extension..."), then confirm.';
      const target = join(deps.documentsDir(), "Astrolabe", "astrolabe.mcpb");
      let shown = target;
      let copied = true;
      try {
        await deps.copyFile(deps.extensionPath, target);
      } catch (error) {
        console.error("extension copy failed", error);
        copied = false;
        shown = deps.extensionPath;
      }
      let revealed = true;
      try {
        deps.revealPath(shown);
      } catch (error) {
        console.error("extension reveal failed", error);
        revealed = false;
      }
      const where = `The file is at ${shown}${revealed ? " (shown in your file manager)" : ""}.`;
      return copied
        ? { ok: true, message: `${where} A file of the same name there was replaced. ${steps}` }
        : {
            ok: false,
            message: `The file could not be copied to your Documents folder. ${where} ${steps}`,
          };
    },

    async checkForUpdates(): Promise<ActionResult> {
      const updates = deps.updates();
      if (updates === undefined) {
        return { ok: false, message: "Updates are only available in the installed app." };
      }
      const outcome = await updates.check();
      if (outcome.result === "failed") {
        return {
          ok: false,
          message: `The update check failed: ${outcome.message ?? "unknown error"}`,
        };
      }
      return {
        ok: true,
        message:
          outcome.result === "already-downloaded"
            ? "An update is already downloaded. Restart to install it."
            : "Checking for updates.",
      };
    },

    installUpdate(): ActionResult {
      const started = deps.updates()?.installNow() ?? false;
      return started
        ? { ok: true, message: "Restarting to install the update." }
        : { ok: false, message: "No downloaded update is waiting." };
    },

    async checkForData(): Promise<ActionResult> {
      const sync = deps.dataSync?.();
      if (sync === undefined) {
        return { ok: false, message: "Game data updates are switched off." };
      }
      // the patch notice is looked at together with the data; its result is the status banner
      const [outcome] = await Promise.all([sync.check(), deps.patchCheck?.()?.check()]);
      if (outcome.result === "failed") {
        return {
          ok: false,
          message: `Looking for new game data failed: ${outcome.message ?? "unknown error"}`,
        };
      }
      const message = {
        installed: "New game data was installed. Restart Astrolabe to use it.",
        "up-to-date": "The game data is up to date.",
        busy: "Already looking for new game data.",
      }[outcome.result];
      return { ok: true, message };
    },

    /** Only while the window is in the background: in front, the page shows the change itself. */
    notify(kindArg: unknown): void {
      const kind = NotifyKindArg.parse(kindArg);
      if (!deps.config.notifications.enabled) return;
      if (deps.windowFocused?.() ?? false) return;
      deps.showNotification?.("Astrolabe", NOTIFICATION_TEXT[kind]);
    },

    poeAccountStatus(): Promise<PoeAccountStatus> {
      // Switched off in the config: the page then shows nothing (no error).
      if (deps.poeAccount === undefined) {
        return Promise.resolve({ enabled: false, encryptionAvailable: false, configured: false });
      }
      return deps.poeAccount.status();
    },
    async poeAccountSave(entry: unknown): Promise<PoeAccountStatus> {
      await poeAccount().save(entry);
      return poeAccount().status();
    },
    async poeAccountClear(): Promise<PoeAccountStatus> {
      await poeAccount().clear();
      return poeAccount().status();
    },
    poeAccountCharacters(): Promise<PoeCharacter[]> {
      return poeAccount().listCharacters();
    },
    poeAccountGear(character: unknown): Promise<PoeGear> {
      return poeAccount().gear(character);
    },

    restartForData(): ActionResult {
      if (deps.getStatus().data.state !== "ready" || deps.relaunch === undefined) {
        return { ok: false, message: "No new game data is waiting." };
      }
      deps.relaunch();
      return { ok: true, message: "Restarting to use the new game data." };
    },
  };
}
