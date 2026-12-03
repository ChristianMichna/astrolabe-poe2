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
    const stored = await this.readStored();
    return {
      enabled: this.deps.settings.enabled,
      encryptionAvailable,
      configured: stored !== undefined,
      ...(stored === undefined ? {} : { accountName: stored.accountName }),
      ...(this.blockedUntil > this.now()
        ? { blockedUntil: new Date(this.blockedUntil).toISOString() }
        : {}),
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
    await mkdir(dirname(this.deps.storePath), { recursive: true });
    const tmp = `${this.deps.storePath}.tmp`;
    await writeFile(tmp, body, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, this.deps.storePath);
  }

  /** Deletes the stored cookie and account name. */
  async clear(): Promise<void> {
    await rm(this.deps.storePath, { force: true });
  }

  async listCharacters(): Promise<PoeCharacter[]> {
    const url = this.url("get-characters", { accountName: (await this.need()).accountName });
    const body = await this.get(url);
    const parsed = z.array(RawCharacter).safeParse(body);
    if (!parsed.success) throw this.shapeError("character list", body);
    return parsed.data.slice(0, this.deps.settings.maxCharacters).map((c) => ({
      name: c.name,
      ...(c.league === undefined ? {} : { league: c.league }),
      ...(c.class === undefined ? {} : { className: c.class }),
      ...(c.level === undefined ? {} : { level: c.level }),
    }));
  }

  async gear(characterArg: unknown): Promise<PoeGear> {
    const character = CharacterNameArg.parse(characterArg);
    const { accountName } = await this.need();
    const body = await this.get(this.url("get-items", { accountName, character }));
    const parsed = z
      .object({ items: z.array(RawItem) })
      .loose()
      .safeParse(body);
    if (!parsed.success) throw this.shapeError("gear", body);
    const items = parsed.data.items.slice(0, this.deps.settings.maxItems).map(toGearItem);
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
    const parsed = StoredAccount.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new PoeAccountError("The stored account is damaged. Delete it and enter it again.");
    }
    return parsed.data;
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

  private url(path: "get-characters" | "get-items", query: Record<string, string>): URL {
    const { baseUrl, realm } = this.deps.settings;
    const url = new URL(`/character-window/${path}`, baseUrl);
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
    const run = this.queue.then(() => this.request(url));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async request(url: URL): Promise<unknown> {
    const { settings } = this.deps;
    // The cookie goes to the configured host only, whatever built the URL.
    if (url.origin !== new URL(settings.baseUrl).origin || url.protocol !== "https:") {
      throw new PoeAccountError("Refused: the request does not go to the configured site.");
    }
    const { sessionId } = await this.need();
    const wait = this.blockedUntil - this.now();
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
    } catch {
      // The cause is left out on purpose: a network error's text could carry the request.
      throw new PoeAccountError("Could not reach pathofexile.com.");
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      const pause = Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
      this.blockedUntil = this.now() + pause * 1000;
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
    } catch {
      throw new PoeAccountError("pathofexile.com sent an answer that is not JSON.");
    }
  }
}

function toGearItem(raw: z.infer<typeof RawItem>): PoeGearItem {
  const name = raw.name === undefined || raw.name === "" ? undefined : plainModLine(raw.name);
  const baseType = plainModLine(raw.baseType ?? raw.typeLine ?? "Unknown base");
  const lines = (list: string[] | undefined) => (list ?? []).map(plainModLine);
  return {
    slot: raw.inventoryId,
    ...(name === undefined ? {} : { name }),
    baseType,
    ...(raw.frameType !== undefined && RARITY[raw.frameType] !== undefined
      ? { rarity: RARITY[raw.frameType] }
      : {}),
    ...(raw.ilvl === undefined ? {} : { itemLevel: raw.ilvl }),
    implicit: [...lines(raw.implicitMods), ...lines(raw.enchantMods), ...lines(raw.runeMods)],
    explicit: [
      ...lines(raw.explicitMods),
      ...lines(raw.fracturedMods),
      ...lines(raw.desecratedMods),
      ...lines(raw.craftedMods),
    ],
  };
}
