import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Badge, Button, Callout, GuideNotes, Panel, Tabs } from "@astrolabe/ui";
import type { ProgressionStage, RichText } from "@astrolabe/contracts/build";
import {
  stageSectionKey,
  type ArchivedGuide,
  type GuideListItem,
  type GuideListView,
  type GuideEditView,
  type GuideView,
} from "@astrolabe/contracts/guide";
import { CraftingSection, gearTitle, craftingPlansOf, shownWithGear } from "./GuideCrafting";
import { useLoaded } from "../api/use-loaded";
import { GearSection } from "./GuideGear";
import { StageBar } from "./StageBar";
import { GuideNav, type NavSection } from "./GuideNav";
import { GuideSearch } from "./GuideSearch";
import { stageSearchText } from "../guide/stage-search";
import { PowerCurve } from "./PowerCurve";
import { TreeSection } from "./GuideTree";
import { StageNumbers } from "./StageNumbers";
import { StageUnsupported } from "./StageUnsupported";
import { GemCards } from "./GemCards";
import { GemOverview } from "./GemOverview";
import { GuideStatus } from "./GuideStatus";
import {
  AtlasSection,
  Bullets,
  EntityName,
  FaqSection,
  FurtherReadingSection,
  PlaystyleSection,
  Reasons,
  VariantsSection,
} from "./GuideText";
import { budgetTierOf } from "../guide/stage-budget";
import { readingAnchor, restoreAnchor, type ReadingAnchor } from "../guide/reading-anchor";
import { loadGuideList, loadGuideView } from "../api/guides";
import { loadPatchCheck } from "../api/patch-status";
import { RichTextView, nameOf } from "../guide/RichTextView";
import { BuildFileExportButton } from "./BuildFileExport";
import { StagePobCodeExport } from "./StagePobCode";
import { MarkdownExportButton } from "./MarkdownExport";
import { ExampleGuidesReload, GuideFileExportButton, GuideImportButton } from "./GuideFile";
import { CommentsBanner, GuideCommentsProvider } from "./SectionComments";
import { ElementComments } from "../comments/ElementComments";
import { commentSection } from "../comments/anchors";
import { RevisionDiffPanel } from "./RevisionDiffPanel";
import { GuideEditor } from "./GuideEditor";
import { GuideVersions } from "./GuideVersions";
import { SetupOffer } from "./SetupOffer";
import { PageHeader } from "../shell/PageHeader";
import { useGuideId } from "../shell/route";
import { splitReleaseId } from "../guide/release-id";
import { useDesktopStatus } from "../desktop/useDesktopStatus";

export function GuidePage() {
  const guideId = useGuideId();
  const desktop = useDesktopStatus();
  // The list is the start page, so a plain browser (preview, e2e) says why it is empty
  // instead of showing two failed requests.
  if (guideId === undefined && desktop.kind === "browser") return <GuideListBrowser />;
  return guideId === undefined ? <GuideList /> : <GuideDetail guideId={guideId} />;
}

function GuideListBrowser() {
  return (
    <div className="page">
      <PageHeader
        kicker="Guides"
        title="Saved guides"
        subtitle="Guides Claude finished for you on this computer."
      />
      <Callout tone="warning" title="Guides need the desktop app">
        This page runs in a normal browser. Open Astrolabe from its installer or the desktop
        shortcut to see your saved guides.
      </Callout>
    </div>
  );
}

function GuideList() {
  // An import adds a guide, so the list is asked again under a new key.
  const [imports, setImports] = useState(0);
  const [imported, setImported] = useState<string | undefined>(undefined);
  // The list is read again when the check of the saved guides ends: a guide of an older release
  // stays in the archive until its check has confirmed it for the current game data.
  const [reads, setReads] = useState(0);
  const check = usePatchCheckRunning(imports, () => setReads((n) => n + 1));
  const list = useLoaded<GuideListView>(loadGuideList, `list-${imports}-${reads}`);
  return (
    <div className="page">
      <PageHeader
        kicker="Guides"
        title="Saved guides"
        subtitle="Guides Claude finished for you on this computer."
      />
      <SetupOffer />
      <GuideImportButton
        onImported={(guideId) => {
          setImported(guideId);
          setImports((n) => n + 1);
        }}
      />
      <ExampleGuidesReload onReloaded={() => setImports((n) => n + 1)} />
      {check.running ? (
        <Callout tone="info" title="Checking the saved guides" live>
          The saved guides are being checked against the current game data. Guides it confirms stay
          in the list; the others are kept in the archive below.
        </Callout>
      ) : null}
      {check.problem === undefined ? null : (
        <Callout tone="warning" title="The check of the saved guides could not be read" live>
          {check.problem} Guides of an older release may be in the archive until it is read.
        </Callout>
      )}
      {list.status === "loading" ? <p>Loading guides …</p> : null}
      {list.status === "error" ? (
        <Callout tone="danger" title="Guides could not be loaded" live>
          {list.message}
        </Callout>
      ) : null}
      {list.status === "ready" ? <GuideListBody view={list.value} imported={imported} /> : null}
    </div>
  );
}

