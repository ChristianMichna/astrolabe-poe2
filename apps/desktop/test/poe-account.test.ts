import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PoeAccount,
  plainModLine,
  retryAfterSeconds,
  type SecretCipher,
} from "../src/main/poe-account.js";

// Fantasy account, cookie and items: behaviour is checked, not real data.
const COOKIE = "abcdef0123456789abcdef0123456789";
const SETTINGS = {
  enabled: true,
  baseUrl: "https://poe.example.test",
  realm: "fixture",
  charactersPath: "/character-window/get-characters",
  itemsPath: "/character-window/get-items",
  userAgent: "Fixture-UA",
  minRequestIntervalMs: 0,
  requestTimeoutMs: 1000,
  maxCharacters: 2,
  maxItems: 2,
};
const cipher = (available = true): SecretCipher => ({
  isAvailable: () => available,
  encrypt: (plain) => Buffer.from(`enc:${plain.split("").reverse().join("")}`),
  decrypt: (data) => data.toString().slice(4).split("").reverse().join(""),
});
/** The error a call rejects with; fails the test when it does not reject. */
const failure = (call: Promise<unknown>): Promise<Error> =>
  call.then(
    () => {
      throw new Error("expected the call to reject");
    },
    (error: unknown) => error as Error,
  );
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "poe-account-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function make(
  fetchImpl: (url: URL, init: RequestInit) => Promise<Response>,
  opts: { available?: boolean; settings?: Partial<typeof SETTINGS>; now?: () => number } = {},
) {
  const fetchMock = vi.fn(fetchImpl);
  const account = new PoeAccount({
    settings: { ...SETTINGS, ...opts.settings },
    storePath: join(dir, "acct.json"),
    cipher: cipher(opts.available ?? true),
    fetch: ((url: URL, init: RequestInit) => fetchMock(url, init)) as unknown as typeof fetch,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    sleep: () => Promise.resolve(),
  });
  return { account, fetchMock };
}
const entry = { accountName: "Fixture#1234", sessionId: COOKIE };

describe("storing the cookie", () => {
  it("stores it encrypted and only reports that one is set", async () => {
    const { account } = make(() => Promise.resolve(json([])));
    await account.save(entry);
    const onDisk = await readFile(join(dir, "acct.json"), "utf8");
    expect(onDisk).not.toContain(COOKIE);
    expect(await account.status()).toEqual({
      enabled: true,
      encryptionAvailable: true,
      configured: true,
      accountName: "Fixture#1234",
    });
  });

  it("refuses to store anything where the system cannot encrypt", async () => {
    const { account } = make(() => Promise.resolve(json([])), { available: false });
    await expect(account.save(entry)).rejects.toThrow(/cannot encrypt/);
    await expect(stat(join(dir, "acct.json"))).rejects.toThrow();
  });

  it("rejects bad entries without echoing the value", async () => {
    const { account } = make(() => Promise.resolve(json([])));
    const bad = "not a cookie value with spaces";
    const error = await account
      .save({ accountName: "Fixture#1234", sessionId: bad })
      .catch((e) => e);
    expect(String(error)).not.toContain(bad);
    await expect(account.save({ accountName: "nohash", sessionId: COOKIE })).rejects.toThrow(
      /Name#1234/,
    );
  });

  it("deletes the cookie and account name", async () => {
    const { account } = make(() => Promise.resolve(json([])));
    await account.save(entry);
    await account.clear();
    expect((await account.status()).configured).toBe(false);
    await expect(stat(join(dir, "acct.json"))).rejects.toThrow();
  });
});

