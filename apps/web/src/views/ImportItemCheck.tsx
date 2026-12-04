import { useEffect, useRef, useState } from "react";
import type { PobItemCheckSlot, PobItemCheckView } from "@astrolabe/contracts/calc";
import {
  Badge,
  Button,
  Callout,
  Ledger,
  Panel,
  type LedgerRow,
  type ValueState,
} from "@astrolabe/ui";
import { checkPastedItem } from "../api/pob-item-check";
import { measuredState } from "../guide/measured";
import { statLabel } from "../guide/upgrade-review";
import { smallSafe } from "./GearNextUpgrades";

/*
 * One item from the game against the imported build (F-29): the player hovers an item in the game,
 * presses Ctrl+C and pastes the text here. Path of Building reads the item and calculates the
 * build with it in each slot it fits; the page shows what changes. Nothing is read from the game
 * itself, only the text the player pastes.
 */

type Check =
  | { readonly status: "idle" }
  | { readonly status: "running" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "done"; readonly view: PobItemCheckView };

export function ImportItemCheck({ code }: { code: string }) {
  const [text, setText] = useState("");
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const latest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => latest.current?.abort(), []);

  const run = () => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    setCheck({ status: "running" });
    checkPastedItem(code, text, controller.signal).then(
      (view) => {
        if (!controller.signal.aborted) setCheck({ status: "done", view });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setCheck({
          status: "error",
          message: error instanceof Error ? error.message : "The item could not be checked.",
        });
      },
    );
  };

  return (
    <Panel title="Check an item">
      <p className="catalog__note">
        Hover an item in the game, press Ctrl+C and paste the text here. Path of Building shows what
        the item would change on this build.
      </p>
      <label className="catalog__label" htmlFor="item-check-text">
        Item text
      </label>
      <textarea
        id="item-check-text"
        className="import-form__code"
        value={text}
        rows={6}
        spellCheck={false}
        placeholder="Paste the item as the game copies it"
        onChange={(event) => {
          setText(event.target.value);
          // A result belongs to the text it was calculated from.
          latest.current?.abort();
          setCheck({ status: "idle" });
        }}
      />
      <div className="import-form__actions">
        <Button onClick={run} disabled={text.trim() === "" || check.status === "running"}>
          {check.status === "running" ? "Checking…" : "Check item"}
        </Button>
      </div>
      {check.status === "error" ? (
        <Callout tone="danger" title="The item could not be checked">
          {check.message}
        </Callout>
      ) : null}
      {check.status === "done" ? <ItemCheckResult view={check.view} /> : null}
    </Panel>
  );
}

function slotRows(view: PobItemCheckView, s: PobItemCheckSlot): LedgerRow[] {
  const metrics = [...Object.keys(view.weights), ...view.guards.map((g) => g.stat)];
  return [
    {
      id: "gain",
      label: "Weighted gain",
      state: measuredState(s.gain),
      format: "ratio",
      emphasis: true,
    },
    ...metrics.map((m): LedgerRow => {
      const d = s.deltas;
      const value = d.status === "ok" ? d.value[m] : undefined;
      const state: ValueState =
        d.status === "uncalibrated"
          ? { status: "uncalibrated", reason: d.reason }
          : d.status === "failed"
            ? { status: "error", message: d.error.message }
            : value === undefined
              ? { status: "error", message: `${m} was not measured for this item` }
              : measuredState({ status: "ok", value, source: d.source });
      return {
        id: `delta-${m}`,
        label: `Change in ${statLabel(m)}`,
        state,
        format: smallSafe(state, "integer"),
      };
    }),
  ];
}

function SlotBadge({ slot: s }: { slot: PobItemCheckSlot }) {
  if (s.deltas.status === "failed") return <Badge tone="danger">Could not be calculated</Badge>;
  if (s.opens.length > 0) {
    return <Badge tone="warning">Opens a weakness: {s.opens.map(statLabel).join(", ")}</Badge>;
  }
  if (s.notAnUpgrade) return <Badge tone="neutral">Not an upgrade</Badge>;
  if (s.fixes.length > 0) {
    return <Badge tone="success">Upgrade, fixes {s.fixes.map(statLabel).join(", ")}</Badge>;
  }
  if (s.gain.status === "ok") return <Badge tone="success">Upgrade</Badge>;
  return <Badge tone="info">Gain not measurable</Badge>;
}

function ItemCheckResult({ view }: { view: PobItemCheckView }) {
  return (
    <section aria-label="Item check result">
      <p>
        <strong>{view.item.name}</strong> · {view.item.base}
      </p>
      <ul className="gear-next__list">
        {view.slots.map((s) => (
          <li key={s.slot} className="gear-next__entry">
            <p className="gear-next__head">
              <span className="gear-next__slot">{s.slot}</span> <SlotBadge slot={s} />
            </p>
            <details className="gear-next__numbers">
              <summary>The numbers</summary>
              <Ledger rows={slotRows(view, s)} />
              {s.unsupportedLines.length === 0 ? null : (
                <p role="note">
                  Path of Building does not calculate these lines, so the change leaves them out:{" "}
                  {s.unsupportedLines.join(" / ")}
                </p>
              )}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
