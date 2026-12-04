import { useState } from "react";
import { Button, Callout } from "@astrolabe/ui";
import { getDesktopBridge, type DesktopBridge, type PobBuildList } from "../desktop/bridge";

/*
 * A build Path of Building saved on this computer, in one click (F-29). The player imports a
 * character in Path of Building once and saves it; here the newest saved build (or another one
 * from the list) goes to the review as code. Nothing is sent anywhere: the desktop app reads the
 * file, and the local engine calculates it like a pasted code.
 */

/** The reason of a rejected desktop call, without Electron's "Error invoking remote method" prefix. */
function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  const cut = text
    .replace(/^Error invoking remote method '[^']*': /, "")
    .replace(/^\w*Error: /, "");
  return cut === "" ? "The request failed." : cut;
}

function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString("en-US");
}

export function ImportFromPob({
  onCode,
  busy,
}: {
  /** Receives the build as Path of Building code. */
  onCode: (code: string) => void;
  busy: boolean;
}) {
  const bridge = getDesktopBridge();
  if (bridge === undefined) return null;
  return <FromPob bridge={bridge} onCode={onCode} busy={busy} />;
}

function FromPob({
  bridge,
  onCode,
  busy,
}: {
  bridge: DesktopBridge;
  onCode: (code: string) => void;
  busy: boolean;
}) {
  const [list, setList] = useState<PobBuildList | undefined>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const run = (job: () => Promise<void>) => {
    setWorking(true);
    setError(undefined);
    job().then(
      () => setWorking(false),
      (e: unknown) => {
        setWorking(false);
        setError(reasonOf(e));
      },
    );
  };
  const open = async (id: string) => {
    const build = await bridge.pobBuildsRead(id);
    onCode(build.code);
  };
  const latest = () =>
    run(async () => {
      const found = await bridge.pobBuildsList();
      setList(found);
      const newest = found.builds[0];
      if (newest !== undefined) await open(newest.id);
    });
  const choose = () =>
    run(async () => {
      setList(await bridge.pobBuildsChooseFolder());
    });

  return (
    <section className="import-pob" aria-label="From Path of Building">
      <p className="catalog__note">
        Uses the builds Path of Building saved on this computer. Import your character there once
        (Import/Export Build, then Character import) and save it.
      </p>
      <div>
        <Button onClick={latest} disabled={working || busy}>
          {working ? "Reading …" : "Import my latest Path of Building build"}
        </Button>{" "}
        <Button onClick={choose} disabled={working || busy}>
          Choose the builds folder
        </Button>
      </div>
      {error === undefined ? null : (
        <Callout live tone="danger" title="That build could not be read">
          {error}
        </Callout>
      )}
      {list === undefined ? null : !list.found ? (
        <Callout tone="warning" title="No Path of Building builds folder found">
          Astrolabe looked in Documents for the builds folder of Path of Building (PoE2). Choose the
          folder where it saves builds.
        </Callout>
      ) : list.builds.length === 0 ? (
        <p className="catalog__note" role="status">
          The folder holds no saved builds yet. Save your character in Path of Building first.
        </p>
      ) : (
        <>
          <label className="catalog__label" htmlFor="import-pob-build">
            Or pick another saved build ({list.builds.length}
            {list.truncated ? "+" : ""})
          </label>
          <select
            id="import-pob-build"
            defaultValue=""
            disabled={working || busy}
            onChange={(e) => {
              const id = e.target.value;
              if (id !== "") run(() => open(id));
            }}
          >
            <option value="">Choose a build …</option>
            {list.builds.map((b) => (
              <option key={b.id} value={b.id}>
                {b.id.replace(/\.xml$/i, "")} · {when(b.modified)}
              </option>
            ))}
          </select>
        </>
      )}
    </section>
  );
}
