import { readFile } from "node:fs/promises";
import { z } from "zod";

/** setInterval overflows beyond 2^31 ms (about 596 hours). */
const MAX_INTERVAL_HOURS = 500;

const Scheme = z.string().regex(/^[a-z][a-z0-9+.-]*:$/);

export const DesktopConfig = z.object({
  version: z.string().min(1),
  port: z.int().min(1024).max(65_535),
  window: z.object({
    width: z.int().positive(),
    height: z.int().positive(),
    minWidth: z.int().positive(),
    minHeight: z.int().positive(),
  }),
  claude: z
    .object({
      desktopUrl: z.string().min(1),
      allowedSchemes: z.array(Scheme).min(1),
      /** Contains `{code}` exactly once. */
      startSentence: z.string().refine((s) => s.split("{code}").length === 2, {
        message: "startSentence must contain {code} exactly once",
      }),
    })
    .refine((c) => URL.canParse(c.desktopUrl), { message: "desktopUrl is not a URL" })
    .refine((c) => c.allowedSchemes.includes(new URL(c.desktopUrl).protocol), {
      message: "desktopUrl uses a scheme that is not in allowedSchemes",
    }),
  update: z.object({
    enabled: z.boolean(),
    firstCheckDelaySeconds: z.int().nonnegative(),
    checkIntervalHours: z.number().positive().max(MAX_INTERVAL_HOURS),
  }),
  /** Log file in the user data folder and the text "Copy diagnostics" puts on the clipboard. */
  diagnostics: z
    .object({
      $comment: z.string().optional(),
      logFileName: z.string().regex(/^[A-Za-z0-9_-]+\.log$/),
      /** The file moves to `<name>.1.log` past this size, so at most twice this stays on disk. */
      maxLogKilobytes: z.int().positive(),
      /** How much of the end of the log goes into the diagnostics text. */
      reportLogKilobytes: z.int().positive(),
    })
    .strict(),
  /** Windows notifications for a finished run or a question, shown while the window is in the background. */
  notifications: z.object({ $comment: z.string().optional(), enabled: z.boolean() }).strict(),
  /** Market prices from poe.ninja for crafting costs and start costs (F-14). */
  economy: z.object({ enabled: z.boolean() }),
  /**
   * Gear import from the player's own Path of Exile account with the POESESSID cookie (F-29).
   * `baseUrl` is the only host the cookie is ever sent to; the app asks no further hosts.
   */
  poeAccount: z
    .object({
      $comment: z.string().optional(),
      enabled: z.boolean(),
      baseUrl: z.string().refine((u) => URL.canParse(u) && new URL(u).protocol === "https:", {
        message: "baseUrl must be an https URL",
      }),
      realm: z.string().regex(/^[a-z0-9]+$/),
      /** Paths of the character list and of one character's items, on `baseUrl`. */
      charactersPath: z.string().regex(/^\/[A-Za-z0-9/_-]+$/),
      itemsPath: z.string().regex(/^\/[A-Za-z0-9/_-]+$/),
      /** Names the app and says it is not the game company's; no personal contact. */
      userAgent: z.string().min(1),
      minRequestIntervalMs: z.int().nonnegative(),
      requestTimeoutMs: z.int().positive(),
      maxCharacters: z.int().positive(),
      maxItems: z.int().positive(),
    })
    .strict(),
  /** Links in guide text (research citations, ADR-0006) open in the browser only for these hosts. */
  citations: z.object({ allowedHosts: z.array(z.string().min(1)).min(1) }),
  /** New game patches arrive as data releases from GitHub Releases (F-01). */
  dataSync: z.object({
    enabled: z.boolean(),
    /** "owner/name" that publishes the data releases. */
    repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    includePrereleases: z.boolean(),
    firstCheckDelaySeconds: z.int().nonnegative(),
    checkIntervalHours: z.number().positive().max(MAX_INTERVAL_HOURS),
    /** A hung request ends as an error after this long (list) or this long for a whole install. */
    listTimeoutSeconds: z.int().positive(),
    /** GitHub's release list is read in pages of 100, at most this many (older data releases). */
    maxReleasePages: z.int().positive(),
    installTimeoutMinutes: z.int().positive(),
    /** Hosts a download may be redirected to (https only). */
    allowedRedirectHosts: z.array(z.string().min(1)).min(1),
    maxDownloadMegabytes: z.int().positive(),
    maxUnpackedMegabytes: z.int().positive(),
    maxChecksumBytes: z.int().positive(),
    maxDecompressionRatio: z.int().positive(),
    maxEntries: z.int().positive(),
    /** Temporary folders of interrupted installs older than this are removed at start. */
    leftoverMinAgeMinutes: z.int().nonnegative(),
    /**
     * After installing the releases of stored guides, the guides are checked again (F-19): each
     * request to the local server ends after `requestTimeoutSeconds`; a check that already runs
     * is waited for up to `waitMinutes`, asking every `pollSeconds`.
     */
    guideRecheck: z
      .object({
        requestTimeoutSeconds: z.int().positive(),
        waitMinutes: z.int().positive(),
        pollSeconds: z.int().positive(),
      })
      .strict(),
    /**
     * Notice of the patch watcher (contract GamePatchNotice): same tag and file as
     * config/data-pipeline/watch.json. Checked at the same interval as the data releases.
     */
    patchNotice: z
      .object({
        $comment: z.string().optional(),
        enabled: z.boolean(),
        /** Never a data release tag. */
        releaseTag: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .refine((t) => !t.startsWith("data-"), { message: "must not be a data release tag" }),
        assetName: z.string().regex(/^[a-z][a-z0-9-]*\.json$/),
        maxBytes: z.int().positive(),
        /** An older notice is shown as stale instead of being trusted. */
        maxAgeHours: z.number().positive(),
      })
      .strict(),
  }),
});
export type DesktopConfig = z.infer<typeof DesktopConfig>;

export async function loadDesktopConfig(path: string): Promise<DesktopConfig> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read desktop config ${path}`, { cause: error });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Desktop config ${path} is not valid JSON`, { cause: error });
  }
  const parsed = DesktopConfig.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Desktop config ${path} is invalid:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
