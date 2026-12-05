import { Button, Panel } from "@astrolabe/ui";
import { useDesktopStatus, type DesktopStatus } from "../desktop/useDesktopStatus";
import { splitReleaseId } from "../guide/release-id";
import { UpdateControl, formatTime } from "../shell/UpdateControl";
import { useTour } from "../tour/TourProvider";

/*
 * The About page: the versions this installation runs and, below them, the credits of the app in
 * one place, so that the guide does not label every icon. Linked from the top bar and the footer.
 */
export function About() {
  const desktop = useDesktopStatus();
  const tour = useTour();
  return (
    <Panel title="About" kicker="Versions and credits">
      <div className="guide-prose credits">
        <h3>Versions</h3>
        <Versions desktop={desktop} />
        {desktop.kind === "browser" ? null : (
          <>
            <h3>Guided tour</h3>
            <p>A short walk through the top bar: where to connect Claude, plan, read and import.</p>
            <p>
              <Button size="sm" onClick={tour.start} disabled={tour.active}>
                Take the tour
              </Button>
            </p>
          </>
        )}
        <h3>Game graphics</h3>
        <p>
          Item images and the passive tree art (node icons and frames, connections and backgrounds)
          are Graphics © Grinding Gear Games. The item images are taken from the game data when a
          game data release is built; the passive tree art comes from Path of Building&apos;s data.
        </p>
        <h3>Path of Building</h3>
        <p>
          Every number in a guide is calculated by Path of Building (MIT license), the community
          build planner for Path of Exile 2. Each value names the Path of Building version and the
          calculation profile it came from.
        </p>
        <h3>Notice</h3>
        <p>
          Astrolabe is a fan project. It is not affiliated with or endorsed by Grinding Gear Games.
          Path of Exile is a trademark of Grinding Gear Games.
        </p>
      </div>
    </Panel>
  );
}

const NOT_RUNNING = "Not available";

function Versions({ desktop }: { desktop: DesktopStatus }) {
  if (desktop.kind === "browser") {
    return (
      <p>
        The version numbers belong to the installed app. Open Astrolabe on the desktop to see them
        here.
      </p>
    );
  }
  if (desktop.kind === "loading") return <p>Reading the versions…</p>;
  if (desktop.kind === "unreachable") {
    return <p>The app did not report its versions: {desktop.message}</p>;
  }
  const { appVersion, update, server, patch } = desktop.status;
  const ready = server.state === "ready" ? server : undefined;
  const release = ready === undefined ? undefined : splitReleaseId(ready.dataReleaseId);
  return (
    <dl className="about-versions">
      <div>
        <dt>Astrolabe</dt>
        <dd>
          <UpdateControl update={update} appVersion={appVersion} />
        </dd>
      </div>
      <div>
        <dt>Path of Building</dt>
        <dd>{ready?.pobVersion ?? NOT_RUNNING}</dd>
      </div>
      <div>
        <dt>Game patch of the data</dt>
        <dd title={ready === undefined ? undefined : `Game data release ${ready.dataReleaseId}`}>
          {ready === undefined ? NOT_RUNNING : (release?.gamePatch ?? ready.dataReleaseId)}
        </dd>
      </div>
      <div>
        <dt>Game data release</dt>
        <dd>{ready?.dataReleaseId ?? NOT_RUNNING}</dd>
      </div>
      {patch.state === "current" || patch.state === "behind" ? (
        <div>
          <dt>Newest game patch</dt>
          <dd>{patch.gamePatch}</dd>
        </div>
      ) : null}
      {patch.state === "stale" ? (
        <div>
          <dt>Newest game patch</dt>
          <dd>Last answer from {formatTime(patch.checkedAt)}</dd>
        </div>
      ) : null}
    </dl>
  );
}
