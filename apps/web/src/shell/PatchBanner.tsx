import { useState } from "react";
import { Button, Callout } from "@astrolabe/ui";
import { getDesktopBridge, type PatchState } from "../desktop/bridge";
import { useDesktopStatus } from "../desktop/useDesktopStatus";

type Behind = Extract<PatchState, { state: "behind" }>;

const BODY: Readonly<Record<Behind["reason"], (p: Behind) => string>> = {
  "awaiting-pob": (p) =>
    `Every number in Astrolabe is still for game patch ${p.dataGameVersion}: Path of Building has no release for ${p.gamePatch} yet. Guides and plans keep the ${p.dataGameVersion} numbers until it does; Astrolabe fetches the new game data on its own once it is ready.`,
  "awaiting-data-release": (p) =>
    `Every number in Astrolabe is still for game patch ${p.dataGameVersion}. Path of Building has a new release, and game data for ${p.gamePatch} is being prepared. Astrolabe fetches it on its own once it is published.`,
  available: (p) =>
    `Every number in Astrolabe is still for game patch ${p.dataGameVersion}. Game data for ${p.gamePatch} is published and is downloaded at the next check.`,
  restart: (p) =>
    `Game data for ${p.gamePatch} is downloaded. Restart Astrolabe to use it; until then every number is for game patch ${p.dataGameVersion}.`,
};

/**
 * Tells the player when a newer game patch is out than the game data the numbers come from
 * (F-01, Day 0). Only in the desktop app; the state comes from the patch watcher's notice.
 */
export function PatchBanner() {
  const desktop = useDesktopStatus();
  if (desktop.kind !== "desktop" || desktop.status.patch.state !== "behind") return null;
  return <BehindBanner patch={desktop.status.patch} />;
}

function BehindBanner({ patch }: { patch: Behind }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const run = (action: "checkForData" | "restartForData") => {
    const bridge = getDesktopBridge();
    if (bridge === undefined) return;
    setBusy(true);
    bridge[action]()
      .then((result) => setMessage(result.ok ? undefined : result.message))
      .catch((error: unknown) =>
        setMessage(error instanceof Error ? error.message : "The app did not answer."),
      )
      .finally(() => setBusy(false));
  };
  const actions =
    patch.reason === "restart" ? (
      <Button variant="primary" size="sm" busy={busy} onClick={() => run("restartForData")}>
        Restart now
      </Button>
    ) : patch.reason === "available" ? (
      <Button size="sm" busy={busy} onClick={() => run("checkForData")}>
        Download now
      </Button>
    ) : undefined;
  return (
    <div className="patch-banner">
      <Callout
        tone={patch.reason === "restart" ? "info" : "warning"}
        title={`Game patch ${patch.gamePatch} is out`}
        actions={actions}
        live
      >
        <p>{BODY[patch.reason](patch)}</p>
        {message === undefined ? null : <p className="patch-banner__error">{message}</p>}
      </Callout>
    </div>
  );
}
