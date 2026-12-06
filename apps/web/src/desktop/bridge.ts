/*
 * Structural copy of the bridge contract in apps/desktop/src/shared/bridge.ts.
 * The Electron preload script exposes it as `window.astrolabe`; in a normal
 * browser it is absent and the app shows the sample data only.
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
      /** The Path of Building version behind the numbers; absent without the real engine. */
      readonly pobVersion?: string;
    }
  | { readonly state: "failed"; readonly message: string };

export type UpdateState =
  | { readonly state: "disabled"; readonly reason: string }
  | { readonly state: "idle"; readonly checkedAt?: string }
  | { readonly state: "checking" }
  | { readonly state: "downloading"; readonly version: string; readonly percent: number }
  | { readonly state: "ready"; readonly version: string }
  | { readonly state: "failed"; readonly message: string };

export type DataState =
  | { readonly state: "disabled"; readonly reason: string }
  | { readonly state: "idle" }
  | { readonly state: "checking" }
  | { readonly state: "downloading"; readonly releaseId: string }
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
  readonly startSentence: string;
  readonly claudeDesktopOpened: boolean;
  readonly notOpenedReason?: string;
}

export interface ActionResult {
  readonly ok: boolean;
  readonly message: string;
}

export type NotifyKind = "run-finished" | "run-question" | "run-failed";

/** One build saved by Path of Building (F-29). */
export interface PobBuildEntry {
  readonly id: string;
  readonly name: string;
  readonly modified: string;
}

export interface PobBuildList {
  readonly found: boolean;
  readonly builds: readonly PobBuildEntry[];
  readonly truncated: boolean;
}

export interface PobBuildFile {
  readonly id: string;
  readonly name: string;
  /** The build as Path of Building code. */
  readonly code: string;
}

export interface DesktopBridge {
  getStatus(): Promise<AppStatus>;
  onStatus(listener: (status: AppStatus) => void): () => void;
  openClaude(runId: string): Promise<OpenClaudeResult>;
  copyClaudeCodeCommand(): Promise<ActionResult>;
  /** Copies text from the main process; the Clipboard API is refused in the app window. */
  copyText(text: string): Promise<ActionResult>;
  installClaudeExtension(): Promise<ActionResult>;
  checkForUpdates(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  checkForData(): Promise<ActionResult>;
  restartForData(): Promise<ActionResult>;
  notify(kind: NotifyKind): Promise<void>;
  pobBuildsList(): Promise<PobBuildList>;
  pobBuildsChooseFolder(): Promise<PobBuildList>;
  pobBuildsRead(id: string): Promise<PobBuildFile>;
}

declare global {
  interface Window {
    astrolabe?: DesktopBridge;
  }
}

/** The bridge when running inside the desktop app, otherwise undefined. */
export function getDesktopBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.astrolabe;
}
