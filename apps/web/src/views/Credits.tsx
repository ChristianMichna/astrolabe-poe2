import { Panel } from "@astrolabe/ui";

/*
 * One place for the credits of the app, so that the guide does not label every icon. Linked from
 * the footer of every page.
 */
export function Credits() {
  return (
    <Panel title="Credits" kicker="Sources and notices">
      <div className="guide-prose credits">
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