describe("asking pathofexile.com", () => {
  it("sends the cookie to the configured host only, without redirects", async () => {
    const { account, fetchMock } = make(() =>
      Promise.resolve(json([{ name: "Hero", league: "L", class: "C", level: 70, extra: 1 }])),
    );
    await account.save(entry);
    expect(await account.listCharacters()).toEqual([
      { name: "Hero", league: "L", className: "C", level: 70 },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.origin).toBe("https://poe.example.test");
    expect(url.pathname).toBe("/character-window/get-characters");
    expect(url.searchParams.get("accountName")).toBe("Fixture#1234");
    expect(url.searchParams.get("realm")).toBe("fixture");
    expect(init.redirect).toBe("error");
    expect(init.headers).toMatchObject({
      cookie: `POESESSID=${COOKIE}`,
      "user-agent": "Fixture-UA",
    });
  });

  it("refuses a host other than the configured one", async () => {
    const { account, fetchMock } = make(() => Promise.resolve(json([])), {
      settings: { baseUrl: "http://poe.example.test" },
    });
    await account.save(entry);
    await expect(account.listCharacters()).rejects.toThrow(/Refused/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns the gear into plain lines per slot", async () => {
    const { account } = make(() =>
      Promise.resolve(
        json({
          items: [
            {
              inventoryId: "Helm",
              name: "Fixture Crown",
              baseType: "Fixture Helm",
              frameType: 2,
              ilvl: 80,
              implicitMods: ["[Fire|Fire Res] implicit"],
              explicitMods: ["+5 to [Life]"],
            },
            { inventoryId: "Boots", typeLine: "Fixture Boots", frameType: 9 },
          ],
        }),
      ),
    );
    await account.save(entry);
    const gear = await account.gear("Hero");
    expect(gear.items).toEqual([
      {
        slot: "Helm",
        name: "Fixture Crown",
        baseType: "Fixture Helm",
        rarity: "rare",
        itemLevel: 80,
        implicit: ["Fire Res implicit"],
        explicit: ["+5 to Life"],
      },
      { slot: "Boots", baseType: "Fixture Boots", implicit: [], explicit: [] },
    ]);
  });

  it("says why when the cookie is not accepted, without the cookie", async () => {
    const { account } = make(() => Promise.resolve(json({ error: "x" }, 403)));
    await account.save(entry);
    const error = await failure(account.listCharacters());
    expect(error.message).toMatch(/did not accept/);
    expect(error.message).not.toContain(COOKIE);
  });

  it("does not put the cookie into the error of a failed connection", async () => {
    const { account } = make(() => Promise.reject(new Error(`boom cookie=${COOKIE}`)));
    await account.save(entry);
    const error = await failure(account.listCharacters());
    expect(error.message).toBe("Could not reach pathofexile.com.");
    expect(error.cause).toBeUndefined();
  });

  it("names an answer it does not understand by shape only", async () => {
    const { account } = make(() => Promise.resolve(json({ secretValue: "x", other: 1 })));
    await account.save(entry);
    const error = await failure(account.listCharacters());
    expect(error.message).toMatch(/object with secretValue, other/);
    expect(error.message).not.toContain('"x"');
  });

  it("stops asking after a 429 until the time named, then asks again", async () => {
    let clock = 1_000_000;
    let calls = 0;
    const { account } = make(
      () => {
        calls++;
        return Promise.resolve(calls === 1 ? json({}, 429, { "retry-after": "30" }) : json([]));
      },
      { now: () => clock },
    );
    await account.save(entry);
    await expect(account.listCharacters()).rejects.toThrow(/limiting requests/);
    await expect(account.listCharacters()).rejects.toThrow(/asked for a pause/);
    expect(calls).toBe(1);
    expect((await account.status()).blockedUntil).toBeDefined();
    clock += 31_000;
    expect(await account.listCharacters()).toEqual([]);
    expect(calls).toBe(2);
  });

  it("does nothing while switched off or not set up", async () => {
    const off = make(() => Promise.resolve(json([])), { settings: { enabled: false } });
    await expect(off.account.listCharacters()).rejects.toThrow(/switched off/);
    const unset = make(() => Promise.resolve(json([])));
    await expect(unset.account.listCharacters()).rejects.toThrow(/No account/);
    expect(unset.fetchMock).not.toHaveBeenCalled();
  });
});

describe("failure paths", () => {
  it("reports a damaged store in the status instead of failing, and deleting clears it", async () => {
    const { account } = make(() => Promise.resolve(json([])));
    await writeFile(join(dir, "acct.json"), "{ truncated", "utf8");
    const status = await account.status();
    expect(status.configured).toBe(false);
    expect(status.storeProblem).toMatch(/damaged/);
    expect(status.storeProblem).not.toContain("truncated");
    await account.clear();
    expect((await account.status()).storeProblem).toBeUndefined();
  });

  it("calls a redirect a probably rejected cookie and a timeout a timeout", async () => {
    const redirect = make(() => Promise.reject(new TypeError("fetch failed: unexpected redirect")));
    await redirect.account.save(entry);
    expect((await failure(redirect.account.listCharacters())).message).toMatch(/not accepted/);
    const slow = make(() => Promise.reject(new DOMException("t", "TimeoutError")));
    await slow.account.save(entry);
    expect((await failure(slow.account.listCharacters())).message).toMatch(/in time/);
  });

  it("does not show a partial list when there are more characters or items than the limit", async () => {
    const many = make(() => Promise.resolve(json([{ name: "A" }, { name: "B" }, { name: "C" }])));
    await many.account.save(entry);
    expect((await failure(many.account.listCharacters())).message).toMatch(/more than 2/);
    const items = [1, 2, 3].map((n) => ({ inventoryId: `S${String(n)}`, baseType: "B" }));
    const gear = make(() => Promise.resolve(json({ items })));
    await gear.account.save(entry);
    expect((await failure(gear.account.gear("Hero"))).message).toMatch(/more than 2 items/);
  });

  it("names mod lists it does not read and refuses an item without a base", async () => {
    const some = make(() =>
      Promise.resolve(json({ items: [{ inventoryId: "Helm", baseType: "B", futureMods: ["x"] }] })),
    );
    await some.account.save(entry);
    expect((await some.account.gear("Hero")).items[0]?.unreadKeys).toEqual(["futureMods"]);
    const none = make(() => Promise.resolve(json({ items: [{ inventoryId: "Helm" }] })));
    await none.account.save(entry);
    expect((await failure(none.account.gear("Hero"))).message).toMatch(/does not understand/);
  });

  it("keeps the 429 pause across a restart", async () => {
    const clock = 5_000_000;
    let calls = 0;
    const first = make(
      () => {
        calls++;
        return Promise.resolve(json({}, 429, { "retry-after": "120" }));
      },
      { now: () => clock },
    );
    await first.account.save(entry);
    await failure(first.account.listCharacters());
    const restarted = make(() => Promise.resolve(json([])), { now: () => clock });
    await expect(restarted.account.listCharacters()).rejects.toThrow(/asked for a pause/);
    expect(restarted.fetchMock).not.toHaveBeenCalled();
    expect(calls).toBe(1);
  });
});

describe("retryAfterSeconds", () => {
  it("reads seconds and dates, caps the pause and falls back to a minute", () => {
    expect(retryAfterSeconds("30", 0)).toBe(30);
    expect(retryAfterSeconds("999999", 0)).toBe(3600);
    expect(retryAfterSeconds(new Date(90_000).toUTCString(), 30_000)).toBe(60);
    expect(retryAfterSeconds(null, 0)).toBe(60);
    expect(retryAfterSeconds("soon", 0)).toBe(60);
  });
});

describe("plainModLine", () => {
  it("shows the word of a markup link", () => {
    expect(plainModLine("[Fire|Fire Damage] and [Life]")).toBe("Fire Damage and Life");
  });
});
