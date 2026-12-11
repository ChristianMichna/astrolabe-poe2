# @astrolabe/server

Lokaler Astrolabe-Server (ADR-0004): läuft in der App, lauscht **nur auf
`127.0.0.1`** und bietet

- den **MCP-Endpunkt** `/mcp` (Streamable HTTP, zustandslos) für Claude Code
  und für die `.mcpb`-Brücke von Claude Desktop,
- die **REST-API** und **Live-Events (SSE)** für das Frontend,
- die **forge-Schleife** (ADR-0003) als Zustandsmaschine mit SQLite.

## forge-Schleife

Claude bekommt nie den ganzen Auftrag, sondern je Aufruf genau eine kleine
Aufgabe mit eigenem Antwortschema (`ForgeTask` aus `@astrolabe/contracts`).
Jede Abgabe prüft der Server sofort, in dieser Reihenfolge:

1. **Schema** der Aufgabe (Zod → JSON-Pointer im Befund)
2. **G1** – jede ID existiert im Katalog des Daten-Release
3. **Zahlen** – `text`-Segmente enthalten keine Ziffern (`free_number`, G8);
   `calc`-Verweise zeigen auf ein vorhandenes Ergebnis und einen vorhandenen
   Stat (`unknown_calc_ref`, G2)
4. **eigene Prüfung** der Aufgabe (z. B. Ascendancy passt zur Klasse,
   Rechnung über die Engine; fehlgeschlagene Rechnung = Befund `calc_failed`)

Bei Befunden bleibt dieselbe Aufgabe offen (`attempt + 1`, Befunde in
`findings`). Nach `maxAttemptsPerTask` Fehlversuchen entscheidet der Nutzer im
Frontend (Frage „Retry the task" / „Abort the run"). Deterministische Schritte
(z. B. S3-Skelettrechnung) macht der Server ohne Claude.

Gibt eine Prüfung (S10) einen Guide-Teil zurück, bekommt die Aufgabe, die ihn
neu schreibt, die Befunde in `findings`. Dieselben Befunde gehen an die
Kürzungs- und die Stimm-Runde des Teils (`S9.cut-*`, `S9.voice-*`), die direkt
danach kommen, damit sie nicht streichen oder umformulieren, was die Befunde
beantwortet; ihr Hinweistext sagt, dass sie weiter nur streichen bzw. nur
umformulieren dürfen. Weitergereichte Befunde gelten nur, solange die Runden
dieses Teils folgen: Jede andere Aufgabe, ein neu geschriebener Teil oder ein
Kommentar auf den Teil verwirft sie (die Runden laufen dann ohne sie, wie
vorher). Wird ein Versuch abgelehnt, bleiben die
zurückgegebenen Befunde (mit `returnTo`) neben den neuen Prüfbefunden stehen.

Ein Kommentar auf einen Guide-Teil gibt Claude als `previous` die Fassung, die
der Spieler gelesen hat (nach Kürzung und Stimm-Runde, `writtenResult` aus
`@astrolabe/agents`), nicht den ursprünglich geschriebenen Teil.

| MCP-Werkzeug                    | Vertrag          | Zweck                                                                                                                                                                                                          |
| ------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forge_attach`                  | `forge.attach`   | Sitzungscode → Lauf, erste Aufgabe                                                                                                                                                                             |
| `forge_next`                    | `forge.next`     | nächste Aufgabe; wartet bis zu `waitLongPollSeconds`, solange der Nutzer dran ist                                                                                                                              |
| `forge_submit`                  | `forge.submit`   | Abgabe; Antwort enthält Befunde und immer den nächsten Schritt                                                                                                                                                 |
| `forge_ask_user`                | `forge.ask_user` | Rückfrage als Karte im Frontend                                                                                                                                                                                |
| `forge_status`                  | `forge.status`   | Zustand des Laufs                                                                                                                                                                                              |
| `catalog_search`, `catalog_get` | –                | IDs und Katalogdaten (als Daten gekennzeichnet); `catalog_search` filtert nach Text, Art und `tags` (mindestens eines von beiden nötig ist nicht gefordert, ohne Filter kommen Einträge in Katalogreihenfolge) |
| `calc_evaluate`                 | –                | Build-Zustand rechnen, Ergebnis mit `calcId`, Engine und PoB-Version                                                                                                                                           |

`calc_evaluate` prüft jedes Ergebnis gegen den Vertrag `CalcResult`, bevor es
an Claude geht; passt es nicht, antwortet das Werkzeug mit einem Fehler. Zeilen,
die PoB nicht rechnet, stehen in `unsupportedMods`, mit Quellen in
`unsupportedModSources` (Vertragsform) und lesbar in `unsupportedModsFrom`
(`{ line, from }`, derselbe Wortlaut wie im G2-Befund über `describeUnsupportedSources` aus `@astrolabe/agents`, Namen aus dem Katalog):
„the item in Helmet“, „the passive <Name>“ und für ein Jewel im Passivbaum
(PoB-Slot `Jewel <Knoten-Id>`) „the jewel in socket <Name des Socket-Knotens>“.
Kennt der Katalog einen Knoten nicht, heißt es „the passive <Id> (not in the
catalog)“ bzw. „the item in Jewel <Id>“, nie ein geratener Name. Hat die
Engine keine Quellen erfasst, fehlen beide Felder.

Werkzeugnamen nutzen `_` statt `.`, weil Claude-Werkzeugnamen nur
`[a-zA-Z0-9_-]` erlauben; die Verträge behalten die Punkt-Namen. Dazu gibt es
den MCP-Prompt `astrolabe` (Startsatz mit Sitzungscode) und Server-
Instructions, die Claude anweisen, die Schleife bis `done` selbst
weiterzuführen.

## REST-API (Frontend)

| Methode | Pfad                             | Inhalt                                                                                                                                               |
| ------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/api/health`                    | `calcEngine` (`fake`/`pob`), `dataReleaseId`                                                                                                         |
| `GET`   | `/api/claude/status`             | `mcpLastCallAt`: Zeitpunkt des letzten Aufrufs von `/mcp` mit gültigem Token (`null`: noch keiner seit Start)                                        |
| `POST`  | `/api/runs`                      | `{ request: BuildRequest, pipelineId? }` → `runId`, `sessionCode`, `expiresAt`                                                                       |
| `GET`   | `/api/runs/:runId`               | ganzer Laufzustand (Ergebnisse, offene Fragen, aktuelle Aufgabe)                                                                                     |
| `POST`  | `/api/runs/:runId/session-code`  | neuer Code, z. B. für einen neuen Chat                                                                                                               |
| `POST`  | `/api/runs/:runId/interventions` | `UserIntervention` (Variante wählen, sperren, ablehnen, Pause, Antwort, Stufe neu)                                                                   |
| `GET`   | `/api/runs/:runId/candidates`    | `CandidateComparisonView`: Kandidaten (S2), Messungen (S3), Namen, Ergebnisse, gewählte Variante (S4); eine gespeicherte Auswahl eines nicht gelisteten Kandidaten steht als `selection:<key>` in `unresolved`; 404 unbekannt, 400 (`invalid_request`) bei beschädigtem S2/S3/S4-Ergebnis (nennt den Ergebnis-Schlüssel) oder nicht zusammenpassenden Ergebnissen (nennt die betroffenen Felder der Sicht) |
| `GET`   | `/api/runs/:runId/events`        | SSE, `id` = `seq` des Laufs; `Last-Event-ID` spielt Verpasstes nach                                                                                  |
| `GET`   | `/api/runs/:runId/timing`        | wohin die Zeit ging: Client-, Prüf-, Job-, Spieler-Wartezeit je Versuch und gesamt; ein fehlendes Feld heißt nicht gemessen |
| `GET`   | `/api/runs/:runId/telemetry`     | `RunTelemetry`: Zeit je Stufe S0–S11, langsamste Aufgaben, Gate-Rückläufer je Aufgabe, Jobs, Rechen-Aufrufe, PoB-Pool, Verkehr mit Claude                    |
| `GET`   | `/api/telemetry/runs`            | die jüngsten Läufe (`runId`, `phase`, Zeiten), neueste zuerst                                                                                         |
| `GET`   | `/api/telemetry/report`          | die letzten Läufe als Klartext (für „Copy diagnostics")                                                                                              |

Schutz:

- Anfragen mit fremdem `Host` (DNS-Rebinding) oder fremdem `Origin`
  (Webseiten im Browser) werden mit 403 abgewiesen; erlaubte Origins setzt die
  App (`allowedOrigins`, nur exakte Origins).
- **Zugriffstoken je Installation**: Alles außer `/api/health` verlangt
  `Authorization: Bearer <token>`. Der Server legt das Token beim ersten Start
  an (`%APPDATA%\Astrolabe\access-token`, sonst
  `~/.config/astrolabe/access-token`, nur für den Besitzer lesbar). Die
  `.mcpb`-Brücke liest es dort; Claude Code bekommt es per
  `claude mcp add --transport http astrolabe http://127.0.0.1:47615/mcp --header "Authorization: Bearer <token>"`
  (die App zeigt den Befehl an).
- Falsche Sitzungscodes: höchstens `attachFailuresPerMinute` je Minute.
- Höchstens 16 offene Event-Streams, 1 MB je Anfrage.

## Lokale Telemetrie

Wohin die Zeit eines Guide-Laufs geht, wird **nur auf diesem Rechner** gemessen und in der
App unter „Performance" (Seite „Plan with Claude") gezeigt; „Copy diagnostics" enthält die
letzten drei Läufe als Text. Nichts verlässt den Rechner.

- **Aus den Events** (`engine/run-timing.ts`, `engine/run-telemetry.ts`): Zeit je Stufe
  (Claude-Antwort, Server-Prüfung, Job-Zeit der Stufe; Server-Arbeit zwischen Aufgaben auf Lauf-Ebene), Rückläufer je Aufgabe,
  Gate und Code, Jobs (Dauer, Neustarts). Keine zusätzliche Buchführung.
- **Als Stichproben** (SQLite-Tabelle `telemetry`, `telemetry.ts`): jeder Aufruf von
  `CalcPort.calculate` für einen Lauf (Antworten und Prüfungen; Optimierer-Suchen, Item-Power und
  Synergie-Messungen laufen an ihm vorbei und stehen als Job-Zeit und Pool-Batches da; Dauer, Profile, fehlgeschlagene Profile, je Aufgabe oder Job),
  Zeichen zwischen Server und Claude je Aufgabe, und die `batch-timed`-Batches des PoB-Pools
  (`workerCpu` je Phase). Pool-Batches gehören keinem Lauf; sie werden dem Lauf zugerechnet,
  wenn sie in einem seiner Job-Fenster endeten, und markiert, wenn andere Läufe gleichzeitig
  arbeiteten (`overlappingRuns`). Stichproben werden gebündelt (höchstens im Sekundentakt) geschrieben; Pool-Batches älter als `POOL_SAMPLE_RETENTION_DAYS` (30)
  werden beim Start gelöscht, Stichproben eines Laufs bleiben mit dem Lauf.
