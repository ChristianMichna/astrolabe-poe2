import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CalcResult, PobImportView } from "@astrolabe/contracts/calc";
import { Button, Callout, Panel, StatGrid, StatValue } from "@astrolabe/ui";
import { importPobCode } from "../api/pob-import";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import { reviewResult } from "../guide/import-review";
import { resultStatState, shownResultStats } from "../guide/result-stats";
import { PageHeader } from "../shell/PageHeader";
import { ImportFromPob } from "./ImportFromPob";
import { ImportItemCheck } from "./ImportItemCheck";
import { ImportUpgrades } from "./ImportUpgrades";
import { ImportRespec } from "./ImportRespec";

type Imported =
  | { readonly status: "idle" }
  | { readonly status: "running" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly view: PobImportView; readonly code: string };

/**
 * Import of a build (F-06): paste a Path of Building code, the local engine loads it and shows its
 * numbers per calc profile. Nothing is estimated; what PoB cannot load or calculate is said as such.
 */
export function ImportPage() {
  const desktop = useDesktopStatus();
  return (
    <div className="page">
      <PageHeader
        kicker="Import"
        title="Import a build"
        subtitle="Paste a Path of Building code to see what the calculation engine makes of it."
      />
      {desktop.kind === "browser" ? (
        <Callout tone="warning" title="Import needs the desktop app">
          This page runs in a normal browser. Open Astrolabe from its installer or the desktop
          shortcut to import a build.
        </Callout>
      ) : (
        <ImportForm />
      )}
    </div>
  );
}

function ImportForm() {
  const [code, setCode] = useState("");
  const [imported, setImported] = useState<Imported>({ status: "idle" });
  // Only the newest request may set the answer.
  const latest = useRef<AbortController | undefined>(undefined);
  // Leaving the page ends the request instead of leaving the calculation unanswered.
  useEffect(() => () => latest.current?.abort(), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    startImport(code.trim());
  };

  const startImport = (pasted: string) => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    setImported({ status: "running" });
    importPobCode(pasted, controller.signal).then(
      (view) => {
        if (!controller.signal.aborted) setImported({ status: "ready", view, code: pasted });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setImported({
          status: "error",
          message: error instanceof Error ? error.message : "The import failed.",
        });
      },
    );
  };

  return (
    <>
      <ImportFromPob
        busy={imported.status === "running"}
        onCode={(fromPob) => {
          setCode(fromPob);
          startImport(fromPob);
        }}
      />
      <form className="import-form" onSubmit={submit}>
        <label className="catalog__label" htmlFor="import-code">
          Path of Building code
        </label>
        <textarea
          id="import-code"
          className="import-form__code"
          value={code}
          rows={5}
          spellCheck={false}
          autoComplete="off"
          placeholder="Paste the code from Path of Building's Import/Export tab"
          aria-invalid={imported.status === "error"}
          aria-describedby={imported.status === "error" ? "import-error" : undefined}
          onChange={(event) => {
            setCode(event.target.value);
            // A result belongs to the code it was calculated from.
            if (imported.status === "ready") setImported({ status: "idle" });
          }}
        />
        <div>
          <Button type="submit" disabled={code.trim() === "" || imported.status === "running"}>
            {imported.status === "running" ? "Calculating …" : "Calculate"}
          </Button>
        </div>
      </form>
      <p className="catalog__note" role="status">
        {imported.status === "running"
          ? "Calculating the build …"
          : imported.status === "ready"
            ? "The build is calculated."
            : ""}
      </p>
      {imported.status === "error" ? (
        <div id="import-error">
          <Callout live tone="danger" title="This build could not be imported">
            {imported.message}
          </Callout>
        </div>
      ) : null}
      {imported.status === "ready" ? (
        <ImportedBuild view={imported.view} code={imported.code} />
      ) : null}
    </>
  );
}

function ImportedBuild({ view, code }: { view: PobImportView; code: string }) {
  return (
    <section className="import-result" aria-label="Imported build">
      <p className="catalog__note">
        Path of Building {view.pobVersion} · game data {view.dataReleaseId}. The build is calculated
        with this game data, whichever version it was made for.
      </p>
      {view.loadWarnings.length === 0 ? null : (
        <Callout tone="warning" title="Path of Building noticed problems while loading the build">
          <ul className="import-result__list">
            {view.loadWarnings.map((w, i) => (
              <li key={`${i}:${w}`}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      {view.profiles.map(({ profile, outcome }) =>
        outcome.status === "failed" ? (
          <Callout key={profile} tone="danger" title={`Profile ${profile} could not be calculated`}>
            {outcome.error.message}
          </Callout>
        ) : (
          <ProfileNumbers key={profile} profile={profile} result={outcome.result} />
        ),
      )}
      {/* Upgrades only make sense for a build PoB calculated. */}
      {view.profiles.some((p) => p.outcome.status === "ok") ? (
        <>
          <ImportItemCheck code={code} />
          <ImportUpgrades code={code} />
          {/* A plan belongs to the character it was made for: another code starts a new panel. */}
          <ImportRespec key={code} code={code} />
        </>
      ) : null}
    </section>
  );
}

function ProfileNumbers({ profile, result }: { profile: string; result: CalcResult }) {
  const shown = shownResultStats(result).map((s) => ({
    ...s,
    state: resultStatState(s.stat, result),
  }));
  return (
    <Panel title={`Numbers · ${profile}`}>
      <StatGrid compact states={shown.map((s) => s.state)}>
        {shown.map((s) => (
          <StatValue
            key={s.stat}
            label={s.label}
            {...(s.emphasis === true ? { emphasis: true } : {})}
            state={s.state}
          />
        ))}
      </StatGrid>
      <ReviewFindings result={result} />
      {result.warnings.length === 0 ? null : (
        <Callout tone="warning" title="Notices from Path of Building">
          <ul className="import-result__list">
            {result.warnings.map((w, i) => (
              <li key={`${i}:${w}`}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      {result.unsupportedMods.length === 0 ? null : (
        <Callout tone="info" title="Lines the numbers leave out">
          Path of Building does not calculate these lines, so the numbers above ignore them.
          <ul className="import-result__list">
            {result.unsupportedMods.map((line, i) => (
              <li key={`${i}:${line}`}>{line}</li>
            ))}
          </ul>
        </Callout>
      )}
    </Panel>
  );
}

/** What the numbers say is weak (config/web/import-review.json), each with the engine's value. */
function ReviewFindings({ result }: { result: CalcResult }) {
  const { findings, unreported } = reviewResult(result);
  if (findings.length === 0 && unreported.length === 0) return null;
  return (
    <>
      {unreported.length === 0 ? null : (
        <Callout tone="info" title="The review could not check everything">
          Path of Building did not report: {unreported.join(", ")}.
        </Callout>
      )}
      {findings.map(({ check, stats }) => {
        const shown = stats.map((s) => ({ ...s, state: resultStatState(s.stat, result) }));
        return (
          <Callout key={check.id} tone={check.tone} title={check.title}>
            {check.text}
            <StatGrid compact states={shown.map((s) => s.state)}>
              {shown.map((s) => (
                <StatValue key={s.stat} label={s.label} state={s.state} />
              ))}
            </StatGrid>
          </Callout>
        );
      })}
    </>
  );
}
