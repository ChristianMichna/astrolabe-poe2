import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { PoeAccountStatus, PoeCharacter, PoeGear, PoeGearItem } from "../shared/bridge.js";

/*
 * The player's current gear from their own Path of Exile account (F-29), read with the POESESSID
 * session cookie the way Path of Building's older character import did.
 *
 * The cookie is a GGG credential (it gives almost complete access to the account) and GGG advises
 * against handing it to tools, so this module keeps it as small and closed as it can:
 * - it is stored only encrypted by the operating system (Electron safeStorage); where that is not
 *   available, saving is refused, never done in plain text;
 * - it lives only in this (main) process: the page can save, delete and ask whether one is stored,
 *   but never read it, and it never goes to the local server, the MCP endpoint or any model;
 * - it is sent only to the one host in the config, over https, with redirects switched off;
 * - it is never logged: error texts here never contain a request header or the cookie value.
 * Requests are spaced and a 429 stops all further requests until the time GGG names.
 */

export interface PoeAccountSettings {
  readonly enabled: boolean;
  /** `https://www.pathofexile.com`; the only host the cookie is ever sent to. */
  readonly baseUrl: string;
  readonly realm: string;
  /** Paths on `baseUrl` that list an account's characters and give one character's items. */
  readonly charactersPath: string;
  readonly itemsPath: string;
  readonly userAgent: string;
  readonly minRequestIntervalMs: number;
  readonly requestTimeoutMs: number;
  readonly maxCharacters: number;
  readonly maxItems: number;
}

/** What the OS-backed encryption of Electron offers (injected, so tests need no Electron). */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

const StoredAccount = z.object({
  accountName: z.string().min(1),
  /** The cookie, encrypted by the OS, base64. */
  cookie: z.string().min(1),
});

/** Account names look like `Name#1234`; the cookie is a plain token of letters and digits. */
const AccountNameArg = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[^\s#/\\?&=]+#\d{4,5}$/, "The account name looks like Name#1234.");
const SessionIdArg = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{16,128}$/, "The session cookie is 16 to 128 letters and digits.");
const SaveArg = z.object({ accountName: AccountNameArg, sessionId: SessionIdArg }).strict();
const CharacterNameArg = z.string().trim().min(1).max(64);

const RawCharacter = z
  .object({
    name: z.string().min(1),
    league: z.string().optional(),
    class: z.string().optional(),
    level: z.number().optional(),
  })
  .loose();
const RawProperty = z.object({ name: z.string().optional() }).loose();
const RawItem = z
  .object({
    inventoryId: z.string().min(1),
    name: z.string().optional(),
    typeLine: z.string().optional(),
    baseType: z.string().optional(),
    frameType: z.number().optional(),
    ilvl: z.number().optional(),
    properties: z.array(RawProperty).optional(),
    implicitMods: z.array(z.string()).optional(),
    explicitMods: z.array(z.string()).optional(),
    enchantMods: z.array(z.string()).optional(),
    runeMods: z.array(z.string()).optional(),
    craftedMods: z.array(z.string()).optional(),
    fracturedMods: z.array(z.string()).optional(),
    desecratedMods: z.array(z.string()).optional(),
  })
  .loose();

const READ_MOD_KEYS: ReadonlySet<string> = new Set([
  "implicitMods",
  "explicitMods",
  "enchantMods",
  "runeMods",
  "craftedMods",
  "fracturedMods",
  "desecratedMods",
]);
const RARITY = ["normal", "magic", "rare", "unique"] as const;

/** "[Fire|Fire Damage]" and "[Fire]" in a mod line read as their shown word. */
export function plainModLine(line: string): string {
  return line.replace(/\[([^\]|]*)\|([^\]]*)\]/g, "$2").replace(/\[([^\]|]*)\]/g, "$1");
}

/** A PoE account error the page can show as it is; never holds the cookie. */
export class PoeAccountError extends Error {
  override readonly name = "PoeAccountError";
}

