# @astrolabe/contracts

Einzige maßgebliche Quelle für die Datenformen von Astrolabe (Leitprinzip
„Verträge zuerst", Skill `contract-first`). Zod-Schemas, daraus abgeleitete
TS-Typen (`z.infer`) und generierte JSON-Schema-Dateien unter `schemas/`.
Andere Pakete koppeln nur hierüber; Änderungen laufen als eigener Vertrags-PR.

## Inhalt (v0.3)

| Export                              | Inhalt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Konsumenten                            |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `@astrolabe/contracts/common`       | Katalog-IDs (gebrandet je Art), `DataReleaseId`, `PobVersion`, `CalcProfileId`, `CalcId`, Herkunft `Source`, `sourced()`, `measured()`, `CalcRef`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | alle                                   |
| `@astrolabe/contracts/catalog`      | `BaseItem`, `Mod`, `UniqueItem`, `Gem`, `PassiveNode` (mit `position.point` und `arcs`), `PassiveGroup`, `CharacterClass`, `Ascendancy`, `CraftingAction`, `StatTranslation`, `DataRelease`, `CatalogManifest`, `CatalogShard`, `CatalogDiff`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | data-pipeline, catalog-sdk, ui         |
| `@astrolabe/contracts/calc`         | `CalcResult`, `PatchOp`, `CalcMethods` (JSON-RPC: `meta.version`, `build.*`, `calc.*`), `parseCalcParams`, `parseCalcResult`, MCP-Werkzeug `calc.evaluate` (`CalcTools`, `CalcEvaluateOutput`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | calc, calc-client, optimizer           |
| `@astrolabe/contracts/build`        | `BuildRequest` (S0), `BuildState`, `ItemSpec`, `RichText`, Stufen-Ergebnisse `SkillProfile` (S1), `ArchetypeCandidate`/`ArchetypeEvaluation`/`ArchetypeEvaluationFailure` (S2/S3), `TargetBuild` (S5), `ProgressionPlan` (S6), `GearPlan` (S7), `CraftingPlan` (S8), `Finding` (mit `returnTo` für den gezielten Rücksprung), `ValidationReport` (S10)                                                                                                                                                                                                                                                                                                                                                     | agents, optimizer, crafting-sim, ui    |
| `@astrolabe/contracts/guide`        | `GuideDocument` mit den 11 Pflichtbausteinen des Plans, `PublishedGuide` (S11, nur mit bestandenem Prüfbericht), `PatchStatus` (F-19: Revalidierung eines Guides gegen ein neues Daten-Release; Urteil folgt aus den Befunden), `GuideTools` (`guide.revalidate`: nur IDs als Eingabe, nie Pfade), `GuidePatchStatusView` (Antwort von `GET /api/guides/patch-status`: Stand der automatischen Neuprüfung gespeicherter Guides, `enabled: false` heißt „nicht geprüft“)                                                                                                                                                                                                                                    | agents, exporters, ui                  |
| `@astrolabe/contracts/forge`        | MCP-Werkzeuge `forge.attach/next/submit/ask_user/status`, `ForgeTask`, `ForgeStep`, `UserIntervention`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | server, mcp-bridge, llm-gateway        |
| `@astrolabe/contracts/economy`      | `PriceBook`, `PriceQuote`, Werkzeug `economy.price` (liefert auch `fetchedAt`, `freshness` fresh/stale und bei stale `refreshError`; Preise als `measured`: `market`, bei Umrechnung `derived`; Items per `PricedItemRef` (Basis oder Unique))                                                                                                                                                                                                                                                                                                                                                                                                                                                             | economy, server, crafting-sim          |
| `@astrolabe/contracts/craft`        | `CraftSimRequest`/`CraftSimResult`, `CraftStrategy`, `CraftGoal`, Werkzeug `craft.simulate`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | crafting-sim, server, agents           |
| `@astrolabe/contracts/events`       | `RunEvent` (Live-Status per SSE, `seq` je Lauf), `RunTelemetry` (lokale Messung eines Laufs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | server, web                            |
| `@astrolabe/contracts/alternatives` | (seit 0.53.0, F-27) Werkzeug `alternatives.lookup`: zu Uniques, Basis-Items und Gems die Katalog-Entitäten, die sie ersetzen können (`Alternative` mit Rang `score` 0..1, Belegen `AlternativeReason`: gleiche Basis/Klasse/Art, gemeinsame Stats, Tags, Mechanik-Schlüssel, Eigenschaften, Level-Abstand). Keine Spielzahlen; ein Treffer ist ein Kandidat, kein Urteil. `mechanics` sagt, ob der Mechanik-Index einfloss                                                                                                                                                                                                                                                                                 | alternatives, server, agents           |
| `@astrolabe/contracts/synergy`      | (seit 0.31.0, ADR-0008, F-26) `SynergyCandidate` (Beziehung, Mechanik-Schlüssel, Mitglieder mit Rolle und Zeilen, `pobSupport`, Herkunft Index oder Recherche), `SynergyNote` (Recherche-Notiz ohne Zahlen, `valid`/`stale` je Daten-Release), `SynergyMeasurement` (Urteil `synergy`/`additive`/`noGain` nur mit `calcRef` von Basis und Varianten, sonst `uncalibrated`/`failed`), Werkzeug `synergy.lookup`. Im Katalog dazu `MechanicsIndex` (`catalog/mechanics.ts`: je Zeile PoB-Unterstützung und Facetten `effect`/`grants`/`requires`/`scalesWith`/`overrides`/`mentions` auf Schlüssel `<namespace>:<name>`, Vorzeichen statt Werte, `usualPolarity` je Schlüssel) und `CatalogManifest.indexes` | data-pipeline, synergy, server, agents |

Fehlende Quelldaten werden nicht erfunden: `BaseItem.dropLevel` und
`Ascendancy.pointUnlocks` sind optional; Mod-Zeilen, deren Werte sich nicht
eindeutig bestimmen lassen, stehen in `unresolved` (Grund `unmatched`,
`ambiguous`, `lossy` oder `hidden`). Support-Kompatibilität bekommt ein
eigenes Ausdrucksschema (UND/ODER über Skill-Typen).

Bekannte Lücken: Der Katalog kennt noch keine Bosse und keine
Atlas-Passives; `bossMechanics` und die Atlas-Strategie sind deshalb vorerst
`RichText` mit optionalem `EntityRef`. Kommen diese Entitäten ins Daten-Release,
wird `EntityKind` per Vertrags-PR erweitert. Der Zahlen-Linter muss neben
`text`-Segmenten auch Titel, Stufen-Labels und `forge.ask_user`-Fragen
prüfen.

Noch offen: IPC Electron-Main ⇄ Renderer, Teilen-Datei `.astrolabe.json`,
`.build`-Export (eigene Vertrags-PRs, sobald die Konsumenten feststehen).

## Zahlen in KI-Ausgaben

Alles, was die KI schreibt, ist `RichText`: Segmente `text`, `calc`
(Verweis auf eine Zahl eines PoB-Ergebnisses) und `entity` (Katalog-ID). Es
gibt kein Zahlen-Segment. Kosten, Chancen und Preise sind `measured()`;
Die erlaubte Herkunft ist je Größe eingeschränkt
(`measuredFrom`): Preise nur `market`/`derived`, Chancen und Versuche nur
`gamedata`/`derived`, Verhältnisse wie „Gewinn pro Kosten" nur `derived`.
Rechenergebnisse von Zuständen sind `CalcOutcome` (`ok` mit `calcId` oder
`failed`). Ob in `text`-Segmenten freie Zahlen stehen, prüft der Zahlen-Linter
in den Gates. Mindestanzahlen (Stufen, Varianten) kommen aus `config/`, das
Schema verlangt nur „nicht leer".

## Regeln im Schema

- **IDs statt Namen.** Katalog-IDs sind die internen Spiel-IDs aus dem
  Daten-Release, je Entitätsart gebrandet (`GemId` ist kein `ModId`).
- **Patch-agnostisch.** Spielklassifikationen (Item-Klasse,
  Mod-Generierungstyp, Gem-Art, Knotenart, Tags, Attribute) sind offene
  `ClassificationId`-Strings aus dem Daten-Release, keine Enums. Welche
  PoB-Stats es gibt, ist ein offenes `StatMap`; welche die UI zeigt, steht in
  `config/`. Crafting-Wirkungen sind deklarative Regeln (`op` + `params`),
  deren Vokabular `packages/crafting-sim` besitzt.
- **Keine Zahl ohne Herkunft.** `Source` ist `pob` (mit PoB-Version,
  Daten-Release, Calc-Profil, Rechen-ID), `gamedata`, `market` oder `derived`
  (Formel-ID, Version, Eingaben, ggf. Seed). Fehlende Werte sind über
  `measured()` ausdrücklich `uncalibrated` oder `failed`, nie `0`.
- **Vorwärtskompatibel lesen.** Katalog-Objekte verwerfen unbekannte Felder,
  damit eine ältere App ein neueres Daten-Release lesen kann. Formatbrüche
  zählen `CATALOG_SCHEMA_VERSION` bzw. `CALC_PROTOCOL_VERSION` hoch.

## Daten-Release-Layout

`manifest.json` (`CatalogManifest`) nennt das `DataRelease` und je
Entitätsart eine Datei (`CatalogShard`) mit SHA-256. Die ID hat die Form
`poe2-<spielversion>+r<revision>`; Spielversion und Revision im Objekt müssen
zur ID passen. `CatalogDiff` beschreibt Änderungen zur Vorversion mit
JSON-Pointer-Pfaden (Grundlage für F-19).

`DataRelease.maxCharacterLevel` und `passivePoints` (Hauptbaum-Punkte je Stufe ab
`fromLevel`, Waffensatz-Punkte je Akt) sind optional und fehlen, wenn die Pipeline
sie nicht lesen konnte, nie als `0`. Jeder Wert nennt seinen Ursprung (`game-data`,
`pob-data`, `pob-code`). Punkte aus Items oder Knoten gehören nicht ins Release.
`passivePoints.ascendancy` (seit 0.17.0, optional) nennt die Gesamtgrenzen für
Ascendancy- und Secondary-Ascendancy-Punkte aus PoBs Code (`Build.lua`, Ursprung
`pob-code`). PoB kennt keine Aufteilung je Akt oder Stufe, also gibt es keine; Nutzer
dürfen keine erfinden. `Ascendancy.pointUnlocks` einer Quelle hat Vorrang, `ascendancy`
ist die PoB-Obergrenze. Nach einem PoB-Update ist der Wert in der Config zu prüfen.

`GuideListView` (seit 0.18.0, `guide/list`) ist die Antwort von `GET /api/guides`: je gespeichertem Guide Release, Ascendancy- und Skill-Name (fehlt, wenn der Katalog die ID nicht kennt) und `current`, oder `{ guideId, error }` für einen nicht lesbaren.

`GuideView` (seit 0.19.0, `guide/view`) ist die Antwort von `GET /api/guides/:id/view`: der Guide mit den Anzeigenamen seiner Katalog-Entitäten (`names`, Schlüssel `<kind>:<id>`), den gespeicherten Rechenergebnissen hinter seinen Zahlen (`results`) und einer Liste dessen, was der Server nicht auflösen konnte (`unresolved`). `catalogReleaseId` und `current` sagen, ob der Guide zum geladenen Daten-Release gehört; bei `current: false` werden keine Namen aufgelöst (alle Katalog-Referenzen stehen in `unresolved`, der Guide muss revalidiert werden), die Ergebnisse tragen ihr Release selbst. Ein gespeichertes Ergebnis, das nicht mehr dem `CalcResult`-Schema entspricht, steht als `calc:<id>` in `unresolved`. Seit 0.20.0 enthält die Antwort `gear`: die Items des Gear-Plans (`GuideItemCard`: Name, Basis, Implicits und Explicits mit Text aus dem Katalog), in der Reihenfolge von `guide.gear.tiers`; ein dem Katalog unbekanntes Item ist `null` und steht in `unresolved`, eine Mod ohne Text hat kein `text`.

`GuideListItem.origin` (seit 0.23.0, `run` oder `imported`) sagt, woher ein Guide in der Liste kommt: `imported` heißt, die Zahlen sind Messungen einer anderen Installation (Guide-Datei, auch die Beispiel-Guides der App).

`GuideListView` ist seit 0.38.0 aufgeräumt: `guides` hält je Build (Ascendancy, Hauptskill und Modus `GuideListItem.mode`) nur den neuesten Guide auf dem aktuellen Daten-Release, dazu nicht lesbare Guides (nie versteckt). Alle übrigen gespeicherten Guides stehen in `archived` (`ArchivedGuide`): `superseded` (ein neuerer Guide desselben Builds ersetzt ihn, `supersededBy` nennt ihn) oder `older-data` (älteres Daten-Release, kein Guide des Builds auf dem aktuellen). Nichts wird gelöscht; ein Archiv-Guide lässt sich öffnen und exportieren. `GuideListItem.mode` ist Pflicht und `archived` hat den Default „leer“; die Liste verlangt also einen Server ab 0.38.0 (App und Server werden gemeinsam ausgeliefert). Der Vertrag prüft, dass keine guideId doppelt vorkommt, `supersededBy` auf einen gelisteten Guide zeigt und bei `older-data` fehlt. Die Herkunft (`run`/`imported`) zählt für die Auswahl nicht. Seit 0.42.0 trägt ein Eintrag mit `current: false` optional `carriedOver` (`GuideCarriedOver` der Ansicht, `unaffected` oder `needs-recalc`): Die gespeicherte Patch-Prüfung gegen das laufende Release hat nichts entfernt (kein Fehler, kein `broken`), der Guide bleibt deshalb in `guides` und wird erst nach Guides auf dem laufenden Release gewählt; `older-data` gilt nur noch für Guides ohne solche Bestätigung (der Vertrag lehnt `older-data` mit `carriedOver` ab).

`CandidateComparisonView` (seit 0.24.0) bündelt für den Varianten-Vergleich vor der Auswahl (S2/S3/S4) die Kandidaten, ihre Bewertungen, Anzeigenamen (`<kind>:<id>`), die Messergebnisse je `calcRef` und nicht auflösbare Referenzen. `current` sagt wie bei `GuideView`, ob der Run mit dem Katalog des Servers entstand (sonst keine Namen). Der Vertrag prüft Schlüssel (Kandidaten eindeutig, je Bewertung ein Kandidat, `chosenKey` gelistet, Ergebnis unter seiner calcId, kein fehlendes Ergebnis ohne `calc:<id>` in `unresolved`); `chosenKey` ist gesetzt, sobald eine Variante gewählt wurde. Seit 0.32.0 sind die Einträge von `unresolved` typisiert (`CandidateUnresolved`, Präfix bestimmt die Art): `<kind>:<id>` (Katalog-Referenz ohne Namen, `kind` ist ein `EntityKind`), `calc:<id>` (Ergebnis nicht gespeichert oder aus einem anderen Daten-Release) und `selection:<candidateKey>` (die gespeicherte S4-Auswahl nennt einen Kandidaten, der nicht gelistet ist; sie erscheint dann nicht als `chosenKey`). Der Vertrag lehnt doppelte Einträge ab, ebenso einen `selection:`-Eintrag für einen gelisteten Kandidaten, mehr als einen oder einen zusammen mit `chosenKey`. `parseCandidateUnresolved` zerlegt einen Eintrag, `unresolvedRef`/`unresolvedCalc`/`unresolvedSelection` erzeugen ihn.

`ArchetypeEvaluationFailure` (seit 0.56.0, `{ candidateKey, failed: { message } }`) steht im gespeicherten S3-Ergebnis (`CandidateEvaluation` = Messung oder Fehlschlag) für einen Kandidaten, dessen Skelett die Engine nicht messen konnte; der Lauf geht mit den übrigen weiter, scheitert aber, wenn kein Kandidat messbar ist. `CandidateComparisonView.failures` (Default `[]`) listet sie; der Vertrag verlangt gelistete Kandidaten, je höchstens einen Eintrag (Messung oder Fehlschlag) und lehnt einen `chosenKey` ab, der nicht gemessen werden konnte.

`GuideItemCard.uniqueId` (seit 0.54.0, optional) nennt bei einem Unique dessen Katalog-ID, damit die App den Marktpreis über `economy.price` abfragen kann; bei Crafting-Items und in älteren Ansichten fehlt es.

`Mod.tradeFilters` und `GuideItemLine.tradeFilters` (seit 0.55.0, `TradeFilter` = PoB-Trade-Hash der Stat-Gruppe, `min` nur bei einer einzelnen positiven Stat) tragen die Stat-Gruppen eines Mods, wie die offizielle Trade-Seite sie kennt (`explicit.stat_<hash>`); damit baut die App eine Trade-Suche je Slot. Mods ohne Hash fehlen in der Liste. Im Katalog hat das Feld den Default `[]` (ältere Releases), in der Ansicht ist es optional.

`GuideComment`, `GuideCommentRequest` und `GuideCommentsView` (seit 0.25.0, `guide/comments.ts`) tragen die Abschnitts-Kommentare: Der Spieler markiert einen Teil eines fertigen Guides (`GuideSectionKey`, z. B. `S9.mechanics`, nur Schlüssel von S9-Aufgaben) und sagt, was sich ändern soll. Dazu die `UserIntervention` `comment` (`commentId`, `section`, `text`, vom Server gesetztes `previous` = Abschnitt vorher): Nur die aufgerufene Aufgabe des Abschnitts sieht sie. Der Status (`queued`/`working`/`applied`/`failed`) wird aus dem Lauf abgeleitet, nicht gespeichert. Importierte Guides haben keinen Lauf und sind nicht kommentierbar (`reason`). Seit 0.28.0 auch Crafting-Strategien (`S8.craft-…`, `GuideSectionInfo.recalculates`) und die Schlüssel-Helfer `stageSectionKey`, `slotSectionKey`, `craftTextSectionKey` (ein Server-Test hält sie gleich mit den Schlüsseln der Pipeline). Seit 0.29.0 auch Baustellen-Entscheidungen (`S5.gems`, `S6.notes`, `S7.gear-<tier>`); `GuideSectionInfo.recalculates` wurde zu `effect` (`rewrite` = nur der Abschnitt, `remeasure` = Crafting neu gemessen, `rebuild` = Neuberechnung ab der Stufe, alles Abhängige wird verworfen und neu erzeugt), `GuideCommentsView.revisions` zählt die früheren Fassungen (`GET /api/guides/:id/view?revision=n` für den Vorher-Nachher-Vergleich). Seit 0.30.0 auch der Passive Tree (`S5.steer`): Der Kommentar wird zu Knoten-Vorgaben für den Optimierer. Seit 0.68.0 trägt ein Kommentar optional einen `GuideCommentAnchor` (`id`, `label`, `excerpt`): das genaue Element (Textzeile, Gear-Slot, Gem, Mod, Passive), an das der Spieler den Kommentar heftet. Der Abschnitt bleibt der Routing-Schlüssel; der Anker sagt der KI, was gemeint ist. Ohne Anker gilt der Kommentar dem ganzen Abschnitt (so sind alle älteren Kommentare weiter gültig).

`StageGuide.tasks` und `StageGuide.dangers` (seit 0.35.0, optional, `build/stages.ts`) sind berichtigte Aufgaben und Gefahren einer Progressionsstufe aus dem S9-Detail-Durchgang; sind sie da, ersetzen sie die Listen aus S6 und stehen danach nur in der Stufe, nicht mehr in `guide`. `tasks` braucht mindestens einen Eintrag wie `ProgressionStage.tasks`; ein leeres `dangers` entfernt die Gefahren aus S6 bewusst. `StageGuide.rationale` (seit 0.63.0, optional) ersetzt ebenso die Begründungen der Stufe aus S6, damit ein Gate-Befund dazu (z. B. ein Vergleich ohne Rechenbeleg) über die Stufen-Aufgabe behebbar ist, ohne S6 und alles danach (Gear, Crafting) neu zu erzeugen.

`GuideRemeasure` (seit 0.34.0, `guide/patch-status.ts`, F-19) ist die Neu-Messung eines gespeicherten Guides nach einem Path-of-Building-Update: von `fromPobVersion` (`GuideMetadata.pobVersion`) nach `toPobVersion`, die verwendeten `settings` (`RemeasureSettings` aus `config/calc/remeasure.json`: verglichene Stats und Toleranz) und je Stufe und Calc-Profil ein `StageRemeasure` – `unchanged`, `moved` mit `drifts` (`StatDrift`: Stat-Name und `moved`/`onlyBefore`/`onlyAfter`) oder `failed` mit Code. Werte stehen nicht im Befund, nur `beforeCalcId` und `afterCalcId`. Das Urteil folgt aus den Stufen (`failed` vor `outdated` vor `current`), gleiche PoB-Versionen sind ungültig (`samePobVersion` vergleicht ohne `v`). `GuidePatchCheck.remeasure` (optional, `RemeasureOutcome`: Ergebnis oder Fehler `guide_not_found`/`guide_invalid`/`calc_unavailable`/`no_measurements`/`internal`) steht neben der Katalog-Prüfung; fehlt es, wurde der Guide mit derselben PoB-Version gemessen. Ein Fehler nennt den Versuch (`pobVersion`, `settingsVersion`, optional `guideRevision`; fehlt nur bei `internal` für eine beschädigte Zeile), damit die App ihn nur bei einer Änderung wiederholt. Seit 0.34.0 ist `GuidePatchCheck.outcome` optional: Wurde der Guide mit dem laufenden Daten-Release gebaut und hat sich nur PoB geändert, gibt es keine Katalog-Prüfung; mindestens einer der beiden Teile ist immer da.

`ProgressionStage.respecSkipped` (seit 0.35.0, `RespecSkipReason`) sagt, dass die Stufe respeccen dürfte, ihre Respec-Prüfung aber nicht berechnet werden konnte: Die freie Neuwahl des Baums schlug in PoB fehl (`evaluation_failed`) oder lief ins Bewertungsbudget (`evaluation_budget`). Die Stufe bleibt dann verschachtelt; Oberfläche und Export zeigen den Hinweis, statt die Stufe wie geprüft aussehen zu lassen. Fehlt das Feld, wurde geprüft oder die Stufe darf nicht respeccen.

`ProgressionStage.respecDeclined` (seit 0.40.0, `RespecDeclined`) sagt, dass die Stufe einen Respec erwogen und gemessen hat, die Respec-Regel ihn aber abgelehnt hat; die Stufe bleibt verschachtelt (Stufen-Trees bauen aufeinander auf, in der Kampagne möglichst wenige Respecs). `reasons` (`RespecDeclineReason`, mindestens einer, ohne Doppel) nennt jeden Teil der Regel, der ihn verhindert. Erzeugbar sind nur die Prüfungen, die der Optimierer nach der Messung der Neuwahl macht (`packages/optimizer/src/progression.ts`): `refund_too_large` (mehr Punkte zurück als `maxRefund`), `gain_below_threshold` (Gewinn auf der Metrik unter der Schwelle der Stufenart), `score_not_better` (Gesamtwert des Ziels nicht besser) und `adds_floor_violation` (die Neuwahl verfehlt eine Untergrenze, die der verschachtelte Baum hält). Ist die Regel abgeschaltet oder ausgeschöpft, misst der Optimierer keine Neuwahl; dafür gibt es keinen Grund, solche Werte kämen erst additiv mit einem Erzeuger dazu. Eine Stufenart ohne `respecMinGainRatio` erzeugt kein `respecDeclined`. `refunds` sind die Knoten der Vorstufe, die die Neuwahl zurückgegeben hätte; der Vertrag verlangt, dass sie im Baum der Stufe noch verteilt sind. Zahlen stehen nicht im Feld: `alternative.calcs` ist die PoB-Messung des neu gewählten Baums (mindestens ein Eintrag, nur Profile aus `calcs` der Stufe), Text und Oberfläche vergleichen `{ calcId, stat: metric }` beider Messungen; `gain` (`MeasuredRatio`, Neuwahl / verschachtelt − 1 auf `metric`) ist `derived` und braucht im Status `ok` je eine `pob`-Eingabe aus den erfolgreichen `calcs` der Stufe und aus `alternative.calcs`, mit verschiedenen calcIds. `respecDeclined` schließt `respecSkipped` und nicht leere `respecs` in derselben Stufe aus. Fehlt das Feld, wurde kein Respec gemessen (oder die Neuwahl gab keinen Punkt zurück).

Seit 0.44.0 stehen die Regeln, die `respecDeclined` mit der Stufe verbinden, in der reinen Funktion `checkRespecDeclined(declined, stage)` (`RespecDeclinedStage`: `calcs`, `allocated` als Knoten-IDs aus `state.tree.allocated`, optional `respecSkipped` und `respecs`). Sie gibt jede verletzte Regel als `RespecDeclinedIssue` (`path` relativ zur Stufe, englische `message`) zurück, leer wenn alles passt; `ProgressionStage` meldet genau diese Issues mit denselben Pfaden und Meldungen. Erzeuger, die eine Stufe vor ihren Texten halten (der Server nach der Messung der Neuwahl), prüfen damit ohne Platzhalterfelder; die eigenen Regeln von `RespecDeclined` (eindeutige `reasons`/`refunds`, mindestens eine Messung der Neuwahl) prüft weiter das Schema selbst.

`AllocatedNode.attribute` (seit 0.45.0, optional, `NodeAttribute`: `str`/`dex`/`int`) ist die Wahl eines Attribut-Passives („+5 to any Attribute“); ohne Angabe gilt der Standard von Path of Building (Stärke). Dazu gibt es den Patch-Befehl `setAttribute` (`nodeId`, `attribute`) im Calc-RPC; ältere gespeicherte Zustände ohne das Feld bleiben gültig.

`CraftingPlan` trägt seit 0.30.0 optional `successChance` und `expectedAttempts` der ganzen Strategie (aus `CraftSimResult`, Herkunft `gamedata`/`derived`). Die Schritt-Chancen sagen nur, wie oft die Prüfung des Schritts besteht, bei einem Schritt ohne Prüfung immer `1`; fehlen die Plan-Werte (ältere Guides), zeigt die Oberfläche "not available" statt der Schritt-Chance.

`GuideFile` (seit 0.22.0, `guide/file`) ist ein Guide als Datei zum Weitergeben: Format-Marker `astrolabe-guide`, Version 1, der `PublishedGuide` und die gespeicherten PoB-Ergebnisse, auf die seine Zahlen verweisen (`results`, Schlüssel `calcId`, jeder Eintrag muss seine `calcId` tragen, und jede `calcId`, auf die der Guide verweist, braucht ihren Eintrag: eine unvollständige Datei ist ungültig). Ergebnisse und Prüfbericht sind die Messungen der Installation, die die Datei gemacht hat; der Import prüft Form und Zusammenhang, rechnet aber nicht neu. Der Server erzeugt sie (`GET /api/guides/:id/file`) und liest sie ein (`POST /api/guides/import`); Zahlen werden dabei nur geprüft, nie neu berechnet.

`PassiveTreeData` (seit 0.21.0, `guide/tree`) ist die Antwort von `GET /api/tree`: alle Passive-Knoten und -Gruppen des geladenen Releases mit Geometrie, damit das Fenster die Verteilung eines Guides zeichnen kann. Einträge, die ihr Schema verletzen, stehen in `skipped`, nie stillschweigend fehlend.

`DataRelease.itemSlots` listet die Ausrüstungsplätze mit PoBs Slot-Namen (wie in
`EquippedItem.slot`) und den Basis-Klassen (`BaseItem.itemClass`), die PoB je Slot
annimmt. Juwelen-Sockel gehören zum Passivbaum und stehen nicht darin.

`DataRelease.rarities` listet die Seltenheiten in aufsteigender Reihenfolge mit der
höchsten Zahl an Affixen je Generationstyp (`maxAffixes`) für das Crafting. Fehlt
`maxAffixes`, trägt die Seltenheit durch Crafting keine Affixe (normal) oder wird nicht
gecraftet (einzigartig). Die Grenzen gelten je Seltenheit; Abweichungen je Item-Klasse (PoB: seltene Juwelen 4
statt 6) stehen in `maxAffixesByItemClass` und haben Vorrang. Das Feld ist optional und fehlt, wenn die Pipeline es nicht ableiten konnte.

`DataRelease.classifications` nennt, welche Klassifikations-Ids des Release
Schadensarten und Verteidigungsschichten sind (`damageTypes`, `defenceLayers`).
Der Guide prüft seine Angaben dagegen. Das Feld ist optional und fehlt, wenn die
Pipeline es nicht ableiten konnte; Prüfer melden das dann sichtbar, statt zu raten.
Befüllen muss es die Daten-Pipeline aus den Spieldaten oder PoB, nie aus dem
Gedächtnis.

### Patch-Hinweis (`GamePatchNotice`, seit 0.33.0)

Der stündliche Patch-Watcher (CI) veröffentlicht, welchen Spielpatch der
Update-Server ankündigt und ob es dafür schon ein Daten-Release gibt
(`catalog/game-patch-notice`). Zustände: `covered` (Daten-Release für den Patch
veröffentlicht, `dataReleaseForPatch` gesetzt), `awaiting-pob` (kein neueres
PoB-Release als das gepinnte, Zahlen bleiben auf dem alten Patch) und
`awaiting-data-release` (neues PoB da, Bump und Daten-Release in Arbeit). Die
App liest den Hinweis, statt selbst den Spielserver zu fragen, und zeigt ein
Banner, wenn ihre Zahlen für einen älteren Patch gelten. Nur Versionen und IDs,
keine Spielzahlen; `checkedAt` lässt den Leser veraltete Hinweise erkennen.

## Calc-RPC

JSON-RPC 2.0, eine Zeile JSON je Nachricht über stdin/stdout des
LuaJIT-Workers. Der Worker meldet beim Start `meta.version` mit
`protocolVersion`; der Supervisor lehnt Abweichungen ab. Build-Zustände sind
unveränderlich: `build.applyPatch` liefert einen neuen Handle. Fehler tragen
`data.kind` (`timeout`, `worker_crashed`, `calc_failed` …), nie einen
Ersatzwert. `calc.evalBatch` meldet Fehler je Kandidat einzeln (`CalcErrorKind`).
Die `calcId` eines Kandidaten (Batch, Node-/Item-Power) dient nur Log und
Cache; sie ist kein Ziel eines `CalcRef`. Zahlen im Guide stammen immer aus
einem vollen `calc.stats`. `meta.version` liefert zusätzlich `dataHash` der
geladenen PoB-Daten für Cache-Schlüssel. Feste Protokollgrenzen:
`MAX_BUILD_PAYLOAD_CHARS` (Build-Payload) und 20 000 Zeichen je Item-Text.

Zeilen, die PoB nicht oder nur teilweise rechnet, stehen in
`CalcResult.unsupportedMods`; seit 0.31.0 zusätzlich in
`unsupportedModSources` (`UnsupportedMod`: Zeile plus jede Quelle, Item-Slot
oder Passive), damit Gate G2 und der Guide sagen können, welches Item oder
welcher Knoten nicht mitgerechnet ist. Ältere gespeicherte Ergebnisse haben das
Feld nicht. `calc.validate` (Gate G2) prüft einen Build-Zustand ohne Profil:
lädt und rechnet er, PoB-Hinweise als `pob_warning`, nicht gerechnete Zeilen
mit Quelle; `ok` heißt weder Befund noch nicht gerechnete Zeile.

Das MCP-Werkzeug `calc.evaluate` (für Claude `calc_evaluate`) hat seit 0.39.0
Ein- und Ausgabeschema im Vertrag (`CalcTools`, `calc/tools.ts`). Die Antwort
`CalcEvaluateOutput` ist `rejected` (G1-Befunde, unbekannte Katalog-IDs, nichts
gerechnet) oder `calculated` mit genau einem Eintrag je Calc-Profil: `ok`
(`calcId`, `engine` `pob`/`fake`, `pobVersion`, `dataReleaseId`, `stats`,
`warnings`, `unsupportedMods` wie im gespeicherten `CalcResult`, dazu optional
`unsupportedModSources` und `unsupportedModsFrom`, eine lesbare Quelle je Zeile
mit Katalog-Namen) oder `failed` mit `error`. Zahlen stehen nur mit `calcId`,
PoB-Version und Daten-Release in der Antwort, damit Claude sie per `calcRef`
einbindet. Der Vertrag prüft, dass `unsupportedModsFrom` genau dann vorhanden
ist, wenn `unsupportedModSources` es ist, und dieselben Zeilen in derselben
Reihenfolge nennt; Katalog-only-Modus liefert kein `ok`, das Werkzeug meldet
dort einen Fehler. Seit 0.69.0 nimmt `calc.evaluate` optional `mainSkill` (Schlüssel eines
Skill-Setups): PoB misst dann dieses Setup als Hauptskill, etwa den Boss-Skill neben dem
Clear-Skill; ohne das Feld misst es den Hauptskill des Builds.

Seit 0.73.0 darf `ItemSlot.weaponSet` auch 3 sein (dritter Waffensatz, PoB 0.25 / PoE2 1.0); bestehende Werte 1 und 2 bleiben.

Seit 0.72.0 trägt ein Skill-Setup (`SkillSetup`) optional `statSet`: den Stat-Set der Haupt-Gem,
den Path of Building rechnet (1-basiert, Reihenfolge wie `GemLevel.statSetTexts` im Katalog), etwa
den Burst eines Pfeil-Skills statt des Pfeiltreffers. `setSkill` (`PatchOp`) trägt dasselbe Feld;
der Worker lehnt einen Index über der Zahl der Stat-Sets der Gem mit `invalid_params` ab. Ohne das
Feld rechnet PoB wie bisher den ersten Stat-Set, gespeicherte Zustände behalten ihre Zahlen.

`build.export` nimmt seit 0.32.0 optional `profile`, `overrides` und `mainSkill`:
Der Worker schreibt sie wie bei `calc.stats` in den Config-Tab und den Hauptskill
des exportierten Builds, damit PoB beim Öffnen dieselben Zahlen zeigt wie das
Ergebnis mit diesem Profil (PoB-Code je Guide-Stufe). Ohne `profile` bleibt der
Export genau der gespeicherte Zustand (gleicher `inputHash`).

`RunEvent` hat seit 0.33.0 `job.state` (`running`, `resuming`, `finished`,
`failed`, `cancelled` mit `jobKey`, `label`, `resumes`): der Hintergrund-Job eines Laufs
(Baumsuche, Preise) wird nach einem Neustart oder Update von selbst
fortgesetzt; `resuming` macht das in der App sichtbar.

`RunTelemetry` (seit 0.46.0, `@astrolabe/contracts/events`) ist die lokale Messung eines Laufs
(`GET /api/runs/:runId/telemetry`): Zeit je Stufe S0–S11, die langsamsten Aufgaben,
Gate-Rückläufer je Aufgabe, Hintergrund-Jobs, Aufrufe der Rechen-Engine und die Batches des
PoB-Pools. Ein fehlendes Feld heißt nicht gemessen, nie `0`. Token lassen sich nicht messen
(das Modell läuft im Claude des Spielers); `traffic` zählt Zeichen zwischen Server und Claude.

`calc.itemPower` hat seit 0.36.0 seine endgültige Form (vorher nur Platzhalter,
nicht implementiert): Je Kandidat (`ItemPowerCandidate`, eindeutiger `key`) eine
Mod-Zeile (`kind: "mod"`, eine Zeile, höchstens `MAX_MOD_LINE_CHARS`), die zum
Item im Slot hinzukommt, oder ein ganzes Item (`kind: "item"`, Item-Text bis
`MAX_ITEM_TEXT_CHARS`), das es ersetzt. PoB rechnet jeden Kandidaten in einer
temporären Kopie des Builds; zurück kommen wie bei `calc.evalBatch` `base` und je
Kandidat die Deltas oder ein Fehler `{kind, detail}`, nie ein Delta 0 als Ersatz.
Ein Erfolg nennt den gerechneten `itemText` und die Zeilen des Items, die PoB nicht
rechnet (`unsupportedLines`); eine Mod-Zeile, die PoB nicht rechnet, ist ein
Fehler des Kandidaten. Grundlage für Gear-Prioritäten und "Gewinn pro Divine"
(Preise kommen getrennt, als `market`).

Seit 0.39.0 trägt `GuideView` optional `carriedOver` (`GuideCarriedOver`: Ausgangs-Release,
Urteil `unaffected`/`needs-recalc`, Prüfzeit): Ein Guide eines älteren Daten-Releases wird mit
dem laufenden Katalog gezeigt (Namen, Hover-Karten `entities`, Gear-Karten, Tree), wenn die gespeicherte Patch-Prüfung
genau dieser Revision gegen das laufende Release keine ID entfernt hat. `current` bleibt „mit
diesem Release gebaut“; der Vertrag lehnt `carriedOver` bei `current: true` oder mit fremdem
Ausgangs-Release ab. `PRESENTATION_ONLY_FIELDS` (`/icon`) nennt Felder, die nur das Aussehen
ändern; die Patch-Prüfung zählt sie nicht als Änderung.

Seit 0.44.0 kennt der Katalog Spielmechaniken als eigene Art `keyword` (`Keyword`: Id und Name
aus der Keyword-Tabelle des Spiels, Erklärung als Klartext, `forms`: die Wortformen, mit denen die
markierten Texte des Releases den Begriff zeigen, plus der Name; eigener Shard). `parseKeywordMarkup`
liest die Markierung des Spiels (`[Id|Form]`, `[Id]`), `keywordSpans` findet die Formen in einem Text
(ganze Wörter, längste Form zuerst, Groß-/Kleinschreibung wie im Spiel). `GuideView.keywordForms`
nennt die Formen, die in den Texten der Karten vorkommen, mit der Keyword-Id; jede hat ihre Karte
`keyword:<id>` (`GuideEntityCard` `keyword` mit `name` und `definition`), damit die App sie als
Unterkarte öffnet (z. B. was „Shock“ bedeutet).

Seit 0.43.0 nennt eine Aszendenz-Karte (`GuideEntityCard` `ascendancy`) je Knoten optional die
Katalog-`id`; `GuideView.entities` und `names` enthalten dann auch die Karten dieser Knoten
(`passiveNode:<id>`), damit die App sie aus der Aszendenz-Karte heraus öffnen kann (Unterkarte,
z. B. was „Endless Munitions" tut). Nur eine Ebene: Karten von Knoten verweisen nicht weiter.

Seit 0.70.0 trägt eine Gem optional `gemTier`, die Stufe, die das Spiel ihr gibt. Bei Supports ist das
das Level des Uncut Support Gem, aus dem sie geschnitten wird; es entscheidet, ab welchem
Gebietslevel die Gem zu haben ist. Ältere Releases und Gems ohne Stufe lassen das Feld weg.

Seit 0.42.0 trägt eine Gem im Katalog optional `description` (Beschreibung im Wortlaut des
Spiels) und jede Gem-Stufe `statSetTexts` (`GemStatSetText`: Label des Stat-Sets und die
Zeilen, die Path of Building mit den Stat-Beschreibungen des Spiels für diese Stufe rendert;
Default leer für ältere Releases). Das sind Spieldaten wie Mod-Texte; gemessene Werte eines
Builds kommen weiter aus PoB-Rechnungen. Die Hover-Karte einer Gem (`GuideEntityCard` `gem`)
füllt daraus `description` und `statSets`. `PRESENTATION_ONLY_FIELDS` nennt dazu `/description`
und `/levels/*/statSetTexts` (`*` = Array-Index; Pfade darunter zählen mit, geprüft über
`isPresentationOnlyField`): neue oder umformulierte Texte lösen bei der Patch-Prüfung keine
Neuberechnung aus, geänderte Stats weiter schon.

Seit 0.38.0 hat `GuideView` die Hover-Karten `entities` (`GuideEntityCard`, Schlüssel wie
`names`: `<kind>:<id>`) für jede Entität, die der Guide nennt: `item` (Basis oder Unique als
`GuideItemCard`), `gem` (Art, Tags, Stufe aus dem Plan oder erste Stufe, Anforderungen,
Beschreibung, Stat-Zeilen je Stat-Set mit Label, Anzahl Stats ohne Text), `passiveNode`, `mod`, `ascendancy`, `craftingAction`,
`characterClass`. Alles stammt aus dem Katalog des Servers; fehlt Text, sagt die Karte das, statt
Roh-Ids zu zeigen. `GuideItemCard` trägt dazu optional `baseProperties` (Werte der **Basis** je
Property-Id, z. B. Waffenschaden; lokale Mods ändern sie, die echten Item-Werte wären eine
PoB-Zahl), bei gecrafteten Items `baseRequirements` (nur die der Basis) und bei Uniques mit
Varianten `variantName`.

Seit 0.37.0 trägt jede Gear-Stufe optional `nextUpgrades` (`NextUpgrades`): `ok` mit
Calc-Profil, Metriken und mindestens einem Eintrag, oder `unavailable` mit Grund (nie eine
leere Liste). Ein Eintrag (`NextUpgrade`) nennt Slot, Kandidat (`UpgradeCandidate`, bisher
nur `item` mit `fromTier`), `deltas` (`MeasuredDeltas`, nur `derived` aus zwei vollen
PoB-Rechnungen mit calcId; Kandidaten-calcIds von `calc.itemPower` sind keine Quelle),
`unsupportedLines`, `gain`, `price` (`market`/`derived`/unkalibriert) und `gainPerCost`.
Der Vertrag lehnt einen `gainPerCost` `ok` ohne positiven gemessenen Gewinn und positiven
Preis ab, ebenso einen Gewinn ohne Deltas, Deltas mit weniger als zwei `pob`-Eingaben und
Deltas, denen eine Metrik der Liste fehlt. `notAnUpgrade` ist genau bei einem Gewinn ≤ 0
gesetzt; solche Einträge stehen nach allen Upgrades. `candidate.with` nennt abhängige Slots,
die mit dem Slot getauscht werden; ohne `candidate.item` leert die nächste Stufe den Slot,
ein solcher Eintrag hat nie gemessene Deltas; `notMeasured` zählt vorsortierte, nicht gemessene
Kandidaten.

Seit 0.41.0 trägt `BuildRequest.preferences` die Slider-Stellungen des Zielbuilds
(`priorities`, `Priorities`: Slider-ID → ganze Zahl 0–100, leer = konfiguriertes Ziel,
sonst mindestens ein Slider über 0). Welche Slider es gibt, steht versioniert in
`config/agents/priorities.json` (`PriorityConfig`, JSON-Schema
`build/priority-config`): je Slider Label, Beschreibung, Startstellung und die
PoB-Ausgaben, die er gewichtet. Slider gewichten nur, was PoB misst; sie sind nie selbst
eine Zahl im Guide. `preferences.pace` ist seitdem optional (vom Formular nicht mehr
erfragt, gespeicherte Anfragen bleiben lesbar).

## Befehle

```bash
pnpm --filter @astrolabe/contracts test       # Vertragstests + Schema-Snapshot
pnpm --filter @astrolabe/contracts generate   # schemas/ neu erzeugen (nicht von Hand ändern)
```

Fixtures in `test/fixtures/` sind erfunden (`Fixture/…`) und enthalten kein
Spielwissen.

`ResearchFinding` und `ResearchSection` (seit 0.26.0, `guide/research.ts`, ADR-0006) tragen die Recherche: ein Befund hat eine Id, den Abschnitt, ein Thema, die Aussage als `RichText` (eigene Worte, Zahlen nur als `calc`-Segmente), die Quelle (nur https, Titel, Abrufdatum) und Katalog-Entitäten. `GuideDocument.research` (Standard leer) hält die Befunde eines Guides. Das Textsegment `source` zitiert einen Befund über seine Id; ob die Id existiert und welche Hosts erlaubt sind, prüfen die Gates mit Werten aus `config/`, nicht das Schema. Seit 0.61.0 (Christian, 4.12.2026) zitiert der Guide-Text die Recherche nicht mehr; `source` bleibt für ältere Guides gültig, Ansicht und Export zeigen es nicht an (`withoutCitations` lässt die Segmente weg und schließt das Leerzeichen davor, wenn danach ein Satzzeichen folgt). Das gilt auch, falls `citeInText` in `config/agents/research.json` wieder eingeschaltet wird; dafür bräuchte die Anzeige eine eigene Änderung. `furtherReading(findings)` bildet daraus die Liste „Further reading“: jede Seite einmal (gleicher Link), in der Reihenfolge der Guide-Abschnitte, mit den Themen der Befunde von dieser Seite.

`TreeIconAtlas` (seit 0.27.0, `guide/tree.ts`) beschreibt den Symbol-Atlas des Passive Trees (`GET /api/tree/icons.json`, Bild unter `/api/tree/icons.png`): Zellgröße, Spalten, Bildmaße, je Knoten-Id der Zellindex und die Knoten, deren Symbol fehlt. Das Bild entsteht zur Laufzeit aus den Baumdaten der Rechen-Engine und gehört nicht zum Daten-Release. Seit 0.47.0 enthält der Atlas auch die Knotenrahmen: `frameSets` listet je Rahmen die Zellen für nicht zugewiesen, zuweisbar (auf dem Pfad) und zugewiesen, `frames` ordnet jeder Knoten-Id ihren Rahmen zu (beide mit Standard leer). Rahmen-Zellen sind nicht rund maskiert, sie behalten die Transparenz der Vorlage; Knoten ohne Rahmen in den Baumdaten (z. B. Klassenstarts) fehlen in `frames`.

`TreeBackdrop` (seit 0.48.0, `guide/tree.ts`) beschreibt, was die Rechen-Engine hinter und zwischen die Knoten zeichnet (`GET /api/tree/backdrop.json`, Bild unter `/api/tree/backdrop.png`): die Hintergrundkachel, die Mitte des Baums (Ascendancy-Porträt, Ring und leuchtender Ring zum Klassenstart, je mit Halbmaß in Baumeinheiten), die Effekt-Grafiken unter Knoten (`effects`, je Knoten-Id ein Index in `nodeEffects`), die Verbindungsgrafiken je Aussehen und Zustand (`normal`, `intermediate`, `active`; Wiederhollänge und Breite in Baumeinheiten, Bild unter `/api/tree/backdrop/connector/<Aussehen>/<Zustand>.png`) mit dem Standard-Aussehen für Haupt- und Ascendancy-Baum und Ausnahmen je Knoten, und je Ascendancy-Id Mittelpunkt und Halbmaß ihres Porträts (Bild unter `/api/tree/backdrop/ascendancy/<Id>.png`). Rechtecke müssen im Bild liegen, Indizes und Aussehen-Namen müssen existieren; Bildnamen, die die Baumdaten nennen, deren Dateien aber fehlen, stehen in `missing`. Wie der Symbol-Atlas entsteht der Index zur Laufzeit aus den Baumdaten der Engine.

`CatalogBrowseQuery`, `CatalogBrowseList` und `CatalogBrowseEntry` (seit 0.49.0, `guide/catalog-browse.ts`, F-05) tragen den Katalog-Browser der App. `GET /api/catalog/search?q=&kind=&limit=` liefert Treffer (`kind`, `id`, `label`), die Anzahl je Art für die Filter und `truncated`, wenn mehr Einträge passen als die Liste zeigt; `label` ist der Name aus dem Release oder bei Einträgen ohne Namen (Modifikatoren) die erste Textzeile, nie die Id. `GET /api/catalog/:kind/:id` liefert die Karte (`GuideEntityCard`) des Eintrags wie die Hover-Karten im Guide, dazu die Karten, auf die sie zeigt (`linked`, Schlüssel `<Art>:<Id>`). Gem-Karten zeigen die erste Stufe des Gems.

`PobImportRequest` und `PobImportView` (seit 0.50.0, `calc/pob-import.ts`, F-06) tragen den Import eines Path-of-Building-Codes. `POST /api/pob/import` nimmt den Code (`code`, höchstens `POB_IMPORT_MAX_CODE_CHARS`) und liefert den Build, wie PoB ihn geladen hat, je Calc-Profil berechnet: `profiles` hält je Profil entweder das `CalcResult` (mit PoB-Version und Profil) oder den Fehler, nie Nullen; `loadWarnings` sind die Hinweise von PoB beim Laden, `dataReleaseId` die Spieldaten der Engine, gegen die gerechnet wurde. Ein Code, den PoB nicht laden kann, ist ein Fehler der Route, keine Ansicht.

`PobUpgradeView`, `ReviewUpgrade`, `ReviewPathStep`, `ReviewMeasurement`, `ReviewGuard` und `ReviewNotChecked` (seit 0.51.0, `calc/pob-upgrades.ts`, F-18) tragen die Upgrade-Pfade des Build-Reviews. `POST /api/pob/upgrades` nimmt denselben Code wie der Import (`PobUpgradeRequest` = `PobImportRequest`) und startet einen Review-Job, weil das Messen hunderter Items mit PoB Minuten dauert; `GET /api/pob/upgrades/:jobId` liefert den Stand (`PobUpgradeJob`: `running` mit Phase `prices`/`screen`/`measure`/`path` und Fortschritt, `done` mit der Ansicht, `failed` mit Grund; ein neuerer Review bricht einen laufenden ab, Code `cancelled`). Die Ansicht (`PobUpgradeView`) enthält: den Build selbst voll berechnet (`base`, nur die gewichteten Metriken und die Guard-Werte, mit `calcId`), die Gewichte und Guards aus der Config, das Preisbuch (`market`, oder warum es keines gibt), die gemessenen Kandidaten (`upgrades`: Unique-Items aus dem Katalog mit Marktpreis, die in einen Slot des Release passen; Deltas aus zwei vollen PoB-Rechnungen, gewichteter Gewinn, Preis, Gewinn pro Kosten, welche Schwächen das Item behebt (`fixes`) oder neu öffnet (`opens`)), die Zahl der gesiebten und voll gemessenen Kandidaten (`screened`), die nicht geprüften Kandidaten je Grund mit Anzahl (`notChecked`, nie still weggelassen) und den Upgrade-Pfad (`path`): Schritt für Schritt kumulativ angewendet und je Schritt voll berechnet, mit Gesamtpreis (abgeleitet) bis dahin; ein Schritt bleibt nur, wenn er nach den früheren Schritten noch hilft und keine Schwäche öffnet, sonst steht er mit Grund in `skipped`; oder warum es keinen Pfad gibt.

`PobItemCheckRequest` und `PobItemCheckView` (seit 0.57.0, `calc/pob-item-check.ts`, F-29) tragen die Prüfung eines einzelnen Items, das der Spieler im Spiel mit Strg+C kopiert hat. `POST /api/pob/item-check` nimmt den PoB-Code des Builds und den Item-Text; Path of Building liest den Spiel-Text selbst. Die Ansicht enthält den Build voll berechnet (`base`), das Item (`item`, Name und Basis) und je Slot, in den es passt, die Wirkung (`slots`: Deltas aus zwei vollen PoB-Rechnungen, gewichteter Gewinn, behobene und neu geöffnete Schwächen, nicht berechnete Zeilen). Ein Slot, den PoB nicht rechnen konnte, bleibt mit Grund in der Liste (`failed`), nie als 0.

`TreeEditorRequest` und `TreeEditorView` (seit 0.61.0, `calc/tree-editor.ts`, F-06) tragen den freien Tree-Editor. `POST /api/tree-editor/calc` nimmt den PoB-Code eines Builds, optional den gewünschten Tree (`TreeState`; Klasse und Ascendancy bleiben), ein Calc-Profil und die Metriken, deren Änderung je Passive gezeigt wird; mit `power: true` kommt PoBs Power-Report dazu. Die Ansicht nennt den Build, wie der Code ihn hat (`start`: `BuildTree`), den gerechneten Tree, wie PoB ihn hält, das volle `CalcResult` und optional den Power-Report (`TreeEditorPower`: `max` = PoBs `powerMax`, je Passive `TreePowerNode`). Gefragte Metriken, die der Build nicht meldet, stehen in `missingMetrics`, nie als 0. Dazu zwei Calc-Methoden: `calc.treePower` (PoBs `CalcsTab:PowerBuilder`: jeder Passive allein hinzugenommen bzw. herausgenommen, `offence`/`defence` aus PoBs `CalculateCombinedOffDefStat`, `distance` = PoBs `pathDist`, Deltas der Metriken) und `build.describeTree` (Klasse, Ascendancy, Level, Tree eines geladenen Builds).

Die Skill-Rangliste (`SkillRankingRequest`, `SkillRankingJob`, `SkillRankingView`, `SkillRankingClasses`, 0.62.0) ist seit 0.66.0 wieder entfernt (Christian, 4.12.2026: im Alltag nicht nützlich).
`GuideCommentStatus` kennt seit 0.58.0 auch `note`: Der Kommentar eines Guides aus einer Datei (Beispiel oder Import) ist eine lokale Notiz des Spielers; es gibt keinen Lauf, der ihn überarbeitet (`GuideCommentsView.runId` fehlt, `reason` sagt es).

`ExampleGuidesReloadRequest` und `ExampleGuidesReloadView` (seit 0.59.0, `guide/example-reload.ts`): Die Beispiel-Guides werden auf Wunsch des Spielers neu eingespielt, aus dem Installer-Ordner (`installed`, kein Netz) oder von GitHub (`github`); die Antwort zählt ersetzte und unveränderte Guides, gelöschte Notizen und listet jede Datei, die nicht geladen werden konnte, mit Grund.

`GuideVersionsView` und `GuideRestoreRequest` (seit 0.60.0, `guide/versions.ts`): die Versionen eines Guides, den ein Lauf dieser App gemacht hat (jede bearbeitete Kommentar-Runde ersetzt eine Revision), mit Hinweis, was sie ersetzt hat und ob sie wiederherstellbar ist. `GuideCommentStatus` kennt zusätzlich `reverted` (der Spieler hat nach dem Kommentar eine frühere Version zurückgeholt).

`StatPriority.need` (`required` | `optional`, Standard `required`, seit 0.52.0, F-08) trennt je Slot die Pflicht-Stats von den Zusatz-Stats (je Gruppe wichtigster zuerst, wie die „Stat Priority"-Karten der Referenz-Guides); `StatPriority.reason` ist jetzt optional, ein Kurzsatz nur dort, wo der Grund nicht offensichtlich ist. Alte Guides ohne `need` lesen sich als lauter Pflicht-Stats.

`PlaystyleGoal` (seit 0.53.0, F-08) beschreibt die Spielstil-Ziele des Guide-Konfigurators in `config/agents/priorities.json` (`goals`: Label, Kurzbeschreibung, `brief` für die Planungsaufgaben, Slider-Stellungen, optional Fokus und Komplexität). Der Antrag speichert die gewählten Ziele als `BuildRequest.preferences.goals` (`PlaystyleGoalChoice`: id, Label, Brief, höchstens drei, je Ziel einmal), damit ein gespeicherter Lauf seine Bedeutung behält, wenn die Config sich ändert. Die Ziele setzen im Formular nur Slider, Fokus und Komplexität vor; der Brief steht über den Antrag in jedem Aufgabenkontext (u. a. Reihenfolge der Stat-Prioritäten je Slot in S9).

`AlternativesBrowseEntry` (seit 0.67.0, `guide/alternatives-browse.ts`) trägt die Alternativen-Seite der App (F-27, Christian 5.12.2026): `GET /api/alternatives/:kind/:id` (`AlternativesBrowseParams`, Query `AlternativesBrowseQuery` mit `limit`/`offset`) liefert zu einem Unique, Gem oder Base die Karte und die Treffer von `alternatives.lookup`, je mit Karte und lesbaren Belegen: eigene Textzeilen mit gemeinsamem Stat (`sharedLines`), gemeinsame Tags und Eigenschaften, Anzahl gemeinsamer Mechaniken (Schlüssel sind intern und werden nicht gezeigt), gleiche Basis, Level-Abstand. `score` ordnet nur und ist keine Spielzahl.

`GuideEdit`, `GuideEditRequest`, `GuideEditView` (seit 0.65.0, `guide/edit.ts`) tragen das Anpassen eines Guides von Hand: `POST /api/guides/:guideId/edits` tauscht Gems einer Stufe (`kind: "gem"`: Stufe, Skill-Setup, optional Support-Nummer) oder das Unique einer Gear-Zeile (`kind: "item"`: Tier, Slot). `expectedRevision` ist die Version, die der Spieler sieht; eine andere wird abgelehnt. Die Antwort nennt die neue Version, was geändert wurde, die von PoB neu gemessenen Werte (nur die Outputs, die sich geändert haben, vorher/nachher) und `notes` mit dem, was die Änderung unverändert lässt. `GuideMetadata.handEdits` (seit 0.65.0, optional) führt die Änderungen von Hand im Guide selbst auf; Texte und Validierungsprotokoll bleiben die des Pipeline-Laufs.

`RespecPlanRequest`, `RespecPlanJob`, `RespecPlanView` (seit 0.64.0, `calc/respec-plan.ts`) tragen den Umbau-Plan: `POST /api/respec-plan` startet einen Job mit dem PoB-Code des Charakters, dem PoB-Code einer Guide-Stufe (`targetCode`) und den ungenutzten Passivpunkten, `GET /api/respec-plan/:jobId` nennt Fortschritt (`load`, `plan`, `measure`), Ergebnis oder Fehler. Das Ergebnis führt den Charakter in Schritten (`steps`: aufgeben, nehmen, Punkte übrig) zum Baum der Stufe; PoB berechnet den Charakter nach jedem Schritt (`result`), der Gewinn je Schritt (`gain`) ist die Änderung der gewichteten Werte als Anteil des eingefügten Builds und damit abgeleitet. Was der Plan nicht erreicht, steht mit Grund in `remaining`, nie still ausgelassen. Nur der Haupt-Baum wird geplant; Klasse, Ascendancy, Gear, Gems und Level bleiben wie eingefügt.
