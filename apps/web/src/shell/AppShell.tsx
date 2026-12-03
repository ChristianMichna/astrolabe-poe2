import type { ReactNode } from "react";
import { Badge, Sigil } from "@astrolabe/ui";
import type { RouteId } from "./route";
import { NAV } from "./route";
import { getDesktopBridge } from "../desktop/bridge";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import { PatchBanner } from "./PatchBanner";
import { useScrolledPast } from "./useScrolledPast";

export function AppShell({ route, children }: { route: RouteId; children: ReactNode }) {
  const inDesktop = getDesktopBridge() !== undefined;
  const entries = NAV.filter((entry) => inDesktop || entry.desktopOnly !== true);
  // The app bar stays at the top of the window and slims down once the page is scrolled.
  const condensed = useScrolledPast();
  return (
    <div className={condensed ? "shell shell--condensed" : "shell"}>
      <svg className="engraving" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <circle cx="50" cy="50" r="49" />
        <circle cx="50" cy="50" r="38" />
        <circle className="engraving__ticks" cx="50" cy="50" r="44" />
        <path d="M50 1 V99 M1 50 H99" />
      </svg>
      <header className="topbar">
        <a className="brand" href="#/" aria-label="Astrolabe, go to the guide list">
          <Sigil size={36} />
          <span className="brand__name">
            Astro<span className="brand__accent">labe</span>
          </span>
        </a>
        <nav className="nav" aria-label="Main navigation">
          <ul className="nav__list">
            {entries.map((entry) => {
              const current = entry.id === route;
              return (
                <li key={entry.id}>
                  {entry.href ? (
                    <a
                      className="nav__link"
                      href={entry.href}
                      aria-current={current ? "page" : undefined}
                    >
                      {entry.label}
                    </a>
                  ) : (
                    <span className="nav__link nav__link--upcoming" aria-disabled="true">
                      {entry.label}
                      <span className="nav__soon">soon</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="topbar__status">
          <StatusBadges route={route} />
        </div>
      </header>
      <main className="content">
        <PatchBanner />
        {children}
      </main>
      <footer className="footer">
        Fan project. Not affiliated with or endorsed by Grinding Gear Games. Path of Exile is a
        trademark of Grinding Gear Games. Game graphics © Grinding Gear Games.{" "}
        <a href="#/credits">Credits</a>
      </footer>
    </div>
  );
}

/** The pages that show built-in sample data; guides and planning show real data. */
const SAMPLE_ROUTES: ReadonlySet<RouteId> = new Set(["tree", "design"]);

/** Honest connection state: sample data in a browser, real server state in the desktop app. */
function StatusBadges({ route }: { route: RouteId }) {
  const desktop = useDesktopStatus();
  const sample = SAMPLE_ROUTES.has(route) ? <Badge tone="accent">Sample data</Badge> : null;
  if (desktop.kind === "loading") return <Badge tone="neutral">Starting</Badge>;
  if (desktop.kind === "browser") {
    return (
      <>
        {sample}
        <Badge tone="warning">PoB offline</Badge>
      </>
    );
  }
  if (desktop.kind === "unreachable") return <Badge tone="danger">App status unavailable</Badge>;
  const { server, update, data, patch } = desktop.status;
  return (
    <>
      {sample}
      {server.state === "failed" ? <Badge tone="danger">Server error</Badge> : null}
      {server.state === "starting" ? <Badge tone="neutral">Server starting</Badge> : null}
      {server.state === "ready" ? (
        <span title={server.catalogOnlyReason}>
          <Badge tone={server.calcEngine === "pob" ? "success" : "warning"}>
            {server.calcEngine === "pob"
              ? "PoB ready"
              : server.calcEngine === "none"
                ? "Catalog only"
                : "PoB offline"}
          </Badge>
        </span>
      ) : null}
      {update.state === "ready" ? <UpdateButton version={update.version} /> : null}
      {data.state === "downloading" ? (
        <Badge tone="info">Loading game data {data.releaseId}</Badge>
      ) : null}
      {data.state === "ready" ? <DataButton releaseId={data.releaseId} /> : null}
      {data.state === "failed" ? (
        <span title={data.message}>
          <Badge tone="warning">Game data check failed</Badge>
        </span>
      ) : null}
      {patch.state === "failed" ? (
        <span title={patch.message}>
          <Badge tone="warning">Patch check failed</Badge>
        </span>
      ) : null}
      {patch.state === "unpublished" ? (
        <span title="The project has not published a game patch notice; a new game patch would not be shown here.">
          <Badge tone="neutral">No patch notice</Badge>
        </span>
      ) : null}
      {patch.state === "stale" ? (
        <span
          title={`Astrolabe checks online whether a new game patch is out. The last answer is from ${formatTime(patch.checkedAt)}, so a newer patch may exist. This is not an error in your guides; the hint goes away once the next check arrives.`}
        >
          <Badge tone="warning">Patch info not refreshed</Badge>
        </span>
      ) : null}
    </>
  );
}

function UpdateButton({ version }: { version: string }) {
  return (
    <Badge tone="info">
      <button
        type="button"
        className="update-link"
        onClick={() => void getDesktopBridge()?.installUpdate()}
      >
        Update {version}: restart
      </button>
    </Badge>
  );
}

function DataButton({ releaseId }: { releaseId: string }) {
  return (
    <Badge tone="info">
      <button
        type="button"
        className="update-link"
        onClick={() => void getDesktopBridge()?.restartForData()}
      >
        New game data {releaseId}: restart
      </button>
    </Badge>
  );
}

const TIME_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const formatTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : TIME_FORMAT.format(date);
};