export class PoeAccount {
  private blockedUntil = 0;
  private lastRequestAt = 0;
  private pending = 0;
  /** Requests go one after the other, so the spacing holds however often the page asks. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: {
      settings: PoeAccountSettings;
      /** Where the encrypted cookie is kept. */
      storePath: string;
      cipher: SecretCipher;
      fetch: typeof fetch;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  async status(): Promise<PoeAccountStatus> {
    const encryptionAvailable = this.deps.cipher.isAvailable();
    let stored: z.infer<typeof StoredAccount> | undefined;
    let storeProblem: string | undefined;
    try {
      stored = await this.readStored();
    } catch (error) {
      // A damaged store must stay visible and deletable, not lock the page out.
      if (!(error instanceof PoeAccountError)) throw error;
      storeProblem = error.message;
    }
    const blockedUntil = await this.loadBlockedUntil();
    return {
      enabled: this.deps.settings.enabled,
      encryptionAvailable,
      configured: stored !== undefined,
      ...(stored === undefined ? {} : { accountName: stored.accountName }),
      ...(storeProblem === undefined ? {} : { storeProblem }),
      ...(blockedUntil > this.now() ? { blockedUntil: new Date(blockedUntil).toISOString() } : {}),
    };
  }

  /** Stores the cookie encrypted. Without OS encryption nothing is stored. */
  async save(arg: unknown): Promise<void> {
    const parsed = SaveArg.safeParse(arg);
    // The message names what is wrong, never the value that was entered.
    if (!parsed.success) {
      throw new PoeAccountError(parsed.error.issues[0]?.message ?? "The entry is not valid.");
    }
    if (!this.deps.cipher.isAvailable()) {
      throw new PoeAccountError(
        "This computer cannot encrypt secrets for the app, so the cookie is not stored. Nothing was saved.",
      );
    }
    const encrypted = this.deps.cipher.encrypt(parsed.data.sessionId).toString("base64");
    const body = JSON.stringify({ accountName: parsed.data.accountName, cookie: encrypted });
    const tmp = `${this.deps.storePath}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await mkdir(dirname(this.deps.storePath), { recursive: true });
      await writeFile(tmp, body, { encoding: "utf8", mode: 0o600 });
      await rename(tmp, this.deps.storePath);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw new PoeAccountError("The cookie could not be stored on this computer.", {
        cause: error,
      });
    }
  }

  /** Deletes the stored cookie and account name. */
  async clear(): Promise<void> {
    try {
      await rm(this.deps.storePath, { force: true });
    } catch (error) {
      throw new PoeAccountError("The stored account could not be deleted.", { cause: error });
    }
  }

  async listCharacters(): Promise<PoeCharacter[]> {
    const url = this.url("characters", { accountName: (await this.need()).accountName });
    const body = await this.get(url);
    const parsed = z.array(RawCharacter).safeParse(body);
    if (!parsed.success) throw this.shapeError("character list", body);
    if (parsed.data.length > this.deps.settings.maxCharacters) {
      throw new PoeAccountError(
        `The account has more than ${String(this.deps.settings.maxCharacters)} characters; Astrolabe does not show a partial list.`,
      );
    }
    return parsed.data.map((c) => ({
      name: c.name,
      ...(c.league === undefined ? {} : { league: c.league }),
      ...(c.class === undefined ? {} : { className: c.class }),
      ...(c.level === undefined ? {} : { level: c.level }),
    }));
  }

  async gear(characterArg: unknown): Promise<PoeGear> {
    const named = CharacterNameArg.safeParse(characterArg);
    if (!named.success) throw new PoeAccountError("The character name is not valid.");
    const character = named.data;
    const { accountName } = await this.need();
    const body = await this.get(this.url("items", { accountName, character }));
    const parsed = z
      .object({ items: z.array(RawItem) })
      .loose()
      .safeParse(body);
    if (!parsed.success) throw this.shapeError("gear", body);
    if (parsed.data.items.length > this.deps.settings.maxItems) {
      throw new PoeAccountError(
        `${character} has more than ${String(this.deps.settings.maxItems)} items; Astrolabe does not show a partial list.`,
      );
    }
    // An item without any base name is a shape this version does not know, not a blank to fill.
    if (parsed.data.items.some((i) => i.baseType === undefined && i.typeLine === undefined)) {
      throw this.shapeError("gear (an item has no base type)", body);
    }
    const items = parsed.data.items.map(toGearItem);
    return { character, items };
  }

  // ------------------------------------------------------------------ internals

  private async readStored(): Promise<z.infer<typeof StoredAccount> | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.deps.storePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new PoeAccountError("The stored account could not be read.", { cause: error });
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new PoeAccountError("The stored account is damaged. Delete it and enter it again.");
    }
    const parsed = StoredAccount.safeParse(json);
    if (!parsed.success) {
      throw new PoeAccountError("The stored account is damaged. Delete it and enter it again.");
    }
    return parsed.data;
  }

  /** The pause GGG asked for survives a restart: it is kept next to the store. */
  private async loadBlockedUntil(): Promise<number> {
    if (this.blockedUntil > this.now()) return this.blockedUntil;
    try {
      const value = Number((await readFile(`${this.deps.storePath}.pause`, "utf8")).trim());
      if (Number.isFinite(value)) this.blockedUntil = value;
    } catch {
      // No pause file: nothing was asked for.
    }
    return this.blockedUntil;
  }

  private async need(): Promise<{ accountName: string; sessionId: string }> {
    if (!this.deps.settings.enabled) {
      throw new PoeAccountError("Importing from a Path of Exile account is switched off.");
    }
    const stored = await this.readStored();
    if (stored === undefined) throw new PoeAccountError("No account is set up yet.");
    if (!this.deps.cipher.isAvailable()) {
      throw new PoeAccountError("This computer cannot decrypt the stored cookie.");
    }
    let sessionId: string;
    try {
      sessionId = this.deps.cipher.decrypt(Buffer.from(stored.cookie, "base64"));
    } catch (error) {
      throw new PoeAccountError(
        "The stored cookie cannot be decrypted (another Windows user or a changed computer). Delete it and enter it again.",
        { cause: error },
      );
    }
    return { accountName: stored.accountName, sessionId };
  }

  private url(path: "characters" | "items", query: Record<string, string>): URL {
    const { baseUrl, realm, charactersPath, itemsPath } = this.deps.settings;
    const url = new URL(path === "characters" ? charactersPath : itemsPath, baseUrl);
    for (const [k, v] of Object.entries({ ...query, realm })) url.searchParams.set(k, v);
    return url;
  }

  private shapeError(what: string, body: unknown): PoeAccountError {
    // Only the shape is named (never values), so the report helps to adjust the import.
    const shape =
      Array.isArray(body) || body === null || typeof body !== "object"
        ? typeof body
        : `object with ${Object.keys(body).slice(0, 12).join(", ")}`;
    return new PoeAccountError(
      `pathofexile.com sent a ${what} this app version does not understand (${shape}).`,
    );
  }

  /** One GET with the cookie; one at a time, spaced, never retried, never redirected. */
  private get(url: URL): Promise<unknown> {
    if (this.pending >= MAX_PENDING) {
      return Promise.reject(new PoeAccountError("Too many requests at once. Wait a moment."));
    }
    this.pending++;
    const run = this.queue.then(() => this.request(url));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      this.pending--;
    });
  }

  private async request(url: URL): Promise<unknown> {
    const { settings } = this.deps;
    // The cookie goes to the configured host only, whatever built the URL.
    if (url.origin !== new URL(settings.baseUrl).origin || url.protocol !== "https:") {
      throw new PoeAccountError("Refused: the request does not go to the configured site.");
    }
    const { sessionId } = await this.need();
    const wait = (await this.loadBlockedUntil()) - this.now();
    if (wait > 0) {
      throw new PoeAccountError(
        `pathofexile.com asked for a pause. Try again in ${String(Math.ceil(wait / 1000))} seconds.`,
      );
    }
    const spacing = this.lastRequestAt + settings.minRequestIntervalMs - this.now();
    if (spacing > 0)
      await (this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(spacing);
    this.lastRequestAt = this.now();
    let response: Response;
    try {
      response = await this.deps.fetch(url, {
        headers: {
          cookie: `POESESSID=${sessionId}`,
          "user-agent": settings.userAgent,
          accept: "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(settings.requestTimeoutMs),
      });
    } catch (error) {
      // The cause is left out on purpose (its text could carry the request); only a fixed
      // wording per kind of failure is given.
      throw new PoeAccountError(networkFailure(error));
    }
    if (response.status === 429) {
      const pause = retryAfterSeconds(response.headers.get("retry-after"), this.now());
      this.blockedUntil = this.now() + pause * 1000;
      // Best effort: without the file the pause still holds until the app is closed.
      await writeFile(`${this.deps.storePath}.pause`, String(this.blockedUntil), "utf8").catch(
        () => undefined,
      );
      throw new PoeAccountError(
        `pathofexile.com is limiting requests. Astrolabe waits ${String(Math.ceil(pause))} seconds before asking again.`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new PoeAccountError(
        "pathofexile.com did not accept the session cookie (it may have expired), or the profile is private.",
      );
    }
    if (response.status === 404) {
      throw new PoeAccountError("pathofexile.com does not know this account, character or realm.");
    }
    if (!response.ok) {
      throw new PoeAccountError(`pathofexile.com answered HTTP ${String(response.status)}.`);
    }
    try {
      return (await response.json()) as unknown;
    } catch (error) {
      const kind = networkFailure(error);
      throw new PoeAccountError(
        kind === GENERIC_FAILURE ? "pathofexile.com sent an answer that is not JSON." : kind,
      );
    }
  }
}

const MAX_PENDING = 3;
const GENERIC_FAILURE = "Could not reach pathofexile.com.";

/** A fixed, cookie-free wording for a failed request; the error itself is never repeated. */
function networkFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  if (name === "TimeoutError" || name === "AbortError") {
    return "pathofexile.com did not answer in time.";
  }
  if (/redirect/i.test(message)) {
    return "pathofexile.com redirected the request, which usually means the session cookie was not accepted (it may have expired).";
  }
  if (code === "ENOTFOUND" || code === "ECONNREFUSED" || code === "ENETUNREACH") {
    return "There is no connection to pathofexile.com. Check the internet connection.";
  }
  return GENERIC_FAILURE;
}

/** Retry-After as seconds or as an HTTP date; 60 seconds where it is missing or unreadable. */
export function retryAfterSeconds(header: string | null, nowMs: number): number {
  const MAX_PAUSE_SECONDS = 3600;
  let seconds = 60;
  if (header !== null) {
    const asNumber = Number(header);
    const at = Date.parse(header);
    if (Number.isFinite(asNumber) && asNumber > 0) seconds = asNumber;
    else if (Number.isFinite(at) && at > nowMs) seconds = Math.ceil((at - nowMs) / 1000);
  }
  return Math.min(Math.ceil(seconds), MAX_PAUSE_SECONDS);
}

function toGearItem(raw: z.infer<typeof RawItem>): PoeGearItem {
  const name = raw.name === undefined || raw.name === "" ? undefined : plainModLine(raw.name);
  const baseType = plainModLine(raw.baseType ?? raw.typeLine ?? "");
  const lines = (list: string[] | undefined) => (list ?? []).map(plainModLine);
  // Mod lists this version does not read are named, so the gear never looks complete when it is not.
  const unreadKeys = Object.keys(raw).filter((k) => /Mods$/.test(k) && !READ_MOD_KEYS.has(k));
  return {
    slot: raw.inventoryId,
    ...(name === undefined ? {} : { name }),
    baseType,
    ...(raw.frameType !== undefined && RARITY[raw.frameType] !== undefined
      ? { rarity: RARITY[raw.frameType] }
      : {}),
    ...(raw.ilvl === undefined ? {} : { itemLevel: raw.ilvl }),
    ...(unreadKeys.length === 0 ? {} : { unreadKeys }),
    implicit: [...lines(raw.implicitMods), ...lines(raw.enchantMods), ...lines(raw.runeMods)],
    explicit: [
      ...lines(raw.explicitMods),
      ...lines(raw.fracturedMods),
      ...lines(raw.desecratedMods),
      ...lines(raw.craftedMods),
    ],
  };
}