- **Token sind nicht messbar**: das Modell läuft im Claude des Spielers und meldet nichts
  zurück. Gezählt werden Zeichen (`traffic`), die zeigen, welche Aufgaben schwer sind.
- Ein fehlendes Feld heißt nicht gemessen, nie `0`. Eine Stichprobe, die nicht gespeichert
  werden kann, bricht den Lauf nicht ab, wird gezählt und einmal im Log gemeldet.
- Der Pool meldet über `PoolTelemetrySink` (`startServer({ poolTelemetry })`); Aufrufer, die
  den Pool selbst starten (`main.ts`, Desktop), leiten dessen `onEvent` mit `batch-timed` dorthin.

## Pipelines

`Pipeline.plan(ctx)` liefert für den aktuellen Laufzustand deterministisch den
nächsten Schritt (`task`, `server`, `wait_user`, `done`). Dadurch übersteht ein
Lauf Neustarts und Chatwechsel. Enthalten ist nur die **PoC-Pipeline**
(`poc`: S2-Kandidaten → S3-Skelettrechnung → S4-Auswahl im Frontend →
S5-Gems → S5-Rechnung), die die Mechanik mit echten Vertragsschemas beweist.
Die echten Stufen und Prompts kommen aus `packages/agents`.

Einstellungen (Versuche, Wartezeiten, Code-Gültigkeit, Kandidatenzahl,
Calc-Profile) stehen in `config/forge/forge.json`.

## Rechnen

`CalcPort` ist die schmale Sicht des Servers auf den Rechendienst. Bis der
PoB-Worker-Pool (`apps/calc`) mit der Umwandlung BuildState → PoB angebunden
ist, rechnet **calc-fake**: deterministische Fantasiewerte mit Stat-Namen
`fake.*` und PoB-Version `v0.0.0-calc-fake`. Er muss ausdrücklich gewählt
werden (`--calc fake`), `GET /api/health` und `calc_evaluate` melden
`engine: "fake"`.

## Entwicklung

```bash
pnpm --filter @astrolabe/server build
node apps/server/dist/main.js --catalog <daten-release-ordner> --calc fake \
  [--port 47615] [--db astrolabe.sqlite] [--origin http://127.0.0.1:5173]
claude mcp add --transport http astrolabe http://127.0.0.1:47615/mcp --header "Authorization: Bearer $(cat ~/.config/astrolabe/access-token)"
```

Zum Ausprobieren ohne Abo-Verbrauch: `npx @modelcontextprotocol/inspector`.

Speicher: `node:sqlite` (in Node/Electron enthalten, kein natives Modul für
Windows zu bauen; ohne Flag ab Node 22.13, daher `engines` ≥ 22.13; Node meldet
es noch als experimentell). Rechenergebnisse werden mitgespeichert
(`PersistedCalc`), damit calc-Verweise einen Neustart überstehen.

## Lange Schleifen in Claude

Stand der Recherche (24.11.2026, nicht selbst in Claude Desktop gemessen):