/** How often the page asks while the check of the saved guides runs. */
const CHECK_POLL_MS = 3000;

/**
 * Follows the check of the saved guides (F-19) while it runs and calls `onFinished` once it ends.
 * A failing read is shown, never taken for "not running".
 */
function usePatchCheckRunning(
  key: number,
  onFinished: () => void,
): { running: boolean; problem: string | undefined } {
  const [state, setState] = useState<{ running: boolean; problem: string | undefined }>({
    running: false,
    problem: undefined,
  });
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasRunning = false;
    const poll = () => {
      loadPatchCheck(controller.signal).then(
        (view) => {
          if (controller.signal.aborted) return;
          setState({ running: view.running, problem: undefined });
          if (view.running) {
            wasRunning = true;
            timer = setTimeout(poll, CHECK_POLL_MS);
          } else if (wasRunning) {
            onFinished();
          }
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState({
            running: false,
            problem: error instanceof Error ? error.message : "The check could not be read.",
          });
        },
      );
    };
    poll();
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
    // `onFinished` only bumps a counter; the check is followed again after an import (`key`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function GuideListEntry({ item, staleBadge }: { item: GuideListItem; staleBadge: boolean }) {
  return (
    <a className="guide-list__link" href={`#/guide/${encodeURIComponent(item.guideId)}`}>
      <strong>{item.ascendancyName ?? item.ascendancyId}</strong>{" "}
      {item.mainSkillName ?? item.mainSkillId} <ReleaseBadge item={item} show={staleBadge} />{" "}
      {item.mode.hardcore ? <Badge tone="neutral">Hardcore</Badge> : null}{" "}
      {item.mode.ssf ? <Badge tone="neutral">SSF</Badge> : null}{" "}
      {item.origin === "imported" ? <Badge tone="neutral">Imported file</Badge> : null}{" "}
      <span className="guide-list__date">{dateFormat.format(new Date(item.generatedAt))}</span>
    </a>
  );
}

/** Says how a guide of an older release stands: confirmed for the current patch, or not. */
function ReleaseBadge({ item, show }: { item: GuideListItem; show: boolean }) {
  if (item.current || !show) return null;
  if (item.carriedOver?.verdict === "unaffected") {
    return <Badge tone="success">Checked for the current patch</Badge>;
  }
  if (item.carriedOver?.verdict === "needs-recalc") {
    return <Badge tone="warning">Needs recalculation</Badge>;
  }
  return <Badge tone="warning">Older game data</Badge>;
}

const ARCHIVE_REASON: Record<ArchivedGuide["reason"], string> = {
  superseded: "Replaced by another guide of the same build",
  "older-data": "Older game data",
};

/**
 * One guide per build, newest on the current game data; every other stored guide is kept in a
 * closed section below, so nothing is lost and nothing outdated or doubled clutters the list.
 */
