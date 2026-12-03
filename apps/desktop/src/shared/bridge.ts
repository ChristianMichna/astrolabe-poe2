/*
 * Contract between the Electron main process and the frontend (apps/web) over
 * the preload bridge. The renderer never receives the access token, file
 * paths or stack traces: only what is listed here. apps/web keeps a
 * structural copy of these types (apps/web/src/desktop/bridge.ts).
 */

export type ServerState =
  | { readonly state: "starting" }
  | {
      readonly state: "ready";
      readonly port: number;
      readonly calcEngine: "fake" | "pob" | "none";
      /** Set when calcEngine is "none": why planning is unavailable. */
      readonly catalogOnlyReason?: string;
      readonly dataReleaseId: string;
    }
  | { readonly state: "failed"; readonly message: string };

export type UpdateState =
  | { readonly state: "disabled"; readonly reason: string }
  /** `checkedAt` (ISO time) is set once a check found no newer version: the app is up to date. */
  | { readonly state: "idle"; readonly checkedAt?: string }
  | { readonly state: "checking" }
  | { readonly state: "downloading"; readonly version: string; readonly percent: number }
  | { readonly state: "ready"; readonly version: string }
  | { readonly state: "failed"; readonly message: string };

/** Game data (catalog) updates: new patches arrive as data releases, not as app updates. */
export type DataState =
  | { readonly state: "disabled"; readonly reason: string }
  | { readonly state: "idle" }
  | { readonly state: "checking" }
  | { readonly state: "downloading"; readonly releaseId: string }
  /** Installed and verified; used after the next start. */
  | { readonly state: "ready"; readonly releaseId: string }
  | { readonly state: "failed"; readonly message: string };

/**
 * Whether a newer game patch is out than the game data in use (F-01, Day 0). Read from the notice
 * the project's patch watcher publishes; the app never asks the game's servers itself.
 */
export type PatchState =
  | { readonly state: "disabled"; readonly reason: string }
  /** Not checked yet or the server is not running. */
  | { readonly state: "unknown" }
  /** The patch watcher's notice is not published (yet), so a new patch would go unnoticed. */
  | { readonly state: "unpublished" }
  | { readonly state: "current"; readonly gamePatch: string }
  | {
      readonly state: "behind";
      /** The patch that is out. */
      readonly gamePatch: string;
      /** The patch the numbers in the app are for. */
      readonly dataGameVersion: string;
      /**
       * `awaiting-pob`: Path of Building has no release for the patch yet; `awaiting-data-release`:
       * game data for it is being prepared; `available`: published, the data check fetches it;
       * `restart`: downloaded, used after a restart.
       */
      readonly reason: "awaiting-pob" | "awaiting-data-release" | "available" | "restart";
    }
  /** The notice is too old to rely on (the watcher may have stopped). */
  | { readonly state: "stale"; readonly checkedAt: string }
  | { readonly state: "failed"; readonly message: string };

export interface AppStatus {
  readonly appVersion: string;
  readonly server: ServerState;
  readonly update: UpdateState;
  readonly data: DataState;
  readonly patch: PatchState;
}

export interface OpenClaudeResult {
  readonly sessionCode: string;
  readonly expiresAt: string;
  /** The sentence that was copied to the clipboard. */
  readonly startSentence: string;
  /** False when Claude Desktop could not be opened; the sentence is still copied. */
  readonly claudeDesktopOpened: boolean;
  /** Plain-language reason when `claudeDesktopOpened` is false. */
  readonly notOpenedReason?: string;
}

export interface ActionResult {
  readonly ok: boolean;
  /** Plain-language explanation, always present when `ok` is false. */
  readonly message: string;
}

/** What a notification is about. The text is fixed in the main process; the page sends only the kind. */
export type NotifyKind = "run-finished" | "run-question" | "run-failed";

/** Whether the player's Path of Exile account is set up for the gear import (F-29). Never holds the cookie. */
export interface PoeAccountStatus {
  readonly enabled: boolean;
  /** False where the system cannot encrypt secrets: then no cookie can be saved. */
  readonly encryptionAvailable: boolean;
  readonly configured: boolean;
  readonly accountName?: string;
  /** Set while pathofexile.com asked for a pause. */
  readonly blockedUntil?: string;
  /** Set when the stored account cannot be read; it can then only be deleted. */
  readonly storeProblem?: string;
}

export interface PoeCharacter {
  readonly name: string;
  readonly league?: string;
  readonly className?: string;
  readonly level?: number;
}

export interface PoeGearItem {
  /** The account's slot id (`Helm`, `BodyArmour`, `Weapon` …), as pathofexile.com names it. */
  readonly slot: string;
  readonly name?: string;
  readonly baseType: string;
  readonly rarity?: "normal" | "magic" | "rare" | "unique";
  readonly itemLevel?: number;
  readonly implicit: readonly string[];
  readonly explicit: readonly string[];
  /** Mod lists of the item this version does not read (the gear is then incomplete). */
  readonly unreadKeys?: readonly string[];
}

export interface PoeGear {
  readonly character: string;
  readonly items: readonly PoeGearItem[];
}

export interface DesktopBridge {
  getStatus(): Promise<AppStatus>;
  /** Subscribes to status changes; returns the unsubscribe function. */
  onStatus(listener: (status: AppStatus) => void): () => void;
  /** Issues a session code for the run, copies the start sentence and opens Claude Desktop. */
  openClaude(runId: string): Promise<OpenClaudeResult>;
  /** Copies the `claude mcp add ...` command (with the access token) to the clipboard. */
  copyClaudeCodeCommand(): Promise<ActionResult>;
  /** Opens the bundled Claude Desktop extension (.mcpb) for installation. */
  installClaudeExtension(): Promise<ActionResult>;
  checkForUpdates(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  /** Looks for a new game data release now. */
  checkForData(): Promise<ActionResult>;
  /** Restarts the app so that a downloaded data release is used. */
  restartForData(): Promise<ActionResult>;
  /** Shows a Windows notification when the window is in the background (nothing otherwise). */
  notify(kind: NotifyKind): Promise<void>;
  /** Gear import from the player's own account (F-29); the cookie never leaves the main process. */
  poeAccountStatus(): Promise<PoeAccountStatus>;
  /** Stores the account name and cookie encrypted; rejects with the reason (never the value). */
  poeAccountSave(entry: { accountName: string; sessionId: string }): Promise<PoeAccountStatus>;
  poeAccountClear(): Promise<PoeAccountStatus>;
  poeAccountCharacters(): Promise<PoeCharacter[]>;
  poeAccountGear(character: string): Promise<PoeGear>;
}

export const IPC = {
  getStatus: "astrolabe:status:get",
  statusChanged: "astrolabe:status:changed",
  openClaude: "astrolabe:claude:open",
  copyClaudeCodeCommand: "astrolabe:claude:copy-command",
  installClaudeExtension: "astrolabe:claude:install-extension",
  checkForUpdates: "astrolabe:update:check",
  installUpdate: "astrolabe:update:install",
  checkForData: "astrolabe:data:check",
  restartForData: "astrolabe:data:restart",
  notify: "astrolabe:notify",
  poeAccountStatus: "astrolabe:poe-account:status",
  poeAccountSave: "astrolabe:poe-account:save",
  poeAccountClear: "astrolabe:poe-account:clear",
  poeAccountCharacters: "astrolabe:poe-account:characters",
  poeAccountGear: "astrolabe:poe-account:gear",
} as const;
