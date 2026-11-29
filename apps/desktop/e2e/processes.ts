/**
 * Process lookups for the Windows checks (run.ts, update.ts): which processes of an image name
 * are running. A failed lookup throws; it never reads as "nothing is running".
 */
import { spawnSync } from "node:child_process";

/**
 * PIDs of running processes whose image name matches `image`. A trailing `*` matches any rest
 * (`Astrolabe-Setup*` finds `Astrolabe-Setup-0.1.418.exe`), as in tasklist's own filter.
 */
export function processesOf(image: string): string[] {
  const result = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"], {
    encoding: "utf8",
  });
  if (result.error !== undefined || result.status !== 0 || typeof result.stdout !== "string") {
    throw new Error(`tasklist failed: ${result.error?.message ?? `exit ${result.status}`}`);
  }
  return pidsInTasklist(result.stdout, image);
}

/**
 * PIDs in tasklist's CSV output (`/FO CSV /NH`) whose image name matches `image`; `*` matches any
 * rest of the name. tasklist prints an INFO line instead of rows when nothing matches.
 */
export function pidsInTasklist(csv: string, image: string): string[] {
  const pattern = image
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join('[^"]*');
  const row = new RegExp(`^"${pattern}"`, "i");
  return csv
    .split(/\r?\n/)
    .filter((entry) => row.test(entry))
    .map((entry) => entry.split('","')[1] ?? "?");
}

/** Left-over processes of the app: Astrolabe.exe and the LuaJIT calc workers. */
export function astrolabeProcesses(): string[] {
  return [...processesOf("Astrolabe.exe"), ...processesOf("luajit.exe")];
}
