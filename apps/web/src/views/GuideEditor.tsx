import { useMemo, useState } from "react";
import type { GuideEdit, GuideEditView, GuideView } from "@astrolabe/contracts/guide";
import { Badge, Button, Callout, Panel, formatNumber } from "@astrolabe/ui";
import { saveGuideEdits } from "../api/guide-edit";
import { loadGuideVersions } from "../api/guide-versions";
import { searchCatalog } from "../api/catalog";
import { useDebounced } from "../api/use-debounced";
import { useLoaded } from "../api/use-loaded";
import { changedRows, samePlace, withEdit } from "../guide/guide-edit";

/*
 * Edit a guide by hand (F-17): swap a gem of a stage or the item of a gear slot, and Path of
 * Building calculates the changed build again. The guide with the new numbers is saved as a new
 * version (the one shown before stays in the version list). No Claude run is involved, so the
 * panel says what the change leaves as it was. Only a guide this app made can be edited.
 */

const SEARCH_LIMIT = 12;
const SEARCH_DELAY_MS = 250;

type Pick = { readonly kind: "gem" | "uniqueItem"; readonly edit: (id: string) => GuideEdit };

export function GuideEditor({
  view,
  guideId,
  lastEdit,
  onSaved,
}: {
  view: GuideView;
  guideId: string;
  /** What the last save changed, kept by the page because saving reads the guide again. */
  lastEdit: GuideEditView | undefined;
  onSaved: (done: GuideEditView) => void;
}) {
  const versions = useLoaded((signal) => loadGuideVersions(guideId, signal), guideId);
  const stages = view.guide.progression.stages;
  const tiers = view.guide.gear.tiers;
  const [stageKey, setStageKey] = useState(
    (stages.findLast((s) => s.kind === "endgame") ?? stages.at(-1))?.key ?? "",
  );
  const [tierId, setTierId] = useState(tiers.at(-1)?.budgetTier ?? "");
  const [edits, setEdits] = useState<GuideEdit[]>([]);
  // Names of the picked entities, which the guide's own name list does not know yet.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<Pick | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const name = (id: string): string => view.names[id] ?? picked[id] ?? id;
  const itemName = (tier: string, slot: string): string =>
    view.gear.find((g) => g.budgetTier === tier && g.slot === slot)?.target?.name ??
    "a crafted item";
  const describe = (edit: GuideEdit): string => {
    if (edit.kind === "item") {
      return `${edit.budgetTier} ${edit.slot}: ${itemName(edit.budgetTier, edit.slot)} → ${name(edit.uniqueId)}`;
    }
    const stage = stages.find((s) => s.key === edit.stageKey);
    const skill = stage?.state.skills.find((s) => s.key === edit.skillKey);
    const old = edit.supportIndex === undefined ? skill?.gem : skill?.supports[edit.supportIndex];
    return `${stage?.label ?? edit.stageKey}: ${old === undefined ? "?" : name(old.gemId)} → ${name(edit.gemId)}`;
  };

  if (versions.status !== "ready" || versions.value.versions.length === 0) return null;
  const current = versions.value.versions.find((v) => v.current);
  if (current === undefined) return null;
  const blocked = versions.value.restoreBlocked;
  const stage = stages.find((s) => s.key === stageKey);
  const tier = tiers.find((t) => t.budgetTier === tierId);

  const save = (): void => {
    setBusy(true);
    setProblem(undefined);
    saveGuideEdits(guideId, { expectedRevision: current.revision, edits }).then(
      (done) => {
        setBusy(false);
        setEdits([]);
        onSaved(done);
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : "The change was not saved.");
      },
    );
  };

  return (
    <details className="guide-edit">
      <summary>
        Edit by hand
        {view.guide.metadata.handEdits === undefined ||
        view.guide.metadata.handEdits.length === 0 ? null : (
          <>
            {" "}
            <Badge tone="info">edited</Badge>
          </>
        )}
      </summary>
      <Panel title="Edit this guide by hand" variant="recessed">
        <p>
          Swap a gem or a unique item. Path of Building calculates the changed build again and the
          guide is saved as a new version; the one shown now stays in the list. The texts are not
          rewritten.
        </p>
        {blocked === undefined ? null : (
          <Callout tone="info" title="A comment is still open">
            {blocked}
          </Callout>
        )}
        {lastEdit === undefined ? null : <EditResult done={lastEdit} />}
        <div className="guide-edit__grid">
          <section aria-label="Gems">
            <h4>Gems</h4>
            <select
              aria-label="Stage"
              value={stageKey}
              onChange={(e) => setStageKey(e.target.value)}
            >
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <ul className="guide-edit__rows">
              {(stage?.state.skills ?? []).flatMap((skill) =>
                [
                  { support: undefined, gemId: skill.gem.gemId },
                  ...skill.supports.map((g, i) => ({ support: i, gemId: g.gemId })),
                ].map((row) => {
                  const edit = (id: string): GuideEdit => ({
                    kind: "gem",
                    stageKey,
                    skillKey: skill.key,
                    ...(row.support === undefined ? {} : { supportIndex: row.support }),
                    gemId: id as never,
                  });
                  const pending = edits.find((e) => samePlace(e, edit("")));
                  return (
                    <li key={`${skill.key}-${String(row.support)}`}>
                      <span>
                        {row.support === undefined ? "" : "↳ "}
                        {name(row.gemId)}
                        {pending?.kind === "gem" ? ` → ${name(pending.gemId)}` : ""}
                      </span>{" "}
                      <Button
                        size="sm"
                        disabled={busy || blocked !== undefined}
                        onClick={() => setPicking({ kind: "gem", edit })}
                      >
                        Change
                      </Button>
                    </li>
                  );
                }),
              )}
            </ul>
          </section>
          <section aria-label="Gear">
            <h4>Gear</h4>
            <select
              aria-label="Gear tier"
              value={tierId}
              onChange={(e) => setTierId(e.target.value)}
            >
              {tiers.map((t) => (
                <option key={t.budgetTier} value={t.budgetTier}>
                  {t.budgetTier}
                </option>
              ))}
            </select>
            <ul className="guide-edit__rows">
              {(tier?.slots ?? []).map((slot) => {
                const edit = (id: string): GuideEdit => ({
                  kind: "item",
                  budgetTier: tierId,
                  slot: slot.slot,
                  uniqueId: id as never,
                });
                const pending = edits.find((e) => samePlace(e, edit("")));
                return (
                  <li key={slot.slot}>
                    <span>
                      {slot.slot}: {itemName(tierId, slot.slot)}
                      {pending?.kind === "item" ? ` → ${name(pending.uniqueId)}` : ""}
                    </span>{" "}
                    <Button
                      size="sm"
                      disabled={busy || blocked !== undefined}
                      onClick={() => setPicking({ kind: "uniqueItem", edit })}
                    >
                      Change
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
        {picking === undefined ? null : (
          <Picker
            kind={picking.kind}
            onCancel={() => setPicking(undefined)}
            onPick={(id, label) => {
              const edit = picking.edit(id);
              setEdits((all) => withEdit(all, edit));
              setPicking(undefined);
              setPicked((all) => ({ ...all, [id]: label }));
            }}
          />
        )}
        {edits.length === 0 ? null : (
          <div className="guide-edit__pending">
            <h4>Changes to save</h4>
            <ul>
              {edits.map((e) => (
                <li key={describe(e)}>
                  {describe(e)}{" "}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setEdits((all) => all.filter((x) => x !== e))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            <Button onClick={save} disabled={busy || blocked !== undefined}>
              {busy ? "Path of Building is calculating …" : "Calculate and save as a new version"}
            </Button>
          </div>
        )}
        {problem === undefined ? null : (
          <Callout tone="danger" title="The change was not saved" live>
            {problem}
          </Callout>
        )}
      </Panel>
    </details>
  );
}

function Picker({
  kind,
  onPick,
  onCancel,
}: {
  kind: "gem" | "uniqueItem";
  onPick: (id: string, label: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const q = useDebounced(text, SEARCH_DELAY_MS);
  const hits = useLoaded(
    (signal) => searchCatalog({ q, kind, limit: SEARCH_LIMIT }, signal),
    `${kind}-${q}`,
  );
  const what = kind === "gem" ? "gem" : "unique item";
  return (
    <div className="guide-edit__picker">
      <label>
        Search a {what}{" "}
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </label>{" "}
      <Button size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      {hits.status === "loading" ? <p>Searching …</p> : null}
      {hits.status === "error" ? (
        <Callout tone="warning" title="The search failed" live>
          {hits.message}
        </Callout>
      ) : null}
      {hits.status === "ready" ? (
        hits.value.hits.length === 0 ? (
          <p>Nothing found.</p>
        ) : (
          <ul className="guide-edit__hits">
            {hits.value.hits.map((h) => (
              <li key={h.id}>
                <Button size="sm" onClick={() => onPick(h.id, h.label ?? h.id)}>
                  {h.label ?? h.id}
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

function EditResult({ done }: { done: GuideEditView }) {
  const measures = useMemo(() => done.measured.map((m) => ({ m, ...changedRows(m) })), [done]);
  return (
    <Callout tone="success" title={`Saved as version ${String(done.revision)}`}>
      <ul>
        {done.applied.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
      {measures.map(({ m, rows, others }) => (
        <div key={`${m.subject}-${m.calcProfile}`} className="guide-edit__measure">
          <strong>{m.subject}</strong> · {m.calcProfile} · Path of Building {m.pobVersion}
          {rows.length === 0 ? (
            <p>None of the shown numbers changed.</p>
          ) : (
            <ul>
              {rows.map((r) => (
                <li key={r.label}>
                  {r.label}:{" "}
                  {r.before === undefined ? "" : `${formatNumber(r.before, "integer")} → `}
                  {formatNumber(r.after, "integer")}
                </li>
              ))}
            </ul>
          )}
          {others === 0 ? null : <p>{String(others)} other outputs changed too.</p>}
        </div>
      ))}
      {done.notes.length === 0 ? null : (
        <>
          <p>What this change leaves as it was:</p>
          <ul>
            {done.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      )}
    </Callout>
  );
}
