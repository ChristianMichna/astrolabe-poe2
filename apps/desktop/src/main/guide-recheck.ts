import { z } from "zod";
import { DataReleaseId } from "@astrolabe/contracts";

/** The part of a stored guide that names its data release. */
const GuideRelease = z.object({ metadata: z.object({ dataReleaseId: DataReleaseId }) });

/** Only whether the server's guide sweep is running; the rest of the view is not needed here. */
const SweepRunning = z.object({ running: z.boolean() });

/** The run store's guide listing, as the server exposes it. */
export interface GuideStoreReader {
  listGuideIds(): readonly string[];
  findGuide(guideId: string): unknown;
}

/** Data releases the stored guides were built with, each once; unreadable guides are left out. */
export function guideReleaseIdsOf(store: GuideStoreReader): string[] {
  const ids = new Set<string>();
  for (const guideId of store.listGuideIds()) {
    const parsed = GuideRelease.safeParse(store.findGuide(guideId));
    if (parsed.success) ids.add(parsed.data.metadata.dataReleaseId);
  }
  return [...ids];
}

export interface RecheckOptions {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The local server (127.0.0.1) and its access token. */
  url: string;
  token: string;
  /** Each request ends as an error after this long. */
  requestTimeoutMs: number;
  /** How long to wait for a sweep that is already running, and how often to ask. */
  waitMs: number;
  pollMs: number;
  /** Ends the wait early (the app quits). */
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

async function request(options: RecheckOptions, path: string, method: "GET" | "POST") {
  const signals = [AbortSignal.timeout(options.requestTimeoutMs)];
  if (options.signal !== undefined) signals.push(options.signal);
  let response: Response;
  try {
    response = await options.fetch(`${options.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.any(signals),
    });
  } catch (cause) {
    throw new Error(`The local server did not answer ${method} ${path}`, { cause });
  }
  if (!response.ok) {
    throw new Error(`The local server answered ${method} ${path} with HTTP ${response.status}`);
  }
  return response;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Waiting for the guide check was stopped", { cause: signal?.reason }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/**
 * Asks the server to check all stored guides against the running release again. A request
 * while a sweep runs would do nothing (that sweep may have read the guides before the new
 * releases were there), so this first waits until no sweep runs; it fails when that takes
 * longer than `waitMs`, it never reports a check that did not start.
 */
export async function recheckStoredGuides(options: RecheckOptions): Promise<void> {
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Date.now() + options.waitMs;
  for (;;) {
    const response = await request(options, "/api/guides/patch-status", "GET");
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      throw new Error("The guide check status of the local server is not JSON", { cause });
    }
    const parsed = SweepRunning.safeParse(body);
    if (!parsed.success) {
      throw new Error(`The guide check status has an unexpected shape: ${parsed.error.message}`);
    }
    if (!parsed.data.running) break;
    if (Date.now() >= deadline) {
      throw new Error(
        `The running guide check did not finish within ${Math.round(options.waitMs / 60_000)} minutes`,
      );
    }
    await sleep(options.pollMs, options.signal);
  }
  await request(options, "/api/guides/patch-status/refresh", "POST");
}