function GuideListBody({ view, imported }: { view: GuideListView; imported: string | undefined }) {
  const { guides, archived } = view;
  const readable = guides.filter((item) => !("error" in item));
  // An import that is not the current guide of its build would look like it did nothing.
  const importedArchived = archived.find((item) => item.guideId === imported);
  return (
    <>
      {importedArchived === undefined ? null : (
        <Callout tone="info" title="The imported guide is in the archive">
          {importedArchived.reason === "superseded"
            ? "A newer guide of the same build is shown above, so the imported one is kept below."
            : "It was built with older game data, so it is kept below."}{" "}
          <a href={`#/guide/${encodeURIComponent(importedArchived.guideId)}`}>Open it</a>
        </Callout>
      )}
      {guides.length === 0 && archived.length === 0 ? (
        <Callout tone="info" title="No guide yet">
          When Claude finishes a guide in a run, it shows up here. A guide file someone gave you can
          be imported with the button above.
        </Callout>
      ) : null}
      {readable.length === 0 && archived.length > 0 ? (
        <Callout tone="info" title="No guide on the current game data">
          Every saved guide was built with older game data or has a newer version. They are all kept
          below.
        </Callout>
      ) : null}
      {guides.length > 0 ? (
        <ul className="guide-list">
          {guides.map((item) => (
            <li key={item.guideId}>
              {"error" in item ? (
                <Callout tone="danger" title={`Guide ${item.guideId.slice(0, 8)}`}>
                  {item.error}
                </Callout>
              ) : (
                <GuideListEntry item={item} staleBadge />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {archived.length > 0 ? (
        <details className="guide-archive" open={readable.length === 0}>
          <summary>Earlier versions and older game data ({archived.length})</summary>
          <p className="guide-archive__note">
            Nothing here was deleted. These guides are older copies of a build or were built with
            older game data; they still open and export.
          </p>
          <ul className="guide-list">
            {archived.map((item) => (
              <li key={item.guideId}>
                <GuideListEntry item={item} staleBadge={false} />
                <span className="guide-archive__reason">{ARCHIVE_REASON[item.reason]}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function GuideDetail({ guideId }: { guideId: string }) {
  // A new revision (comments applied) reads the guide again.
  const [revisionReads, setRevisionReads] = useState(0);
  const loaded = useLoaded<GuideView>(
    (signal) => loadGuideView(guideId, signal),
    `${guideId}-${String(revisionReads)}`,
  );
  const reread = useCallback(() => setRevisionReads((n) => n + 1), []);
  // A restored version changes the comment states too: the comments are read again.
  const [restores, setRestores] = useState(0);
  // What the last hand edit changed: saving reads the guide again, so the page keeps the answer.
  const [lastEdit, setLastEdit] = useState<GuideEditView | undefined>(undefined);
  const edited = useCallback((done: GuideEditView) => {
    setLastEdit(done);
    setRevisionReads((n) => n + 1);
  }, []);
  const restored = useCallback(() => {
    setRevisionReads((n) => n + 1);
    setRestores((n) => n + 1);
  }, []);
  if (loaded.status === "loading") {
    return (
      <div className="page">
        <p>Loading the guide …</p>
      </div>
    );
  }
  if (loaded.status === "error") {
    return (
      <div className="page">
        <Callout tone="danger" title="The guide could not be loaded" live>
          {loaded.message}{" "}
          <Button size="sm" onClick={() => (window.location.hash = "#/guide")}>
            Back to the list
          </Button>
        </Callout>
      </div>
    );
  }
  return (
    <GuideCommentsProvider key={restores} guideId={guideId} onApplied={reread}>
      <GuideBody
        view={loaded.value}
        guideId={guideId}
        onRestored={restored}
        lastEdit={lastEdit}
        onEdited={edited}
      />
    </GuideCommentsProvider>
  );
}

/**
 * The game patch the data was made for, as one entry. The data release number is not shown on the
 * page (it means nothing to a reader); the full id is in the tooltip of the versions.
 */
function releaseVersions(id: string): { label: string; value: string }[] {
  const parts = splitReleaseId(id);
  return [
    parts === undefined
      ? { label: "Calculated on data", value: id }
      : { label: "Calculated on patch", value: parts.gamePatch },
  ];
}

/** The game patch a release id names; undefined when the id is not of the usual form. */
function gamePatchOf(id: string): string | undefined {
  return splitReleaseId(id)?.gamePatch;
}

function GuideBody({
  view,
  guideId,
  onRestored,
  lastEdit,
  onEdited,
}: {
  view: GuideView;
  guideId: string;
  onRestored: () => void;
  lastEdit: GuideEditView | undefined;
  onEdited: (done: GuideEditView) => void;
}) {
  const desktop = useDesktopStatus();
  const { guide } = view;
  const { summary, mechanics } = guide;
  const ascendancy = nameOf(view, { kind: "ascendancy", id: summary.ascendancyId });
  const gamePatch = gamePatchOf(guide.metadata.dataReleaseId);
  const skill = nameOf(view, { kind: "gem", id: summary.mainSkillId });
  const sortedStages = [...guide.progression.stages].sort((a, b) => a.order - b.order);
  const [stageKey, setStageKey] = useState(sortedStages[0]?.key ?? "");
  // One stage choice drives everything that depends on the stage: stage text, tree, gear budget.
  const currentStage = sortedStages.find((s) => s.key === stageKey);
  const mainRef = useRef<HTMLDivElement>(null);
  // A stage picked from the bar, the dial or the tree keeps the section being read in its place.
  const anchor = useRef<ReadingAnchor | null>(null);
  const pickStage = (key: string) => {
    // The stage shown again changes nothing, and a note kept for it would be restored later.
    if (key === stageKey) return;
    anchor.current = readingAnchor(mainRef.current);
    setStageKey(key);
  };
  useLayoutEffect(() => {
    restoreAnchor(anchor.current);
    anchor.current = null;
  }, [stageKey]);
  const searchable = useMemo(
    () => sortedStages.map((s) => ({ key: s.key, label: s.label, text: stageSearchText(s, view) })),
    // the stages come from the view; sorting makes a new array on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view],
  );
  const stageTier = budgetTierOf(currentStage, view);
  // The order of a build site's guide (Maxroll): what the build is, what to wear, which skills
  // and how to play them, why it works, the tree, the way there, then the endgame and questions.
  const nav: NavSection[] = [
    { id: "guide-summary", label: "Overview" },
    { id: "guide-gear", label: gearTitle() },
    // Plans of a gear slot are in the gear view; only the others keep a section of their own.
    ...(craftingPlansOf(view).some((p) => !shownWithGear(p, view))
      ? [{ id: "guide-crafting", label: "More crafting" }]
      : []),
    { id: "guide-gems", label: "Gems" },
    { id: "guide-playstyle", label: "Playstyle" },
    { id: "guide-mechanics", label: "How it works" },
    { id: "guide-tree", label: "Passive tree" },
    { id: "guide-stages", label: "Leveling to endgame" },
    { id: "guide-atlas", label: "Endgame" },
    ...(guide.variants.length > 0 ? [{ id: "guide-variants", label: "Variants" }] : []),
    ...(guide.faq.length > 0 ? [{ id: "guide-faq", label: "Troubleshooting" }] : []),
    ...(guide.research.length > 0
      ? [{ id: "guide-further-reading", label: "Further reading" }]
      : []),
  ];
  return (
    <div className="page page--guide guide-page">
      <GuideNav
        sections={nav}
        versionsTitle={`The PoB version and game patch are the ones this guide was calculated with, not the installed app's. Game data release ${guide.metadata.dataReleaseId}`}
        versions={[
          ...(desktop.kind === "desktop"
            ? [{ label: "Astrolabe", value: desktop.status.appVersion }]
            : []),
          { label: "Calculated with PoB", value: guide.metadata.pobVersion },
          ...releaseVersions(guide.metadata.dataReleaseId),
        ]}
      >
        {/* Under the index, like the build variants of a build site: one choice for the page. */}
        <StageBar stages={sortedStages} value={stageKey} onChange={pickStage} />
      </GuideNav>
      <GuideSearch
        rootRef={mainRef}
        stages={searchable}
        stageKey={stageKey}
        onPickStage={setStageKey}
      />
      <div className="guide-head">
        <PageHeader
          kicker="Build guide"
          title={`${ascendancy ?? summary.ascendancyId}: ${skill ?? summary.mainSkillId}`}
        />
        <ul className="guide-tags" aria-label="Build">
          <li>{ascendancy ?? summary.ascendancyId}</li>
          <li>{skill ?? summary.mainSkillId}</li>
          {gamePatch === undefined ? null : <li>Patch {gamePatch}</li>}
        </ul>
        <GuideStatus view={view} />
      </div>
      {/* The right rail of a build site: export, and the numbers of the chosen stage in view. */}
      <aside className="guide-rail" aria-label="Build file and numbers">
        <div className="guide-rail__exports">
          <BuildFileExportButton guideId={guideId} />
          <MarkdownExportButton guideId={guideId} />
          <GuideFileExportButton guideId={guideId} />
        </div>
        {currentStage === undefined ? null : (
          <div className="stage__numbers">
            <StageNumbers stage={currentStage} view={view} />
            <StageUnsupported stage={currentStage} view={view} />
          </div>
        )}
        <PowerCurve view={view} selected={stageKey} />
      </aside>
      <div className="guide-main" ref={mainRef}>
        <CommentsBanner />
        <ElementComments rootRef={mainRef} />
        <RevisionDiffPanel guideId={guideId} view={view} />
        <GuideVersions guideId={guideId} onRestored={onRestored} />
        <GuideEditor view={view} guideId={guideId} lastEdit={lastEdit} onSaved={onEdited} />
        {view.current ? null : view.carriedOver !== undefined ? (
          <Callout
            tone={view.carriedOver.verdict === "unaffected" ? "info" : "warning"}
            title="Shown with the app's game data"
          >
            This guide was built with {guide.metadata.dataReleaseId}. The patch check found every
            entry of it in {view.catalogReleaseId}, so names, gear and the tree come from that data.{" "}
            {view.carriedOver.verdict === "unaffected"
              ? "Nothing the guide uses changed."
              : "Some entries or game facts changed: its numbers keep the release they were calculated with and may be out of date."}
          </Callout>
        ) : (
          <Callout tone="warning" title="Older game data">
            This guide was built with {guide.metadata.dataReleaseId}; the app now runs with{" "}
            {view.catalogReleaseId}. Names are not shown until the guide is revalidated, and its
            numbers keep the release they were calculated with.
          </Callout>
        )}
        {view.unresolved.length > 0 ? (
          <Callout tone="warning" title="Some names and numbers are missing">
            The game data this app runs with does not know these entries, so they are shown as ids:{" "}
            {view.unresolved.join(", ")}
          </Callout>
        ) : null}
        <section
          id="guide-summary"
          className="guide-section"
          tabIndex={-1}
          {...commentSection("S9.summary", "Overview")}
        >
          <Panel title="Overview" className="guide-prose">
            <div className="guide-summary">
              <div>
                <GuideNotes>
                  {summary.introduction.map((p, i) => (
                    <p key={i}>
                      <RichTextView text={p} view={view} />
                    </p>
                  ))}
                  <p>
                    <RichTextView text={summary.playstyle} view={view} />
                  </p>
                  <p>
                    <RichTextView text={summary.scalingAxes} view={view} />
                  </p>
                </GuideNotes>
                {summary.closing === undefined ? null : (
                  <p className="guide-in-short">
                    {/* Some texts already open with the label; it is not said twice. */}
                    {opensWith(summary.closing, IN_SHORT) ? null : <strong>{IN_SHORT} </strong>}
                    <RichTextView text={summary.closing} view={view} />
                  </p>
                )}
              </div>
              {/* Pros and cons in one box, as on a build site; beside the text on wide screens. */}
              <div className="guide-proscons">
                <div className="guide-proscons__col guide-proscons__col--pro">
                  <h3>Strengths</h3>
                  <ul>
                    {summary.strengths.map((t, i) => (
                      <li key={i}>
                        <RichTextView text={t} view={view} />
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="guide-proscons__col guide-proscons__col--con">
                  <h3>Weaknesses</h3>
                  <ul>
                    {summary.weaknesses.map((t, i) => (
                      <li key={i}>
                        <RichTextView text={t} view={view} />
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </Panel>
        </section>
        <section id="guide-gear" className="guide-section" tabIndex={-1}>
          <GearSection
            view={view}
            stages={sortedStages}
            stageKey={stageKey}
            stageTier={stageTier}
          />
        </section>
        {craftingPlansOf(view).some((p) => !shownWithGear(p, view)) ? (
          <section id="guide-crafting" className="guide-section" tabIndex={-1}>
            <CraftingSection view={view} />
          </section>
        ) : null}
        <section
          id="guide-gems"
          className="guide-section guide-prose"
          tabIndex={-1}
          {...commentSection("S5.gems", "Skill setup")}
        >
          <Panel title="Gems" kicker="Every skill from act one to endgame">
            <GemOverview stages={sortedStages} view={view} />
          </Panel>
        </section>
        <section
          id="guide-playstyle"
          className="guide-section guide-section--text guide-prose"
          tabIndex={-1}
          {...commentSection("S9.playstyle", "Playstyle")}
        >
          <PlaystyleSection view={view} />
        </section>
        <section
          id="guide-mechanics"
          className="guide-section guide-prose"
          tabIndex={-1}
          {...commentSection("S9.mechanics", "How it works")}
        >
          <Panel title="How it works" kicker="Mechanics" variant="recessed">
            <div className="guide-split">
              <div>
                <GuideNotes>
                  <p>
                    <RichTextView text={mechanics.explanation} view={view} />
                  </p>
                </GuideNotes>
                <ul>
                  {mechanics.decisions.map((d, i) => (
                    <li key={i}>
                      {d.subject === undefined ? null : (
                        <>
                          <EntityName view={view} entity={d.subject} />
                          <strong>: </strong>
                        </>
                      )}
                      <RichTextView text={d.reason} view={view} />
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <Reasons
                  title="How the parts work together"
                  items={mechanics.interactions}
                  view={view}
                />
                <div {...commentSection("S5.gems", "Skill setup")}>
                  <Reasons title="Skill setups" items={mechanics.gemSetups} view={view} />
                </div>
                {mechanics.defences.length > 0 ? (
                  <>
                    <h3>Defences</h3>
                    <ul>
                      {mechanics.defences.map((d, i) => (
                        <li key={i}>
                          <RichTextView text={d.explanation} view={view} />
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {mechanics.resources === undefined ? null : (
                  <>
                    <h3>Resources</h3>
                    <p>
                      <RichTextView text={mechanics.resources} view={view} />
                    </p>
                  </>
                )}
              </div>
            </div>
          </Panel>
        </section>
        <section id="guide-tree" className="guide-section" tabIndex={-1}>
          <TreeSection
            view={view}
            stageIndex={Math.max(
              0,
              sortedStages.findIndex((s) => s.key === stageKey),
            )}
            onStageChange={(i) => {
              const key = sortedStages[i]?.key;
              if (key !== undefined) pickStage(key);
            }}
          />
        </section>
        <section
          id="guide-stages"
          className="guide-section"
          tabIndex={-1}
          {...commentSection("S6.notes", "Stage notes")}
        >
          <Panel title="Leveling to endgame">
            <Tabs
              label="Guide stages"
              value={stageKey}
              onChange={pickStage}
              items={sortedStages.map((stage, i) => ({
                id: stage.key,
                label: stage.label,
                hint: `Level ${stage.levelRange[0]}–${stage.levelRange[1]}`,
                content: (
                  <StageView
                    stage={stage}
                    previous={sortedStages[i - 1]}
                    view={view}
                    guideId={guideId}
                  />
                ),
              }))}
            />
          </Panel>
        </section>
        <section
          id="guide-atlas"
          className="guide-section guide-section--text guide-prose"
          tabIndex={-1}
          {...commentSection("S9.atlas", "Endgame")}
        >
          <AtlasSection view={view} />
        </section>
        {guide.variants.length > 0 ? (
          <section
            id="guide-variants"
            className="guide-section guide-section--text guide-prose"
            tabIndex={-1}
            {...commentSection("S9.variants", "Variants")}
          >
            <VariantsSection view={view} />
          </section>
        ) : null}
        {guide.faq.length > 0 ? (
          <section
            id="guide-faq"
            className="guide-section guide-section--text guide-prose"
            tabIndex={-1}
            {...commentSection("S9.faq", "Troubleshooting")}
          >
            <FaqSection view={view} />
          </section>
        ) : null}
        {guide.research.length > 0 ? (
          <section
            id="guide-further-reading"
            className="guide-section guide-section--text guide-prose"
            tabIndex={-1}
          >
            <FurtherReadingSection view={view} />
          </section>
        ) : null}
      </div>
    </div>
  );
}

function StageView({
  stage,
  previous,
  view,
  guideId,
}: {
  stage: ProgressionStage;
  previous: ProgressionStage | undefined;
  view: GuideView;
  guideId: string;
}) {
  const { state } = stage;
  // The ascendancy nodes this stage adds to the stage before it (its trial), in allocation order.
  const before = new Set<string>(previous?.state.tree.ascendancy ?? []);
  const newAscendancy = state.tree.ascendancy.filter((id) => !before.has(id));
  // Without tree notes or decisions the skills take the second column, so no column stays empty.
  const hasSide = stage.guide !== undefined || stage.rationale.length > 0;
  const stagePanel = (
    <Panel
      className="guide-prose"
      title={stage.label}
      kicker={`${stage.act === undefined ? "" : `Act ${stage.act} · `}Level ${stage.levelRange[0]}–${stage.levelRange[1]}`}
    >
      {stage.guide === undefined ? null : (
        <GuideNotes>
          <p>
            <RichTextView text={stage.guide.intro} view={view} />
          </p>
        </GuideNotes>
      )}
      <h3>What to do</h3>
      <ul>
        {stage.tasks.map((t, i) => (
          <li key={i}>
            <RichTextView text={t} view={view} />
          </li>
        ))}
      </ul>
      {newAscendancy.length > 0 ? (
        <p className="guide-ascendancy" data-testid="stage-ascendancy">
          <strong>Ascendancy trial: </strong>
          take{" "}
          {newAscendancy.map((id, i) => (
            <Fragment key={id}>
              {i > 0 ? ", then " : ""}
              <EntityName view={view} entity={{ kind: "passiveNode", id }} />
            </Fragment>
          ))}{" "}
          ({state.tree.ascendancy.length} ascendancy points so far).
        </p>
      ) : null}
      {stage.dangers.length > 0 ? (
        <>
          <h3>Dangers</h3>
          <ul>
            {stage.dangers.map((t, i) => (
              <li key={i}>
                <RichTextView text={t} view={view} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <StagePobCodeExport key={stage.key} guideId={guideId} stage={stage} />
    </Panel>
  );
  const skillsPanel = (
    <Panel title="Skills" kicker="Gems of this stage" className="guide-prose">
      <GemCards stage={stage} previous={previous} view={view} />
      {stage.guide === undefined || stage.guide.gemChanges.length === 0 ? null : (
        <>
          <h3>Why these skill changes</h3>
          <ul>
            {stage.guide.gemChanges.map((c, i) => (
              <li key={i}>
                <EntityName view={view} entity={c.gem} />
                {c.replaces === undefined ? null : (
                  <>
                    {" "}
                    (replaces <EntityName view={view} entity={c.replaces} />)
                  </>
                )}
                : <RichTextView text={c.reason} view={view} />
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        {state.tree.allocated.length} passive points allocated
        {state.tree.ascendancy.length > 0
          ? `, ${state.tree.ascendancy.length} ascendancy points`
          : ""}
        .
      </p>
    </Panel>
  );
  const treePanel =
    stage.guide === undefined ? null : (
      <Panel title="Passive tree" kicker="Why these nodes" className="guide-prose">
        <Reasons title="Choices" items={stage.guide.treeNotes} view={view} />
        <Bullets title="Gear at this point" items={stage.guide.gearNotes} view={view} />
        <Bullets title="Before you move on" items={stage.guide.checklist} view={view} />
        {stage.guide.nextStep === undefined ? null : (
          <p className="guide-next">
            <strong>Next: </strong>
            <RichTextView text={stage.guide.nextStep} view={view} />
          </p>
        )}
      </Panel>
    );
  const whyPanel =
    stage.rationale.length > 0 ? (
      <Panel title="Why" kicker="Decisions" variant="recessed" className="guide-prose">
        <ul>
          {stage.rationale.map((r, i) => (
            <li key={i}>
              {r.subject === undefined ? null : (
                <>
                  <EntityName view={view} entity={r.subject} />
                  <strong>: </strong>
                </>
              )}
              <RichTextView text={r.reason} view={view} />
            </li>
          ))}
        </ul>
      </Panel>
    ) : null;
  return (
    <div className="stage" {...commentSection(stageSectionKey(stage.key), stage.label)}>
      <div className="stage__column">
        {stagePanel}
        {hasSide ? skillsPanel : null}
      </div>
      <div className="stage__column">
        {hasSide ? (
          <>
            {treePanel}
            {whyPanel}
          </>
        ) : (
          skillsPanel
        )}
      </div>
    </div>
  );
}

const IN_SHORT = "In short:";

/** Whether rich text already starts with a label such as "In short:" (any case). */
function opensWith(text: RichText, label: string): boolean {
  const first = text[0];
  return (
    first?.type === "text" && first.text.trimStart().toLowerCase().startsWith(label.toLowerCase())
  );
}
