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

/** Whether the player's Path of Exile account is set up for the gear import (F-29). Never holds the cookie. */
export interface PoeAccountStatus {
  readonly enabled: boolean;
  readonly encryptionAvailable: boolean;
  readonly configured: boolean;
  readonly accountName?: string;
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
  onStatus(listener: (status: AppStatus) => void): () => void;
  openClaude(runId: string): Promise<OpenClaudeResult>;
  copyClaudeCodeCommand(): Promise<ActionResult>;
  installClaudeExtension(): Promise<ActionResult>;
  checkForUpdates(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  checkForData(): Promise<ActionResult>;
  restartForData(): Promise<ActionResult>;
  notify(kind: NotifyKind): Promise<void>;
  poeAccountStatus(): Promise<PoeAccountStatus>;
  poeAccountSave(entry: { accountName: string; sessionId: string }): Promise<PoeAccountStatus>;
  poeAccountClear(): Promise<PoeAccountStatus>;
  poeAccountCharacters(): Promise<PoeCharacter[]>;
  poeAccountGear(character: string): Promise<PoeGear>;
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
