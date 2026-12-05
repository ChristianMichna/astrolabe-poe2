import type { TourStepView } from "@astrolabe/ui";

/** One step of the app tour: the card, and the page to show behind the dimmed app. */
export interface AppTourStep extends TourStepView {
  /** Hash route to open while the step is on show, so the page behind the dimming fits. */
  readonly hash?: string;
  /** Only in the desktop app; a plain browser has neither the page nor the button. */
  readonly desktopOnly?: boolean;
}

/**
 * The tour of the top bar, in the order a player meets the app: connect Claude, plan a build,
 * read the guide, import an existing build. Every step lights one element of the bar, which is on
 * every page, so a step never waits for a page to load.
 */
export const TOUR_STEPS: readonly AppTourStep[] = [
  {
    id: "welcome",
    title: "Welcome to Astrolabe",
    body: (
      <>
        <p>
          Astrolabe turns a skill idea for Path of Exile 2 into a complete build guide, from Act 1
          to endgame, with passive tree, gems, gear and crafting. Every number in it is calculated
          by Path of Building.
        </p>
        <p>
          This short tour shows where things are. Use the buttons or the arrow keys, and leave
          whenever you like.
        </p>
      </>
    ),
  },
  {
    id: "connect",
    title: "Connect Claude first",
    desktopOnly: true,
    hash: "#/setup",
    target: ['[data-tour="nav-setup"]'],
    body: (
      <p>
        Planning and writing a guide is done by Claude, in your own Claude Desktop or Claude Code.
        Connect it once here. Astrolabe never asks for your Claude login.
      </p>
    ),
  },
  {
    id: "plan",
    title: "Plan a build",
    desktopOnly: true,
    hash: "#/plan",
    target: ['[data-tour="nav-plan"]'],
    body: (
      <p>
        Pick a skill, say how you like to play and what matters most. Claude then plans build
        variants and works the one you choose into a guide, and Path of Building checks every step
        along the way.
      </p>
    ),
  },
  {
    id: "guides",
    title: "Your guides",
    desktopOnly: true,
    hash: "#/guide",
    target: ['[data-tour="nav-guide"]'],
    body: (
      <p>
        Finished guides are saved here. Each stage has its passive tree, gems, gear and crafting.
        Point at a gem or an item for its card; click to pin it.
      </p>
    ),
  },
  {
    id: "import",
    title: "Already have a build?",
    desktopOnly: true,
    hash: "#/import",
    target: ['[data-tour="nav-import"]'],
    body: (
      <p>
        Import a Path of Building code or a character to get a review and see what to upgrade next.
      </p>
    ),
  },
  {
    id: "tools",
    title: "Tools",
    hash: "#/guide",
    target: ['[data-tour="nav-tools"]'],
    body: (
      <p>
        The helper pages sit in this menu: the passive tree and its editor, build comparison and the
        catalog of game data.
      </p>
    ),
  },
  {
    id: "status",
    title: "Is everything ready?",
    hash: "#/guide",
    target: ['[data-tour="status"]'],
    placement: "bottom",
    body: (
      <p>
        These badges show whether Path of Building is ready and which version runs, and tell you
        when an update or new game data is waiting. If numbers are missing in a guide, look here
        first.
      </p>
    ),
  },
  {
    id: "about",
    title: "That is the tour",
    hash: "#/about",
    target: ['[data-tour="nav-about"]'],
    body: (
      <p>
        Versions and credits are under About. Press the ? button in the bar to take this tour again.
      </p>
    ),
  },
];

/** The steps for this window: a plain browser has no desktop-only pages to point at. */
export function stepsFor(inDesktop: boolean): readonly AppTourStep[] {
  return TOUR_STEPS.filter((step) => inDesktop || step.desktopOnly !== true);
}
