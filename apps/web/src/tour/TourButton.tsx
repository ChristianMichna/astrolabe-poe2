import { getDesktopBridge } from "../desktop/bridge";
import { useTour } from "./TourProvider";

/** The "?" in the top bar: starts the guided tour again at any time (desktop app only). */
export function TourButton() {
  const { start, active } = useTour();
  if (getDesktopBridge() === undefined) return null;
  return (
    <button
      type="button"
      className="tour-button"
      onClick={start}
      disabled={active}
      aria-label="Take the guided tour"
      title="Take the guided tour"
    >
      ?
    </button>
  );
}