- Claude Desktop/claude.ai beenden eine Antwort nach einer nicht
  veröffentlichten Zahl von Werkzeugaufrufen („Claude reached its tool-use
  limit for this turn", Berichte: etwa 20 seit März 2026) mit einem
  **Continue**-Knopf; der Kontext bleibt erhalten. Claude Code hat diese
  Grenze in der Praxis nicht so eng.
- Claude Desktop bricht MCP-Aufrufe nach etwa **60 s** ab (Fehlerberichte).

Folgen im Server:

- `forge_submit` liefert immer schon den nächsten Schritt mit, ein eigener
  `forge_next`-Aufruf je Aufgabe entfällt (≈ 1 Aufruf pro Aufgabe plus
  Katalog-/Rechenaufrufe).
- `forge_next` wartet höchstens `waitLongPollSeconds` (20 s), deutlich unter
  60 s, und meldet dann `wait_user` mit `retryAfterSeconds`.
- Der Lauf liegt vollständig im Server: Nach „Continue", einer neuen
  Antwort oder einem neuen Chat (neuer Code über
  `POST /api/runs/:runId/session-code`) geht es an derselben Stelle weiter.
- Erwartung für einen ganzen Guide (40–80 Aufgaben): in Claude Desktop
  mehrere „Continue", in Claude Code meist am Stück. Das Frontend soll
  „Paused in Claude – press Continue" anzeigen, wenn eine Weile keine
  Abgabe kommt. Messung im Ende-zu-Ende-Test mit echtem Abo steht aus.

Quellen: [startdebugging.net](https://startdebugging.net/2026/05/fix-claude-reached-its-tool-use-limit-for-this-turn/),
[jdhodges.com](https://www.jdhodges.com/blog/claude-reached-tool-use-limit-fix/),
[Fehlerbericht 60-s-Abbruch](https://claudeissues.com/issue/63379-bug-desktop-app-cancels-stdio-mcp-tool-calls-at-60s-and-ignores-mcp-tool-timeout).

## Offen

- Adapter `CalcPort` → `@astrolabe/calc` (sobald BuildState → PoB existiert)
- echte Stufen-Aufgaben und Prompts aus `packages/agents`, Gates G3–G8
- Pipeline-Ergebnis als `GuideDocument`: Die PoC-Pipeline meldet `done` und
  `guide.ready` mit einer `guideId`, zu der es noch **kein** Guide-Dokument
  gibt; das Ergebnis sind die Stufenergebnisse unter `GET /api/runs/:runId`.
- calc-Verweise sind an Daten-Release und Calc-Profile des Laufs gebunden,
  noch nicht an den Lauf selbst (Herkunft je Lauf speichern).
- Ereignis-Nachlieferung per SSE seitenweise statt auf einmal; Grenzen für
  Anzahl und Größe gespeicherter Läufe; Log-Schwärzung (Pfade, später Keys).
- Einbindung in `apps/desktop` (Port, Pfade im App-Datenordner, Origin des Fensters)

## Pipelines

- `poc`: Proof of Concept (S2 → S3 → S4 → S5.gems) zum Prüfen der Schleife.
- `forge`: echte Planungsstufen aus `packages/agents` (S0 bis S2). Danach endet
  der Lauf mit dem `PlanStep` `blocked` und dem Fehler `stage_not_implemented`,
  bis S3 ff. gebaut sind. Einstellungen: `config/agents/stages.json`
  (Option `--stages`, Standard `config/agents/stages.json`).

## PoB-Adapter (`PobCalc`)

`src/calc/pob-calc.ts` setzt den `CalcPort` auf den PoB-Rechendienst (`CalcPool`
aus `apps/calc`): Basis-Build laden (`build.load`, je Basis einmal), per
`diffBuildState` aus `packages/calc-client` auf den gewünschten Zustand patchen
(`build.applyPatch`), je Profil `calc.stats`, danach den Patch-Handle freigeben.
Fehler werden zu `failed`-Ergebnissen mit Ursache, nie zu Ersatzwerten.

`src/calc/item-text.ts` rendert `ItemSpec` als PoB-Itemtext aus Katalogdaten
(`createItemRenderer`). Wertbereiche `(min-max)` bleiben im Text, der Roll geht
als `{range:F}` an PoB, das selbst rechnet und rundet. Grenzen: Uniques
erscheinen mit `Implicits: 0` (der Katalog trennt Implicits nicht) und mit PoBs
Standard-Roll; Socketables, Uniques mit ungewählter Variante, fehlende Texte
und unbekannte Raritäten führen zu einem Fehler statt zu einem abweichenden
Item. `src/calc/base-builds.ts` (`ClassBaseBuilds`) liefert den Ausgangs-Build
je Klasse aus `BaseBuildSource` (PoB erzeugt ihn; `CalcPool.baseBuild` folgt
im PoB-Thread).

Calc-Profile: Die Stufen rechnen mit festen Standardprofilen aus
`config/agents/stages.json` (S3: `mapping` und `pinnacle`, das erste ist das
Profil des Baum-Optimierers). Der Spieler passt Gegner und Buffs über
`BuildRequest.calcOverrides` an (PoB-Optionsnamen, Freitext gesperrt). Die
Engine hängt sie an jede Berechnung eines Laufs, auch an die des Optimierers;
sie gewinnen gegen das Profil und gegen `BuildState.config`. Ein Ändern der
Overrides während eines Laufs gibt es noch nicht (die App setzt sie beim
Anlegen).

`--calc pob` startet den echten PoB-Pool (`--pob-root`, `--optimizer`).

## Hintergrund-Jobs und S3

Der `PlanStep` `job` startet rechenintensive Arbeit (S3: Skelett-Builds mit
Baum-Optimierung in PoB) außerhalb des Run-Locks. `forge_next` antwortet bis
zum Ende mit "wait" (Long-Poll wie beim Warten auf den Nutzer); das Ergebnis
wird danach wie ein Server-Schritt gespeichert, ein Fehler beendet den Lauf mit
`job_failed`. Ein Job, der länger als `jobTimeoutMinutes` (`config/forge/forge.json`) läuft, beendet den Lauf mit `job_failed`; die späte Antwort wird verworfen, ein Abbruch der Rechnung selbst gibt es noch nicht. Meldet ein Job Fortschritt (die Baumsuchen S3/S5/S6 melden nach jedem Auswertungs-Batch über `ctx.progress`, der Optimizer über `onProgress`), gilt stattdessen die Leerlauffrist `jobIdleTimeoutMinutes` und die Obergrenze `jobMaxMinutes`, gerechnet ab Jobstart. Lange Messungen zwischen den Batches zählen als Leerlauf.

**Neustart und Update.** Der Lauf trägt ab dem
Start eines Jobs einen Marker (`RunRecord.job`: Schlüssel, Label, `resumes`),
der mit dem Lauf in SQLite steht und erst beim Ende des Jobs (Ergebnis, Fehler,
`redoStage`) verschwindet. Beim Start der App ruft `startServer` einmal
`engine.resumeInterruptedJobs()` auf: Jeder Lauf in der Phase `planning` mit
Marker plant seinen nächsten Schritt neu und startet den Job selbst, ohne Aufruf
von Claude. Das ist idempotent und deterministisch: Der Job sieht dieselben
gespeicherten Ergebnisse wie vorher und rechnet von vorn (Zwischenstände gibt es
nicht), ein zweiter Aufruf oder ein `forge_next` direkt danach startet nichts doppelt.
Pausierte Läufe warten auf den Spieler; will die Pipeline den Job nicht mehr
(neue Version), fällt der Marker weg. Ein Job, der öfter als `jobMaxResumes`
(`config/forge/forge.json`) unterbrochen wurde, beendet den Lauf sichtbar mit
`job_failed` (kein Dauerschleifen-Neustart); `resume` des Spielers startet ihn
mit frischem Zähler. Sichtbar ist das über das Event `job.state` (`running`,
`resuming`, `finished`, `failed`, `cancelled`, Vertrag 0.33.0); die App zeigt "Continuing
after a restart".

Beim Beenden des Servers (`stopJobs`, vor dem Schließen des Pools) werden
laufende Jobs verworfen, ohne den Lauf als fehlgeschlagen zu speichern, und
es startet kein neuer Job mehr: Ein `forge_next`, das beim Schließen noch
unterwegs ist, darf nicht auf dem schließenden Pool starten (früher endete der
Lauf dann mit `job_failed: PobCalc is closed`). Ein Lauf, der an einem Job
scheiterte (`job_failed`), setzt der Spieler mit `resume` fort (der Job läuft
neu); nach `job_failed`, `returns_exhausted` oder `validation_failed` startet
`redoStage` die Stufe neu, mit frischen Rücksprüngen. Alle gespeicherten
Ergebnisse bleiben. Ein bereits mit `PobCalc is closed` gescheiterter Lauf wird
nicht automatisch geholt; er geht mit `resume` weiter.

`src/calc/skeleton.ts` (`PobSkeleton`) ist der `SkeletonPort` auf PoB und
`optimizeTree`; er wird mit `PobCalc` in `start.ts` verdrahtet, sobald
`CalcPool.baseBuild` in main ist.

## Zielbuild-Slider (F-08)

`loadStageConfig` liest `prioritiesFile` aus `stages.json` (`config/agents/priorities.json`) nach
`stages.priorities`; `PobSkeleton` bekommt sie als Option `priorities`. `objectiveFor` nimmt die
Slider-Stellungen des Antrags (`request.preferences.priorities`) und ersetzt damit die Gewichte der
Suche in S3 (Skelett, Platzhalter-Waffe, Ascendancy), S5 (Haupt- und Ascendancy-Baum) und S6
(Stufen); Untergrenzen bleiben. Erst danach greift die Minion-Umbenennung. Stellungen ohne
Slider-Konfiguration lassen den Job sichtbar scheitern, nie still mit dem Standardziel.

## Crafting und Preise als MCP-Werkzeuge

`craft_simulate` (Monte-Carlo-Simulation, Paket `crafting-sim`) und `economy_price`
(Marktpreise, Paket `economy`) sind registriert, wenn `StartOptions.craftConfigPath`
bzw. `StartOptions.economy` gesetzt sind (Entwicklungs-Einstieg: `--craft-config`,
Standard `config/crafting/sim.json`; `--economy <cache-dir>` schaltet die Preise ein).
Ohne Konfiguration gibt es das Werkzeug nicht, statt einen Platzhalter zu liefern.
Fehlschläge (unbekannte Katalog-IDs, Abruf gescheitert) sind Fehlerantworten mit Code,
nie leere Ergebnisse. Mit Economy rechnet der Simulator Kosten aus dem Preisbuch der
Liga der Anfrage, nennt sie keine, aus der aktuellen Challenge-Liga des Anbieters (jede Kostenangabe trägt die Liga ihres Preisbuchs); ohne Preise bleiben Kosten `uncalibrated`. Offen (siehe
`packages/economy/README.md`): Abbildung der Währungs-Items und der Kontakt im
User-Agent; bis dahin scheitert `economy_price` mit einem klaren Fehler. Die Desktop-App
muss `economy.cacheDir` und `appVersion` setzen.

## Gem-Level je Stufe

Der Zielbuild trägt die Gem-Level seines Endziels. `scaleGemLevels` setzt in S6 die Gems jeder
Stufe auf das höchste Level, dessen Level-Anforderung aus den Katalogstufen des Gems das
Charakterlevel der Stufe erfüllt (nie über dem Ziellevel). Ein Gem, das in der Stufe noch nicht
nutzbar ist, behält sein niedrigstes Level, damit G3 es benennen kann. Die Berechnungen der Stufen
laufen mit diesen Leveln.

Die Ascendancy-Knoten des Ziels gehören in S6 zu jeder Stufe, deren Charakterlevel das Ziellevel
erreicht (in der Regel die Endgame-Stufe), und werden dort mitgerechnet. Frühere Stufen tragen
keine: Der Daten-Release kennt die Ascendancy-Punkte nur als Summe, nicht, wann sie vergeben werden
(`releaseFacts` in `config/data-pipeline/normalize.json`, `ascendancyByAct`).

Ein Ascendancy-Knoten, dessen Zeile „Grants Skill: <Name>“ einen Skill der Setups gewährt (etwa der
Minion eines Notables), ist in der Ascendancy-Suche Pflicht (`requiredNodeIds`), auch wenn PoB die
Zeile als nicht gerechnet meldet: Die Suche misst nur den Hauptskill und würde ihn sonst nie nehmen,
während PoB das Gem auch ohne den Knoten rechnet. Mit Trial-Plan kommt der Pfad zu diesem Knoten
an den Anfang der Reihenfolge, damit die ersten Punkte ihn nehmen (`calc/granted-skills.ts`).

Das S3-Skelett (`PobSkeleton.evaluate`) startet jedes Gem auf der höchsten Katalogstufe, die
`s3.level` erlaubt (höchstens `maxGemLevel` aus `config/agents/stages.json`). Danach misst PoB
die Attribute: `fitGemLevelsToAttributes` senkt jedes Gem auf die höchste Stufe, deren
Katalog-Anforderung die gemessenen Summen erfüllen (`attributes`: Release-Id, PoB-Summe,
PoB-Anforderung); meldet PoB danach noch eine Lücke, senkt `lowerGemsAskingFor` die Gems, die
das fehlende Attribut verlangen, je eine Stufe. Bleibt eine Lücke, die kein Gem verursacht, schlägt
S3 sichtbar fehl. Vorher sucht das Skelett die Ascendancy des Kandidaten (Punkte:
`s3.ascendancyPoints`, sonst `passivePoints.ascendancy` der Release, `s3AscendancyPoints` in
`start.ts`; fehlt beides, warnt der Start) und dann den Hauptbaum darauf; beide Suchen meiden
Knoten, deren Mods PoB nicht rechnet (`s5.unsupportedMods`), und sehen die Passives aus den
`keyEntities` des Kandidaten zuerst. Die Platzhalter-Waffe fällt nur heraus, wenn sie eine
unerfüllte Attribut-Anforderung über den Stand ohne Waffe hebt.

## Respecs zwischen Stufen (F-06)

`start.ts` reicht `s6.respec` aus `config/agents/stages.json` (`maxRespecs`, `maxRefund`,
`metric`) an den Optimizer, die Schwelle je Stufe (`respecMinGainRatio`) kommt aus der Stufenart
über `respecGain` in `packages/agents`. Für Minion-Builds bildet `respecFor` die Metrik über
`minion.statMap` ab, wie `objectiveFor` das Ziel. Stufen, deren Respec-Prüfung PoB nicht
berechnen konnte (`respecSkipped`), landen als Warnung im Log und mit Grund im Feld
`respecSkipped` ihrer Stufe (gespeichertes `S6.stages`-Ergebnis, `ProgressionPlan`, contracts
0.35.0); Guide-Ansicht und Markdown-Export zeigen es an der Stufe. Nennt der Optimierer eine
unbekannte Stufe, schlägt der Job sichtbar fehl. `maxRespecs` ist 2 (Vorgabe Christian
30.11.2026): wenige Respecs nur bei großem Gewinn, Kosten werden nicht gemessen. Die
Entscheidung misst auf der Basis des Ziel-Builds (siehe oben), die Standardconfig ist noch
nicht mit echtem PoB gemessen (Budget).

### Abgelehnte Respecs (F-08, contracts 0.40.0)

Lehnt die Respec-Regel eine gemessene Neuwahl ab (`ProgressionResult.respecDeclined` des
Optimierers), hängt `optimizeProgression` in `src/calc/skeleton.ts` sie als `respecDeclined` an
ihre Stufe (gespeichertes `S6.stages`-Ergebnis, danach `ProgressionPlan`):

- Nennt der Optimierer eine unbekannte Stufe oder eine Stufe mehrfach, schlägt der Job sichtbar
  fehl, wie bei `respecSkipped`.
- `ProgressionRequest.finishStage` (gesetzt vom Job `S6.stages`) schließt jede gemessene Stufe
  ab, bevor etwas auf ihr aufbaut: die Attribut-Wahl (F-08) mit Neumessung. Die Stufe speichert
  Zustand und calcs, die der Haken zurückgibt, und die Neuwahl wird aus genau diesem Zustand
  gemessen. Vorher lief die Attribut-Wahl erst nach `optimizeProgression`; die gespeicherte Stufe
  trug dann neue calcIds, `gain` aber die alten, und `S6.plan` scheiterte am Vertrag
  („the gain is derived from a PoB calculation of the stage …", Spark-Lauf 4.12.2026).
- Der Baum der Neuwahl (`allocated`) wird wie die Stufe gemessen: derselbe Stufenzustand (Level,
  skalierte Gems, Ascendancy, die Attribut-Wahl auf Knoten, die beide haben; eigene
  Attribut-Knoten der Neuwahl bleiben ohne Wahl), nur der Baum ersetzt, über `calc.calculate` mit allen
  `s6.calcProfiles`. Der Calc-Port persistiert (`PersistedCalc`), die calcIds lösen also auch
  nach einem Neustart auf. Die Ergebnisse stehen in `alternative.calcs`; ein fehlgeschlagenes
  Profil bleibt ein `failed`-Outcome und wird als Warnung geloggt.
- `gain` ist `derived` (Formel `respec.gain`, `RESPEC_GAIN_VERSION`): Neuwahl / verschachtelt − 1
  auf `metric`, gemessen im ersten Profil von `s6.calcProfiles`. Eingaben sind die beiden
  `pob`-Quellen (Stufe, Neuwahl).
- Profil gleich, Zustand nicht: Der Optimizer-Evaluator von S6 (`createPobTreeEvaluator`), mit
  dem die Respec-Regel entscheidet, misst im selben Profil, aber auf seiner eigenen Basis
  (`input.target.state` mit leerem Baum: Ziel-Level, Gem-Level des Ziels, keine Ascendancy). Der
  Server misst im Stufenzustand. Der gespeicherte `gain` kann deshalb von der Zahl abweichen, auf
  der die Regel entschied. Liegt er auf der anderen Seite der Schwelle der Stufe
  (`respecMinGainRatio`) als `gain_below_threshold` sagt, gibt es eine Warnung im Log; die Gründe
  bleiben die des Optimierers.
- `failed`: Eine der beiden Messungen schlägt fehl, die Engine liefert ein angefordertes Profil
  nicht (`calc_profile_missing`) oder ein Ergebnis ist nicht gespeichert (`calc_result_missing`,
  mit allen fehlenden calcIds). `uncalibrated`: `metric` fehlt in PoBs Ausgabe, die Stufe misst
  auf der Metrik keinen positiven Wert (wie in der Regel) oder beide teilen sich eine Rechnung.
  Beides wird mit Stufe und Grund als Warnung geloggt.
- Jede Stufe mit `respecDeclined` wird vor dem Speichern gegen `ProgressionStage` geprüft
  (Profile, Gewinn-Eingaben, Refunds, Ausschlüsse); Label, Art und Texte, die erst später
  kommen, füllt die Prüfung mit Markern, die nicht gespeichert werden. Ein Widerspruch lässt den
  Job scheitern statt erst den Plan-Schritt.
- Budget: Die Messungen laufen nach der Suche, Stufe für Stufe nacheinander, und zählen gegen kein
  Budget: nicht gegen `maxEvaluations` des Optimierers und nicht gegen `maxRespecs` (abgelehnte
  Respecs verbrauchen kein Respec). Die Zahl ist durch abgelehnte Stufen × Profile begrenzt. Nach
  den Messungen nennt der Log-Eintrag „progression measured the re-picks the rule declined" Stufen
  und Anzahl der tatsächlich gelaufenen Messungen.

Ist `maxRespecs` 0 (oder fehlt `respec`), misst der Optimierer keine Neuwahl, und es entsteht kein
`respecDeclined`.

## Patch-Revalidierung (F-19)

`src/tools/revalidate.ts` prüft einen gespeicherten Guide gegen neuere Daten-Releases:
`revalidateStoredGuide({ guide, releaseDirs, now })` validiert den Guide gegen `GuideDocument`, liest
die Manifeste der Release-Verzeichnisse (das des Guides zuerst, das geprüfte zuletzt) samt Diff je
späterem Release und ruft `revalidateGuide` aus `@astrolabe/revalidate`. Ergebnis ist ein
`PatchStatus`. Fehlt ein Diff oder passt die Kette nicht, gibt es einen `RevalidationError`, nie
`unaffected`. Noch nicht angebunden: ein MCP-Tool (braucht einen Vertrags-PR; dort dürfen keine
freien Pfade ankommen, nur Release-IDs, die der Server auf sein Datenverzeichnis abbildet) und die
Ablage gespeicherter Guides.

## MCP-Tool `guide_revalidate` (F-19)

Mit `--releases-dir <Ordner>` (oder `releasesDir` in `startServer`) bietet der MCP-Endpunkt das Tool
`guide_revalidate` an: `{ guideId, toReleaseId }` → `PatchStatus`. Ohne die Option gibt es das Tool nicht.

- Der Ordner enthält je entpacktem Daten-Release einen Unterordner mit dem Namen der Release-ID.
- Der Guide kommt aus dem eigenen Speicher (`RunStore.findGuide`: Ergebnis `S11.guide` des zuletzt
  gespeicherten Laufs mit dieser `guideId`); Pfade kommen nie vom Client.
- Die Kette wird von `toReleaseId` über `previousReleaseId` bis zum Release des Guides gebaut.
- Fehlercodes (Tool-Fehler): `guide_not_found`, `release_unknown`, `release_not_newer`, `diff_missing`,
  `guide_invalid`. Nie ein stilles „unaffected", wenn die Prüfung nicht möglich ist.

## Nur-Katalog-Modus (F-01, Day-0)

Gibt es für einen Daten-Release noch keine passende PoB-Version (neuer Patch,
`release.pobVersion` ≠ installierte PoB), startet der Server trotzdem: mit
`--calc none` ausdrücklich, mit `--calc pob` automatisch, wenn die PoB-Version
des Pools nicht zum Release passt (der Pool wird beim Beenden geschlossen).
Dann gilt `calc.engine = "none"` (`CalcNone`):

- Gespeicherte Rechenergebnisse früherer Läufe bleiben lesbar; neue Rechnungen
  scheitern mit `calc_unavailable`.
- Katalog, Suche, `guide_revalidate` und das Fenster laufen weiter.
- Neue Läufe (`POST /api/runs`) und `calc_evaluate` antworten mit dem Fehler
  `calc_unavailable` (HTTP 409 / MCP-Fehler) und nennen Grund und fehlende
  PoB-Version; es gibt nie `0` oder leere Ersatzwerte.
- `GET /api/health` meldet `calcEngine: "none"`, `catalogOnly: true` und
  `catalogOnlyReason`.

## Automatische Neuprüfung gespeicherter Guides (F-19)

Mit `--releases-dir` prüft der Server direkt nach dem Start jeden gespeicherten
Guide, der mit einem älteren Release gebaut wurde, gegen das Release, mit dem
er läuft (`GuideSweeper`, im Hintergrund). Die Desktop-App startet den Server
nach jeder Installation eines Daten-Releases neu, damit läuft die Prüfung
automatisch nach einem Patch.

- Ergebnis je Guide und Release in SQLite (`patch_checks`): das `PatchStatus`
  oder der Fehlercode (`diff_missing`, `guide_invalid`, ...), nie ein stilles
  „unverändert".
- `GET /api/guides` listet die gespeicherten Guides (neueste zuerst) mit Release, Ascendancy- und
  Hauptskill-Name `current` (mit dem geladenen Release gebaut) und `origin` (`run`: Guide eines eigenen Laufs, `imported`: aus einer Guide-Datei, auch die Beispiel-Guides), Form `GuideListView` der
  Verträge; ein Name fehlt, wenn der Katalog die ID nicht kennt (nie durch die ID ersetzt), und ein
  nicht lesbarer Guide steht mit `error` in der Liste (auch ein beschädigter Datensatz). Die Liste ist aufgeräumt (`arrangeGuideList`, `src/guides/guide-list.ts`, contracts 0.38.0): `guides` hält je Build (Ascendancy, Hauptskill, Modus) nur den neuesten Guide auf dem aktuellen Daten-Release; ein Guide auf älterem Release zählt auch, wenn die gespeicherte Patch-Prüfung gegen das laufende Release nichts entfernt hat (`carriedOver`, Regel `carryOverOf` und Quelle `guideSweep.view()` wie bei der Guide-Ansicht, contracts 0.42.0; solange die Prüfung nach einem Release-Wechsel noch läuft, steht ein älterer Guide im Archiv); alle anderen stehen in `archived` mit Grund `superseded` (ein neuerer Guide desselben Builds, `supersededBy`) oder `older-data` (älteres Release, kein Guide des Builds auf dem aktuellen). Nichts wird gelöscht, auch archivierte Guides lassen sich öffnen und exportieren; nicht lesbare Guides werden nie versteckt. `GET /api/guides/:guideId` liefert den Guide (`PublishedGuide`, 404
  unbekannt, ohne Run-Store 400; ein gespeicherter Guide, der den Vertrag verletzt, ist 500
  `stored_data_invalid` mit „is not a valid guide“, siehe Fehlercodes der Export-Routen unten).
- `GET /api/guides/:guideId/view` liefert `GuideView` der Verträge: den Guide, die Anzeigenamen
  aller Katalog-Referenzen (`names`, Schlüssel `<kind>:<id>`, gesammelt mit `collectGuideRefs`), deren Hover-Karten (`entities`, `src/guides/entity-cards.ts`; dazu seit contracts 0.43.0 Namen und Karten der Knoten jeder genannten Aszendenz über `linkedRefs`, eine Ebene tief, damit die App sie als Unterkarte öffnen kann; ein Knoten, den der Katalog nicht kennt oder nicht beschreiben kann, steht in `unresolved`; seit contracts 0.44.0 auch die Karten der Spielmechaniken (`keyword:<id>`), deren Formen in den Texten der Karten, des Gears und der Erklärungen selbst stehen, mit `keywordForms`; eine Form, die zwei Keywords teilen, verweist auf keins), die
  gespeicherten Rechenergebnisse aller `calcId` im Guide (`results`) und was nicht aufgelöst
  werden konnte (`unresolved`). Nichts wird ersetzt oder geschätzt; nur Mods haben im Katalog
  keinen Namen, ihr Text (Zeilen mit „; " verbunden) dient als Name, und ein leerer Text bleibt
  in `unresolved`. Gehört der Guide zu einem
  anderen Daten-Release als dem geladenen (`current: false`), werden keine Namen aufgelöst,
  außer die gespeicherte Patch-Prüfung genau dieser Revision gegen das geladene Release hat keine
  ID entfernt (Urteil `unaffected` oder `needs-recalc`): Dann kommen Namen, Gear-Karten und Tree
  aus dem geladenen Katalog und die Antwort trägt `carriedOver` (contracts 0.39.0). Die
  Ergebnisse bleiben, ungültige gespeicherte Ergebnisse stehen als `calc:<id>` in `unresolved`.
  Die Neuprüfung (`GuideSweeper`) prüft einen gespeicherten Befund erneut, der nur ein geändertes
  Bild zählte (vor `PRESENTATION_ONLY_FIELDS`). Das Release, mit dem der Server läuft, gilt für
  die Prüfung als installiert, auch wenn es nicht im Release-Ordner liegt (gebündeltes Release der
  Desktop-App).
  Die Antwort enthält je eindeutiger `calcId` ein vollständiges `CalcResult` (einige hundert KB
  bei großen Guides, lokal unkritisch). Unbekannter Guide oder unbekannte `revision` 404,
  ungültige `revision` und fehlender Run-Store 400; ein gespeicherter Guide oder eine
  gespeicherte Revision, die den Vertrag verletzt, ist 500 `stored_data_invalid`.
- `GET /api/guides/:guideId/file` liefert den Guide als `GuideFile` (Guide und die gespeicherten
  PoB-Ergebnisse, auf die seine Zahlen verweisen), zum Weitergeben. Fehlt ein gültiges Ergebnis,
  endet der Export mit 500 `stored_data_invalid`, die Meldung nennt die `calcId`s (nie eine Datei
  mit fehlenden Zahlen).
  Unbekannter Guide 404; ein gespeicherter Guide, der den Vertrag verletzt, ist 500
  `stored_data_invalid`.
  `POST /api/guides/import` (Body bis 32 MB) liest so eine Datei ein: Format und Vertrag werden
  geprüft, auch dass jede `calcId` des Guides ihr Ergebnis in der Datei hat (400 sonst; die
  Ergebnisse sind die Messungen der anderen Installation und werden nicht neu berechnet), die Ergebnisse unverändert gespeichert (ein anderes Ergebnis unter einer
  schon gespeicherten `calcId` lehnt den Import ab), dann der Guide in `imported_guides`
  (derselbe Guide noch einmal ersetzt die Kopie; ein Guide, den ein eigener Lauf erzeugt hat,
  wird nicht überschrieben). Importierte Guides gelten in `GET /api/guides` wie Lauf-Guides: je Build zählt der neueste auf dem aktuellen Release.
- Option `exampleGuidesDir` (`StartOptions`): beim Start liest `importExampleGuides` die `*.json`
  dieses Ordners als `GuideFile` und spielt jeden Guide ein, den der Speicher noch nicht hat (ein
  späterer Start lässt eine unveränderte Kopie in Ruhe, eine abweichende Fassung ersetzt sie). Eine Datei, die sich nicht einspielen lässt, steht mit Grund
  im Log und im Ergebnis; ein nicht lesbarer Ordner ist ein Fehler, kein „keine Beispiele“. Der
  Server startet in jedem Fall.
- `POST /api/pob/import` (F-06, contracts 0.50.0, `PobCalc.importCode`) nimmt einen eingefügten Path-of-Building-Code (`{ code }`, höchstens `POB_IMPORT_MAX_CODE_CHARS`), lädt ihn in PoB (`build.load`, Format `code`) und rechnet ihn für die Calc-Profile der App (`calcProfiles`). Antwort `PobImportView`: je Profil das `CalcResult` oder ein Fehler mit Grund, nie Nullen; dazu `loadWarnings` von PoB und die Spieldaten der Engine. Kann PoB den Code nicht laden, antwortet die Route 400 mit PoBs Grund; ohne PoB-Engine (calc-fake, Nur-Katalog) 409 `calc_unavailable`. Das Handle wird auch bei Fehlern freigegeben.
- `POST /api/pob/upgrades` und `GET /api/pob/upgrades/:jobId` (F-18, contracts 0.51.0, `review/`): Upgrade-Pfade eines eingefügten Codes. Weil das Messen Minuten dauert, startet POST einen Job (202, `PobUpgradeJob`), GET liefert Phase und Fortschritt, am Ende `PobUpgradeView` oder den Fehler (Code nicht ladbar: `invalid_request` mit PoBs Grund). Ein neuer Review bricht den laufenden vor dessen nächster PoB-Anfrage ab (`cancelled`); die letzten vier Jobs bleiben abrufbar. Ablauf (`reviewUpgrades`): Marktpreise aller Uniques (`economy.price`, je 200); Kandidaten sind Uniques, deren Basis laut Release in einen Gear-Slot passt (ohne Swap- und optionale Slots), mit Marktpreis; Uniques mit Varianten nur als die Variante mit PoBs Label `currentVariantName`. Nach `build.load` liest `review/equipped.ts` aus dem XML des Builds (`build.export`), welche Basis-Klasse in den Waffen-Slots steckt: Waffen-Kandidaten nur dieser Art, leere Waffen-Slots werden nicht geprüft. Sieben je Slot in Stücken von `screenChunk` mit `calc.itemPower` (Zahlen nie gezeigt), dann die besten `maxMeasured` (reihum je Slot) voll messen (`setItem` + `calc.stats`), Pfad aus bepreisten sauberen Upgrades bzw. Schwächen-Fixes, je Slot eins, kumulativ angewendet und je Schritt voll gerechnet; was nach früheren Schritten nicht mehr hilft oder eine Schwäche öffnet, steht in `skipped`. Alles, was nicht gemessen wurde, zählt `notChecked` mit Code. Einstellungen in `config/review/upgrades.json` (`--review-config`); ohne Datei antwortet die Route 409 mit Grund. Gemessen (30.11.2026, PoB 0.23.1, Release r19, Spieler-Build mit 23 Items, 3 Worker): rund 300 Kandidaten in rund 5 Minuten. Handles werden auch bei Fehlern und Abbruch freigegeben.
- `POST /api/pob/item-check` (F-29, contracts 0.57.0, `review/item-check.ts`): ein im Spiel mit Strg+C kopiertes Item gegen einen eingefügten Build. Antwort direkt (`PobItemCheckView`), weil es nur wenige PoB-Rechnungen sind. `readItem` liest Name und Basis aus dem ersten Block des Spiel-Textes und sucht die Basis im Katalog (unbekannt oder kein Item: `invalid_request` mit Grund); `slotsFor` nennt die Slots des Release, in die sie passt (Ringe: beide). Je Slot liest `calc.itemPower` das Item (liefert die Zeilen, die PoB nicht rechnet), danach `setItem` + `calc.stats` voll: Deltas, gewichteter Gewinn, behobene und geöffnete Schwächen wie beim Review (gleiche Config). Ein Slot, den PoB nicht rechnen kann, bleibt mit Grund (`failed`) in der Liste. Ohne PoB oder Review-Config antwortet die Route 409.
- `POST /api/tree-editor/calc` (F-06, contracts 0.61.0, `calc/tree-editor.ts`): der freie Tree-Editor. Lädt den eingefügten PoB-Code einmal (`build.load`, `build.describeTree`) und hält die letzten vier Builds und Trees vor; der gewünschte Tree wird als Patch aus `diffBuildState` angelegt und danach mit `build.describeTree` gegen das Gewünschte geprüft. Gibt PoB Warnungen oder hält es einen anderen Tree, antwortet die Route 400 (`invalid_request` mit PoBs Grund), nie mit Zahlen eines anderen Trees. `calc.stats` liefert die Werte, mit `power: true` zusätzlich `calc.treePower` (PoBs Power-Report, ~5 s); Metriken, die der Build nicht meldet, stehen in `missingMetrics`. Die Profile sind dieselben wie beim Import. Ohne PoB 409.
- Kommentare an Guides aus Dateien (contracts 0.58.0, `guides/comments.ts` `buildNotesView`, Tabelle `guide_notes`): Beispiel- und importierte Guides haben keinen Lauf, in dem Claude einen Abschnitt neu schreiben könnte (`openForComment` braucht die Ergebnisse aller Stufen). `GET/POST /api/guides/:id/comments` liefern dort die Abschnitte des Guide-Dokuments und die Kommentare als Notizen (`status: note`, nur lokal gespeichert); `DELETE /api/guides/:id/comments/:commentId` löscht eine Notiz. Guides von Läufen verhalten sich wie bisher; ein unbekannter Guide ist 404.
- **Guides aus Dateien sind für Claude bearbeitbar (6.12.2026)**: Beispiel- und importierte Guides haben keinen Pipeline-Lauf, bekommen aber beim ersten Öffnen der Kommentare (`GET/POST /api/guides/:id/comments`) oder beim ersten Bearbeiten von Hand (`POST /api/guides/:id/edits`) einen eigenen Lauf der Pipeline `guide-revise` (`ForgeEngine.adoptGuide`, `packages/agents/src/pipeline-revise.ts`). Der Lauf startet fertig und hält den Guide wie die Datei ihn hat; die Datei-Kopie (`imported_guides`) wird nie angefasst und bleibt das Original (`RunStore.findFileGuide`). Ein Kommentar öffnet eine Runde (`S5.revise-round`: Guide zu Rundenbeginn plus kommentierte Teile); Claude schreibt jeden kommentierten Teil mit der Aufgabe und den Prüfungen der Pipeline neu (Detailteile über `detailTask`, die sechs Abschnitte über eine Variante von `sectionTask`), danach setzt der Server die neuen Texte in den Guide ein (`applyRound`, Zeile in `metadata.handEdits`) und veröffentlicht ihn als nächste Revision. Der Guide vorher bleibt als Version (Version 0 = Datei), Wiederherstellen geht über `versions/restore`. Prosa-Teile: Abschnitte (`S9.summary` … `S9.faq`), Stufentexte, Gear-Stufen, Gear-Slots, Crafting-Pläne (`revise/parts.ts`). Pläne, Messungen und Entscheidungen (Gems, Gear, Baum) bleiben unangetastet; dafür gibt es „Edit by hand“ mit PoB. Stromaufwärts wird nichts neu gerechnet. Beim Neuladen der Beispiel-Guides (`resetEdited`) wird die Datei-Fassung wieder aufgesetzt, die geänderte bleibt als Version; der Start-Import lässt geänderte Guides in Ruhe (Vergleich mit der Datei-Kopie). Weicht der Guide eines solchen Laufs beim Start von der Datei-Kopie ab (App-Update mit neuer Fassung), wechselt der Lauf auf die Datei-Fassung, wenn er seit der Übernahme unverändert ist: keine veröffentlichte Version seitdem oder genau die gerade ersetzte alte Datei-Kopie (`followNewFileCopies`, `adoptedRunOf`, über `resetToFileGuide`; die alte bleibt als Version). Von Claude oder von Hand geänderte Guides bleiben; ein offener, noch nicht abgearbeiteter Kommentar hält den Guide bis zum nächsten Start nach seiner Erledigung. Fehler beim Lesen oder Wechseln werden geloggt und halten den Start nicht auf. Vorher blieb jedes kommentierte Beispiel auf dem alten Stand stehen. Notizen früherer Versionen bleiben als `status: note` sichtbar.
- `POST /api/guides/examples/reload` (contracts 0.59.0, `guides/example-reload.ts`): spielt die Beispiel-Guides neu ein. `installed` liest den Ordner `exampleGuidesDir`, `github` fragt nur auf diesen Knopfdruck die GitHub-API (`/repos/<repo>/contents/<path>?ref=`, Listing als JSON, jede Datei als `application/vnd.github.raw+json`, Zeitlimit und Dateigröße aus `config/desktop/desktop.json` `dataSync.exampleGuides`). Jede Datei wird gegen `GuideFile` geprüft; ein Guide, dessen gespeicherte Kopie abweicht, wird ersetzt (eigene Läufe nie). Mit `clearNotes` fallen die Notizen der neu eingespielten Guides weg. Netzfehler und HTTP-Fehler sind Fehler mit Grund, nie „nichts zu tun“.
- Versionen und Wiederherstellen (contracts 0.60.0, `guides/comments.ts` `buildVersionsView`, `ForgeEngine.restoreRevision`, Tabelle `run_snapshots`): Beim Öffnen eines fertigen Laufs für einen Kommentar hängt die Engine den fertigen Guide an `revisions` und legt die gesamten `results` des Laufs als Schnappschuss ab (`config/forge/forge.json` `restorableRevisions`: nur die neuesten N bleiben wiederherstellbar, ältere bleiben lesbar). `GET /api/guides/:id/versions` listet die Versionen (neueste zuerst, mit dem, was sie ersetzt hat); `POST /api/guides/:id/versions/restore` {revision} holt eine zurück: Der Guide von jetzt wird selbst zur Revision (mit Schnappschuss), die Ergebnisse des Laufs werden durch die des Schnappschusses ersetzt, die Revisionsnummer zählt weiter, nichts geht verloren. Nur bei fertigem Lauf; Kommentare davor zeigen `reverted`. Läufe von vor dieser Version haben keine Schnappschüsse (lesbar, nicht wiederherstellbar). Guides aus Dateien haben keine Versionen.
- `GET /api/catalog/search?q=&kind=&limit=` und `GET /api/catalog/:kind/:id` sind der Katalog-Browser der App (F-05, contracts 0.49.0, `src/guides/catalog-browse.ts`). Die Suche liest Namen und Textzeilen (Modifikatoren, Passive-Texte, Gem-Beschreibungen) der Einträge der Arten mit Karte, sortiert nach Name und bei Text nach Treffergüte (genauer Name, Namensanfang, Namensteil, Text); `label` ist der Name oder bei Einträgen ohne Namen (Modifikatoren) die erste Textzeile, fehlt beides, bleibt es leer, nie die Id. `kinds` zählt je Art (nur Arten, die das Release hat), `truncated` sagt, dass mehr Einträge passen als `limit` (Standard 50, höchstens 100). Der Eintrag ist die `GuideEntityCard` wie die Hover-Karten im Guide (Gems in ihrer ersten Stufe, ohne Guide-Bezug) plus die Karten, auf die sie zeigt (`linked`, die Knoten einer Ascendancy). Unbekannte Art oder Id: 400 bzw. 404; hat der Katalog den Eintrag, kann die Karte aber nicht bauen: 500 `stored_data_invalid`. Kann die Karte nur Teile nicht lesen (ein Knoten einer Ascendancy, ein Mod eines Items), wird sie ohne diese Teile gezeigt und der Server loggt eine Warnung mit den Verweisen.
- `GET /api/alternatives/:kind/:id?limit=&offset=` ist die Alternativen-Seite der App (F-27, contracts 0.67.0, `src/alternatives/alternatives-browse.ts`, Christian 5.12.2026). Arten: `uniqueItem`, `gem`, `baseItem`. Die Antwort enthält die Treffer von `alternatives.lookup` mit der Karte des Eintrags und jedes Treffers und mit lesbaren Belegen: `sharedLines` sind die eigenen Textzeilen des Treffers mit einem gemeinsamen Stat (bei Uniques nur die Zeilen der aktuellen Variante, bei Basen die Implicits; Gem-Zeilen sind im Release nicht an Stats gebunden). Dazu kommen gemeinsame Tags und Eigenschaften, die Anzahl gemeinsamer Mechaniken (die Schlüssel sind intern), gleiche Basis und Level-Abstand. Unbekannter Eintrag: 404, falsche Art oder Query: 400, ohne Alternativen-Konfiguration: 409 `alternatives_unavailable`.
- `GET /api/tree` liefert `PassiveTreeData`: alle Passive-Knoten und -Gruppen des geladenen
  Releases mit Geometrie für die Baumansicht im Fenster; Einträge, die ihr Schema verletzen,
  stehen in `skipped`.
- `GET /api/tree/icons.json` (`TreeIconAtlas`) und `GET /api/tree/icons.png`: die Original-Symbole
  aller Knoten (auch kleine Passives und Attribute) und ihre Rahmen je Zustand (nicht zugewiesen,
  zuweisbar, zugewiesen), so wie Path of Building sie zeichnet. Der Server baut den Atlas beim ersten
  Aufruf aus den Baumdaten von Path of Building (`TreeData/<neueste Version>/tree.json`, Symbole aus
  `skills_*_BC1.dds.zst` mit runder Maske, Rahmen aus `group-background_*.dds.zst` (BC7, eigener
  Dekoder nach Pillow, CC0) mit ihrer eigenen Transparenz; ein PNG) und hält ihn im Speicher. Welcher
  Knoten welchen Rahmen bekommt, folgt PoB: Rahmen je Knotentyp aus `nodeOverlay`, eigene Rahmen der
  Ascendancy-Knoten, fester Rahmen `AscendancyMiddle` am Ascendancy-Start, keiner an Klassenstarts.
  Im Repository liegen keine Grafiken; der Installer liefert nur die Tree-Grafiken der neuesten
  Baumversion mit (ADR-0009). Grafiken © Grinding Gear Games. Ohne PoB-Ordner 404 (`no_icons`), bei einem
  Fehler beim Bauen 503 (`icons_unavailable`) mit Eintrag im Log; das Fenster zeigt dann einen
  Hinweis und den Baum mit einfachen Formen. Knoten ohne Symbol im Sheet (z. B. Meisterschaften)
  stehen in `missing`; Rahmen, die kein Sheet enthält, stehen als Warnung im Log, ihre Knoten
  bleiben ohne Rahmen.
- `GET /api/tree/backdrop.json` (`TreeBackdrop`) und `GET /api/tree/backdrop.png`: was PoB hinter
  und zwischen den Knoten zeichnet, aus derselben Baumversion: Hintergrundkachel (`Background2`),
  Ring der Baummitte und sein leuchtender Teil (`BGTree`, `BGTreeActive`), Porträt-Platz der Klasse,
  Effekt-Grafiken unter Notables und Gruppenmitten (`activeEffectImage`), Aussehen der Verbindungen
  je Knoten (`connectionArt`) und die Plätze der Ascendancy-Porträts. Aus den Sheets
  (`dds.ts`: DX10-Texturarrays BC1/BC7 mit Mip-Stufen) wird je Bild die Mip-Stufe gelesen, die zur
  Zeichengröße passt. `GET /api/tree/backdrop/connector/:look/:state.png` liefert die
  Verbindungsbilder (`<Aussehen>_orbit_<Zustand>0.png`, Zustände `normal`, `intermediate`,
  `active`) unverändert, `GET /api/tree/backdrop/ascendancy/:id.png` das Porträt einer Ascendancy
  (Katalog-ID, URL-kodiert): Der Server liest dafür gestreamt nur die eine Scheibe aus dem großen
  Porträt-Sheet und hält sie im Speicher. Unbekannte Aussehen, Zustände oder Ascendancies: 404.
  Ohne PoB-Ordner 404 (`no_backdrop`), bei einem Fehler 503 (`backdrop_unavailable`) mit Log;
  fehlende Verbindungsbilder stehen in `missing` und als Warnung im Log, fehlt das Standard- oder
  Ascendancy-Aussehen, scheitert der Aufbau.
- Baumgrafik ab PoB 0.25 (der 1.0-Baum, `TreeData/1_0`): `tree.lua` statt `tree.json` und WebP-
  Sheets (`skills.webp`, `frame.webp`, `group-background.webp`, `background-<Klasse>.webp`,
  `mastery-effect-active.webp`) mit Rechtecken (`spriteCoords`) statt DDS-Scheiben. `tree-data.ts`
  liest beide Formate in dieselbe Form (`lua-table.ts` liest die Lua-Tabelle, ohne Lua
  auszuführen), `openSheet` liefert Bilder aus DDS- oder WebP-Sheets. Den WebP-Dekoder (libwebp als
  WebAssembly, `@jsquash/webp`, Apache-2.0) bringt `src/tree-icons/webp-wasm.ts` als Base64 mit,
  damit er auch im gebündelten Desktop-Main ohne Dateisuche läuft; neu erzeugen mit
  `node apps/server/scripts/gen-webp-wasm.mjs` (ein Test prüft, dass er zur installierten Version passt).
  `findTreeDataDir` nimmt die neueste Version mit `tree.json` oder mit `tree.lua` samt WebP-Sheets.
- `GET /api/guides/:guideId/build-file` liefert den Guide als `.build`-Datei des Build Planners
  (F-12): `{ file, omitted }`. Die Spiel-IDs und Namen kommen aus dem geladenen Release
  (`src/export/build-file-resolvers.ts`: Knoten-`gameId`, Slot-`gameId`, Unique-, Ascendancy-
  und Raritätsnamen); was das Release nicht kennt, steht in `omitted`, nie erfunden. Ein Guide
  eines anderen Releases wird abgelehnt (400, erst neu prüfen), ein unbekannter ist 404. Ist der
  gespeicherte Guide selbst kaputt (verletzt den Vertrag, Stufen nicht in Level-Reihenfolge, keine
  Stufe), antwortet die Route 500 `stored_data_invalid` mit „cannot be exported" bzw. „is not a
  valid guide" in der Meldung (siehe Fehlercodes der Export-Routen unten). Offene Annahme: Der Ascendancy-Name im Export ist die Katalog-ID (PoBs `internalId`, z. B. `Druid1`); ob das die Schreibweise des Spiels ist, steht noch nicht fest (docs/data-model.md).
- `GET /api/guides/:guideId/markdown` liefert den Guide als Markdown (F-12,
  `guideToMarkdown` aus `@astrolabe/exporters`): `text/markdown; charset=utf-8` mit
  `Content-Disposition: attachment; filename="<Ascendancy-Hauptskill>.md"` (Name wie beim
  `.build`-Export, nur `A-Z a-z 0-9 _ -`, sonst `guide.md`). Namen kommen aus dem geladenen
  Release (`refName`, Mods mit ihrem Text), Zahlen aus den gespeicherten PoB-Ergebnissen der
  `calcId`s des Guides (`src/export/markdown-resolvers.ts`, dieselbe Ladefunktion wie
  `/view`). Kann eine Referenz nicht aufgelöst werden (Entität unbekannt, Ergebnis fehlt oder
  verletzt den Vertrag, Stat fehlt), antwortet die Route 500 `stored_data_invalid` mit allen
  fehlenden Referenzen in der Meldung, nie mit Lücke oder `0`. Anderes Release 400 (erst neu
  prüfen), unbekannter Guide 404.
- Fehlercodes der Export-Routen (`/build-file`, `/markdown`, `/stages/:stageKey/pob-code`):
  Client-Fehler bleiben 4xx – unbekannter Guide 404 `unknown_run` (auch ein Lauf, der noch keinen
  Guide veröffentlicht hat), ungültige Parameter 400 `invalid_request`, Guide eines anderen
  Releases 400 `invalid_request` (erst neu prüfen), ohne Run-Store 400. Kaputte oder nicht
  zusammenpassende Daten, die der Server selbst gespeichert hat (gespeicherter Guide verletzt den
  Vertrag, Exporter lehnt ihn ab, gespeichertes PoB-Ergebnis fehlt/ist ungültig, Entität fehlt im
  Release des Guides), sind 500 `stored_data_invalid` (`storedDataError` in
  `src/engine/errors.ts`): Meldung auf 2000 Zeichen gekürzt, Ursache mit `cause` im Log.
- `GET /api/guides/:guideId/stages/:stageKey/pob-code?profile=<calc-profil>` liefert eine
  Guide-Stufe als Path-of-Building-Code (F-12): `{ guideId, stageKey, label, pobVersion,
  calcProfile?, code }`. PoB lädt dafür genau den `BuildState` der Stufe (`PobCalc.exportCode`:
  Basis-Build plus Patch wie beim Rechnen, dann `build.export` mit `format: "code"`). Mit
  `profile` schreibt PoB Profil und Overrides des gespeicherten Ergebnisses der Stufe für dieses
  Profil in den Config-Tab (der Hauptskill bleibt die Auswahl des Builds), sodass PoB beim Öffnen
  die Zahlen des Guides zeigt. Danach rechnet PoB denselben Build mit denselben Einstellungen;
  weicht die `calcId` vom gespeicherten Ergebnis ab (Profil, Spieldaten oder PoB geändert), 409
  mit Hinweis auf Neuprüfung statt eines Codes mit anderen Zahlen. Fehlt das Ergebnis 404, ist es
  fehlgeschlagen oder nicht mehr gespeichert 409. Ohne `profile`
  der Build wie gespeichert. Der Code enthält ggf. die Mess-Platzhalterwaffe. Ohne PoB
  (calc-fake, Nur-Katalog) oder wenn PoB den Patch nicht wie geplant anwendet: 409
  `calc_unavailable` mit Grund, nie ein leerer Code. Anderes Release 400, unbekannter Guide oder
  unbekannte Stufe 404.
- `GET /api/guides/patch-status` liefert `{ enabled, releaseId, running, error?, guides }`
  (`enabled: false` ohne `--releases-dir`: dann wurde nichts geprüft).
  `POST /api/guides/patch-status/refresh` prüft alle Guides erneut (202; läuft schon
  eine Prüfung, ändert sich nichts).
- Beim Start werden Guides mit vorhandenem Ergebnis für dieses Release nicht erneut
  geprüft, Guides mit einem Fehler schon. Beim Beenden stoppt der Server die Prüfung
  nach dem laufenden Guide, bevor er die Datenbank schließt.
- Die Antwortform ist `GuidePatchStatusView` aus `@astrolabe/contracts` (0.16.0). Eine gespeicherte Zeile, die nicht zum Vertrag passt, erscheint als `internal`-Fehler dieses Guides.

### Neu messen nach einem PoB-Update (contracts 0.34.0)

Wurde ein Guide mit einer anderen Path-of-Building-Version gemessen
(`GuideMetadata.pobVersion`, `v` am Anfang zählt nicht) als die, mit der die App
jetzt rechnet, rechnet der Sweep jede gespeicherte Stufen-Messung neu
(`createGuideRemeasure` in `src/tools/guide-remeasure.ts`): derselbe `BuildState`,
dasselbe Calc-Profil und die Overrides des gespeicherten Ergebnisses. Das gilt auch,
wenn das Daten-Release gleich blieb und nur PoB wechselte; dann gibt es keine
Katalog-Prüfung (`GuidePatchCheck.outcome` fehlt). Verglichen werden die Stats aus
`config/calc/remeasure.json` (`compareStats`); ein Stat gilt als verschoben, wenn
`|neu - alt| > max(absolute, relative * |alt|)`, oder wenn ihn nur eines der beiden
Ergebnisse meldet. Das Ergebnis steht als `GuidePatchCheck.remeasure` neben der
Katalog-Prüfung (`GuideRemeasure`, Urteil `current`/`outdated`/`failed`, je Stufe und
Profil `unchanged`/`moved` mit den verschobenen Stats/`failed` mit Code). Werte stehen
nicht im Befund, nur `beforeCalcId` und `afterCalcId`; die neuen Ergebnisse speichert
`PersistedCalc`. Die Seite „Plan with Claude" zeigt das Urteil und je Stufe die
verschobenen Stats oder den Fehler.

- Ohne Vergleich kein „unverändert": Fehlt das gespeicherte Ergebnis
  (`stored_result_missing`) oder ist es nicht lesbar (`calc_failed`), war die Stufe
  schon nicht gemessen (`no_stored_result`), nennt das gespeicherte Ergebnis eine
  andere PoB-Version als der Guide (`stored_version_mismatch`), scheitert die neue
  Rechnung (Code der Engine), rechnet die Engine mit einer anderen Version
  (`engine_version_mismatch`), meldet keines der beiden Ergebnisse einen der
  verglichenen Stats (`no_comparable_stats`, z. B. Tippfehler oder von PoB
  umbenannt) oder ist ein Wert nicht endlich (`non_finite_stat`), ist die Stufe
  `failed` und der Guide `failed`, nie `current`. Jeder Stufen-Fehler steht mit
  Guide, Stufe, Profil und Code im Log (`warn`).
- Geht es gar nicht, steht ein Fehler da: `calc_unavailable` im Nur-Katalog-Modus
  (Ziel ist dann die PoB-Version des Daten-Release), `guide_invalid`,
  `guide_not_found`, `no_measurements`; Unerwartetes als `internal` (Details im Log).
  Der Fehler nennt den Versuch (`pobVersion`, `settingsVersion`, `guideRevision`).
- Wiederholt wird eine Neu-Messung nur, wenn sich PoB-Version, Guide-Revision oder
  `version` der Settings geändert haben, auch nach Fehler oder Urteil `failed`
  (sonst liefe sie bei jedem Start erneut); `POST /api/guides/patch-status/refresh`
  erzwingt sie. Eine ältere Zeile ohne Neu-Messung wird nachgeholt, die
  Katalog-Prüfung bleibt dabei stehen. Umgekehrt bleibt eine gespeicherte
  Neu-Messung erhalten, wenn nur die Katalog-Prüfung wiederholt wird.
- Eine Neu-Messung gilt für die Revision, die sie gemessen hat (`guideRevision`).
  Ist die neueste Revision des Guides schon mit der aktuellen PoB-Version gemessen
  (Rebuild, Kommentar-Neubau), zeigt `GET /api/guides/patch-status` das alte Urteil
  oder den alten Fehler nicht mehr, und der nächste Sweep löscht es: die Spalte
  `remeasure` wird `NULL` (`checked_at` der Katalog-Prüfung bleibt), ohne
  Katalog-Prüfung oder wenn der Guide jetzt mit dem aktuellen Daten-Release gebaut
  ist, verschwindet die ganze Zeile (`RunStore.deletePatchCheck`); die Ansicht blendet
  dann ebenfalls die ganze Zeile aus. Ist die neuere Revision noch mit der alten
  Version gemessen, misst der nächste Sweep sie neu; bis dahin steht das Urteil der
  älteren Revision mit ihrer `guideRevision` da.
- Ein beschädigter gespeicherter Guide (der Store wirft beim Lesen) steht mit
  `guideId` und Ursache im Log (`error`) und gilt als nicht lesbar: Die Ansicht zeigt
  das Gespeicherte unverändert weiter, der Sweep bricht nicht ab, sondern prüft
  diesen Guide und hält den Fehler als Ergebnis fest (in der Regel `internal`); die
  übrigen Guides werden normal geprüft.
- Beim Beenden endet die Neu-Messung nach der laufenden Stufe; gespeichert wird dann nichts.
- Mit calc-fake wird nie neu gemessen (keine PoB-Version). Der Guide selbst bleibt
  unverändert (keine neue Revision).
- Die Spalte `patch_checks.remeasure` legt der Store bei alten Datenbanken an (auch
  wenn zwei Starts es gleichzeitig versuchen). Eine fehlende Katalog-Prüfung steht als
  JSON `null` in `outcome`.
- Aktiv mit `--releases-dir` und `--remeasure-config` (Standard
  `config/calc/remeasure.json`); in `startServer` über `remeasureConfigPath`.
  Die Desktop-App reicht den Pfad noch nicht durch (eigenes Paket, offen).

## Abschnitts-Kommentare (F-07)

`GET/POST /api/guides/:guideId/comments` (`GuideCommentsView`, `GuideCommentRequest`). Ein Kommentar
ist die `UserIntervention` `comment` auf einen S9-Abschnitt (`S9.summary`, `S9.stage-…` usw.):
Die Engine öffnet den fertigen Lauf wieder, legt den Guide als frühere Revision ab
(`RunRecord.revisions`), verwirft nur das Ergebnis des Abschnitts samt S10/S11 und gibt den
Kommentar samt altem Text (`previous`) nur der Aufgabe dieses Abschnitts. Claude schreibt ihn neu,
Schema, Katalog-IDs, Zahlenlinter und Rubrik prüfen wie beim ersten Mal; nach S10/S11 ist der Guide
`metadata.revision + 1` unter derselben Guide-ID. Bis dahin liefert `findGuide` die letzte
Revision. Der Status je Kommentar (`queued`/`working`/`applied`/`failed`) wird aus dem Lauf
abgeleitet. Importierte Guides haben keinen Lauf und sind nicht kommentierbar. Auch die
Crafting-Strategie (`S8.craft-<Stufe>-<Slot>`) ist kommentierbar: Die Engine verwirft sie samt
`S8.plan` (Simulator und Preise rechnen neu) und dem Plan-Text `S9.craft-…` (`commentDependents` in
`packages/agents`); `GuideSectionInfo.effect` (`rewrite`/`remeasure`/`rebuild`) sagt es der App.
Baustellen-Entscheidungen (`S5.gems`, `S6.notes`, `S7.gear-<tier>`, `S5.steer`) haben den Effekt `rebuild`:
Die Engine verwirft die Aufgabe per `dropFrom` samt allem Nachfolgenden (PoB misst alles ab dieser
Stufe neu, Crafting, Texte und Kosten entstehen über die normale Schleife neu). Der Kommentar geht
nur an die Aufgabe des Abschnitts. `GET /api/guides/:id/view?revision=n` liefert eine frühere
Fassung; die App rechnet daraus den Vorher-Nachher-Vergleich aus den gespeicherten PoB-Ergebnissen.

Kommentar auf den Passive Tree (`S5.steer`): Den Tree wählt der Optimierer, nicht Claude. Der
Abschnitt existiert, sobald `S5.tree` da ist; der Kommentar verwirft `S5.tree` und alles danach.
Die Pipeline fügt dann die Claude-Aufgabe `S5.steer` ein (Kommentare als `playerComments` im
Kontext, bleiben auch nach neuer Gem-Wahl erhalten), die ihn in Knoten-Vorgaben übersetzt
(`requiredNodeIds`, `forbiddenNodeIds`, `priorityNodeIds`, nur Hauptbaum, Katalog-Gate G1). Der
Baum-Job hält sich daran (`TargetRequest.steer`), PoB misst neu; die Begründung kommt in
`TargetBuild.rationale`.

## Synergie-Lookup (F-26, ADR-0008)

- **Mechanik-Index**: Beim Start liest der Server den Index, den das Manifest unter
  `indexes` (`kind: "mechanics"`) nennt, prüft SHA-256, Vertrag (`MechanicsIndex`),
  Daten-Release, PoB-Version, Anzahl und dass jede Entität im Katalog existiert, auch die, die
  `keystone`-/`skill`-Facetten nennen (G1). Zeilennummern sind PoBs eigene Zeilen und werden per
  Text zugeordnet, deshalb hier nicht gegen den Katalog gezählt.
  Ergebnis ist ein Zustand: `loaded` oder `unavailable` mit Grund `missing` (Release ohne Index)
  bzw. `invalid` (mit Meldung). Ein unbrauchbarer Index stoppt den Server nicht, wird aber nie
  teilweise oder als leere Liste benutzt. `/api/health` zeigt ihn unter `synergy`
  (`status`, `reason`/`message` oder `entities`/`keys`, dazu `candidates` und `notes`:
  `complete`, `partial` mit Lücken oder `failed` mit Meldung, wenn Notizen früherer Releases
  nicht übernommen werden konnten).
- **MCP-Tool `synergy_lookup`** (`SynergyTools["synergy.lookup"]`, nur lesend): prüft Refs gegen
  den Katalog und Schlüssel gegen den Index, holt Kandidaten über den Port
  `SynergyCandidateSource` (`src/ports/synergy.ts`, gefüllt von `packages/synergy`, Option
  `synergySource`), prüft deren Antwort gegen den Vertrag, filtert `relations`/
  `includeUncalibrated`/`measuredOnly`, blättert mit `offset`/`limit` und setzt `nextOffset`. Zusätzlich G1 an der
  Grenze: Jedes Mitglied steht im Katalog und (bei Index-Kandidaten) mit den genannten Zeilen im Index, jeder Schlüssel
  im Index, jede `noteId` unter den Notizen des Release; sonst ist das ein Fehler, kein Filter. Mit `runId` bekommt die
  Quelle den Zielbuild aus `S5.target`, und die Antwort enthält die Messungen dieses Laufs.
  Ohne Index nennt die Antwort `index: { status: "missing", reason }` und liefert die Notizen,
  aber keine Kandidaten. Mit Index, aber ohne Kandidatenquelle antwortet das Tool mit
  `synergy_unavailable`, weil eine leere Liste wie „nichts gefunden" aussähe.
- **Notizen und Messungen** (`SynergyStore`, gleiche SQLite-Datei): `synergy_notes` je
  Daten-Release, `synergy_measurements` je Lauf, Kandidat und Calc-Profil.
  `SynergyService.addNote` speichert nur Notizen des geladenen Release, deren Entitäten im
  Katalog und Schlüssel im Index stehen, deren Text keine Ziffern, keine Calc-Referenzen und
  keine Guide-Zitate hat, deren `entity`-Segmente im Katalog stehen und deren Quelle auf einen
  Host aus `config/agents/research.json` zeigt (`hostAllowed` aus `packages/agents`).
- **Übernahme in neue Releases**: Beim Start werden Notizen früherer Releases entlang der
  `CatalogDiff`-Kette übernommen (über `releasesDir` auch über übersprungene Releases). Ist eine
  Entität entfernt, geändert oder fehlt im Katalog, wird die Notiz `stale` mit `staleReason`;
  eine schon veraltete Notiz bleibt veraltet, bis sie neu gemessen ist. Fehlt ein Diff, gilt das
  nie als „unverändert": Die Notizen bleiben im alten Release, Log und Status nennen die Lücke.
  Der Ordner eines Vorgängers muss das Release enthalten, das sein Name nennt, und jeder Diff muss
  die beiden Releases verbinden.
- **Alternativen (F-27)**: Mit `alternativesConfigPath` (`--alternatives-config`, Standard `config/alternatives/similarity.json`) gibt es das Werkzeug `alternatives_lookup` (packages/alternatives); es liest den Katalog und, falls geladen, den Mechanik-Index.
- **Kandidatenquelle**: Mit `synergyConfigPath` (`--synergy-config`, Standard
  `config/synergy/candidates.json`) baut der Server die Quelle aus `packages/synergy`. Passen mehr
  Kandidaten als `maxCandidates`, antwortet das Tool mit `invalid_request` und der Bitte, den
  Filter einzuschränken. Andere Fehler der Quelle bleiben interne Fehler.
- **Item-Power für S7** (`ItemPowerPort` aus `packages/agents`, `src/calc/item-power.ts`):
  `ItemPowerService` rendert die Kandidaten-Items mit dem Item-Renderer, lädt den Build einmal
  (`PobCalc.withBuild`) und misst alle Kandidaten eines Slots mit `measureItemPower`
  (`packages/calc-client`). Mit calc-fake antwortet `ItemPowerFake` (Fantasiewerte `fake.*`),
  im Katalog-Modus fehlt der Port (die Liste ist dann `unavailable`). Die Overrides des
  Spielers gehen wie bei `calculate` mit (`ForgeEngine.buildContext`). Ein Renderfehler oder
  eine unpassende Antwort wirft; S7 meldet das je Slot als `item_power_failed`, nie als 0.
- **Synergie-Messung in S7** (`SynergyPort` aus `packages/agents`): Mit
  `synergyDiscoveryConfigPath` (`--synergy-discovery-config`, Standard
  `config/synergy/discovery.json`, vor jedem Schreiben gelesen) bekommt der Lauf den Port. Urteile
  nennen die Datei als `config/synergy/<Dateiname>`, nie den Installationspfad.
  `SynergyService.candidatesFor` liefert die Kandidaten zu den Entitäten des Zielbuilds ohne
  reine Hinweise (`pobSupport: none`, auch wenn die Quelle sie liefert), oder `unavailable` mit Grund ohne Index bzw. Quelle.
  `SynergyStore.replaceMeasurements` ersetzt die Messungen des Laufs in einer Transaktion; doppelte Messungen
  (Kandidat und Profil) sind ein Fehler. Nach
  einem Redo von S5 zeigt `synergy_lookup` bis zur nächsten S7-Messung noch die alten Messungen.
- Offen: ein Weg für Claude, Notizen einzureichen (Vertrag hat bisher nur `synergy.lookup`), ein
  Feld in `SynergyLookupOutput` für unvollständige Notizen (heute nur im Status),
  `satisfiedKeys` aus dem Build, Anbindung im Desktop (`apps/desktop`).

- `POST /api/guides/:guideId/edits` (contracts 0.65.0, `guides/guide-edit.ts`): Guide von Hand anpassen (F-17), ohne Claude-Lauf. Nur für einen Guide, den diese App gemacht hat, nur wenn der Lauf fertig ist und PoB rechnet (sonst 409 `calc_unavailable`). `editGuide` tauscht ein Gem (Stufe) oder ein Unique (Gear-Zeile) und lässt PoB neu rechnen, was davon abhängt: die Ergebnisse der geänderten Stufe in allen ihren Profilen; bei geändertem Gear die Messung des Tiers (S5-Target mit den Items des Tiers wie in S7; fehlt das Target, die Endgame-Stufe, mit Hinweis); ändert sich ein Gem der Endgame-Stufe, die Messung aller Tiers. Misslingt eine Rechnung, wird nichts gespeichert und die Meldung von PoB gezeigt. Abgeleitetes, das PoB nicht neu rechnet, wird ehrlich markiert statt geschätzt (Gain per Cost aller Zeilen eines geänderten Tiers `uncalibrated`, „What to improve next“ des Tiers und des nächsthöheren `unavailable`; Informations-Profile wie uber werden wie in S7 bei Fehlschlag als `failed` übernommen; Preis nur aus frischem Preisbuch der Liga des Guides): Kosten des neuen Items per Preislookup (sonst `uncalibrated` mit Grund), Gain per Cost der Zeile `uncalibrated`, „What to improve next“ des Tiers `unavailable`, Slot-Text entfernt, Texte der Stufe bleiben (Hinweis in `notes`). `ForgeEngine.applyHandEdit` legt den bisherigen Guide als Version ab (Ergebnisse wie bei `restoreRevision`, also wiederherstellbar) und trägt die Änderung über `patchRunResult` in `S6.stages`, `S6.plan`, `S7.plan` und `S7.gear-<tier>` ein, damit ein späterer Kommentar nicht auf dem alten Stand neu aufsetzt. Ein Gem muss dieselbe Art haben wie das ersetzte, seine Stufe wird in den Bereich des neuen Gems gezogen; der Guide muss zum geladenen Daten-Release passen. Das Validierungsprotokoll wird nicht wiederholt (Hinweis in `notes`), Slot-Klasse, Zweihand-Abhängigkeiten und die Gate-Schwellen prüft die Änderung nicht. Grenze: Die Texte aus S9 (Stufen, Slots) bleiben, wie sie sind; ein Kommentar schreibt den betroffenen Abschnitt auf Basis der geänderten Ergebnisse neu.

- `POST /api/respec-plan` und `GET /api/respec-plan/:jobId` (contracts 0.64.0, `calc/respec-plan.ts`): der Umbau-Plan (F-18), ohne KI. `planRespecOnPob` (`review/respec-plan.ts`) lädt den Charakter und den Build der Guide-Stufe, prüft Klasse (und Ascendancy, falls beide eine haben), baut den Hauptbaum der Klasse als `TreeGraph` und lässt `planRespec` (`review/respec-steps.ts`, reine Logik) die Schritte ordnen: Jeder Schritt nimmt eine zusammenhängende Gruppe Passives des Ziel-Baums und gibt so viele auf, wie er bezahlen muss (ungenutzte Punkte zuerst); der Baum bleibt nach jedem Schritt mit dem Klassenstart verbunden, Passives, an denen andere hängen, gehen erst, wenn der Ersatz steht. Welcher Schritt als Nächster kommt, entscheidet PoB: alle jetzt möglichen Schritte werden mit `calc.evalBatch` gemessen (Wert = gewichtete Summe aus `config/review/upgrades.json`, relativ zum eingefügten Build), der beste gewinnt; danach rechnet PoB den Baum jedes behaltenen Schritts voll (`calc.stats`). Nicht planbar wird als `remaining` mit Grund gemeldet (zu wenige Punkte, kein verbundener Weg, Schrittgrenze `respecMaxSteps`). `RespecPlanJobs` (`review/respec-jobs.ts`) wie `UpgradeReviewJobs`: ein neuer Plan bricht den laufenden ab. Ohne PoB oder ohne Review-Config 409.
