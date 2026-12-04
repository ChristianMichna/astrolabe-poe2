import { useState } from "react";
import { Button, Callout } from "@astrolabe/ui";
import { markSetupSeen, setupSeen } from "./SetupPage";

/**
 * On the start page until the player has connected Claude or said "not now": the way to the
 * setup page. Reading the saved guides needs no Claude, so it is an offer, not a gate.
 */
export function SetupOffer() {
  const [hidden, setHidden] = useState(setupSeen);
  if (hidden) return null;
  return (
    <Callout tone="info" title="Connect Claude to plan your own builds">
      The saved guides below work without it. To plan a build, Astrolabe works together with Claude
      Desktop or Claude Code on this computer, with your own Claude account.{" "}
      <Button size="sm" variant="primary" onClick={() => (window.location.hash = "#/setup")}>
        Set up Claude
      </Button>{" "}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          markSetupSeen();
          setHidden(true);
        }}
      >
        Not now
      </Button>
    </Callout>
  );
}
