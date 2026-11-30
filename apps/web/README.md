# apps/web

Das Frontend von Astrolabe (React + Vite, Komponenten aus `@astrolabe/ui`). Es läuft im Fenster der
Desktop-App (`apps/desktop`, `astrolabe://app/`) und als Vorschau im Browser (Guides und Planung brauchen die Desktop-App).

- Der Browser-Seite fehlt der Zugriffstoken; `/api/*` beantwortet das App-Protokoll der Desktop-Hülle
  und fügt ihn dort hinzu. Die Seite sieht den Token nie.
- `src/desktop/bridge.ts` ist eine strukturelle Kopie von `apps/desktop/src/shared/bridge.ts`.
- **Patch-Banner** (`src/shell/PatchBanner.tsx`, F-01): Über jeder Seite, solange `AppStatus.patch` `behind`
  ist: „Game patch X is out“ und für welchen Patch die Zahlen gelten (wartet auf PoB, Daten in Arbeit, Daten
  veröffentlicht mit „Download now“, heruntergeladen mit „Restart now“). Fehlgeschlagene oder veraltete Prüfung
  stehen als Marke oben rechts („Patch check failed“, „Patch check outdated“).
- **Zahlen je Stufe** (`config/web/guide-stats.json`): `onlyWhenReported` zeigt eine Zeile nur, wenn das
  gespeicherte Ergebnis den Wert enthält, `hideWhenReported` blendet sie aus, wenn ein anderer Wert da ist.
  Damit zeigt ein Minion-Build den Minion-Schaden statt des eigenen DPS von 0; gerechnet wird hier nichts.
  `endgameGearProfiles` (F-08, Christian 29.11.2026: `uber`, Label „Uber pinnacle boss (endgame gear)“)
  nennt die Zusatzprofile, die S7 an der letzten Gear-Stufe misst (`s7.extraCalcProfiles.endgame`).
  `GearEndgameNumbers.tsx` zeigt sie im Gear-Tab dieser Stufe als eigenes Panel, im Kicker steht, mit dem
  Gear welcher Stufe gemessen wurde; eine fehlgeschlagene Rechnung steht mit Code da, eine fehlende als
  „Not calculated“, nie eine 0. Jede Profil-Id in `guide-stats.json` muss eine Datei in `config/calc-profiles/`
  sein (per `import.meta.glob` geprüft, `apps/web/turbo.json` nimmt den Ordner als Eingabe). Die
  Stat-Zustände teilen `StageNumbers.tsx` und `GearEndgameNumbers.tsx` über `guide/stat-state.ts`.
- **Verbindungsstatus** (`src/views/ClaudeConnectionStatus.tsx`): Schritt-für-Schritt neben den
  Verbindungsknöpfen. „Verbunden“ heißt nur, dass der Lauf `created` verlassen hat; nach 45 s ohne
  Verbindung nennt die Seite, was zu prüfen ist, und erklärt die Antwort „expected object, received
  string“ in einfachen Worten.
- **Guide-Liste**: Guides aus einer Guide-Datei (auch die Beispiel-Guides) tragen die Marke „Imported file“ (`GuideListItem.origin`); ihre Zahlen sind Messungen einer anderen Installation. Die Liste zeigt je Build (Ascendancy, Hauptskill, Modus; Badges „Hardcore“/„SSF“) nur den neuesten Guide auf dem aktuellen Daten-Release oder einen älteren, den die Patch-Prüfung bestätigt hat (Badge „Checked for the current patch“ bzw. „Needs recalculation“); ältere Kopien und Guides auf älterem Release stehen eingeklappt im Archiv „Earlier versions and older game data“ mit Grund je Eintrag (`GuideListView.archived`, contracts 0.38.0). Nichts wird gelöscht. Landet ein importierter Guide im Archiv, sagt die Seite das nach dem Import.
- **Erweiterung erreicht?** (`src/api/claude-status.ts`): fragt alle 3 s `GET /api/claude/status`, solange
  der Lauf `created` ist, und hört auf, sobald Claude den MCP-Endpunkt erreicht hat. Der Wert gilt seit Serverstart, nicht je Lauf.
  Jede Abfrage hat 5 s Zeit; Ablauf und Netzfehler stehen sichtbar auf der Seite, nie als „noch nicht verbunden“.
- **Zielbuild-Slider** (`src/intake/PrioritySliders.tsx`, F-08): im Planungsformular eine gravierte
  Skala je Slider aus `config/agents/priorities.json` (dieselbe Datei, aus der der Planer die
  Gewichte macht; beim Start per `PriorityConfig` geprüft), mit Beschreibung, Stellung 0–100 und einem
  Balken für die Balance (Anteil der Stellungen; gleich dem Anteil am Gewicht, solange jeder Slider
  eine eigene Metrik mit Gewicht 1 hat). Alle auf 0 sperrt „Create run“ mit Hinweis;
  „Reset to defaults“ stellt die Startstellungen her. Die Slider ersetzen die frühere Auswahl „Pace“.
- **Plan-Seite** (`src/views/PlanWithClaude.tsx`): Planungsformular, Live-Status des Laufs und die
  Prüfung gespeicherter Guides (`GuidePatchCheckPanel`, F-19). Sie zeigt je Guide das Urteil
  (unberührt / neu rechnen / kaputt) mit Zahl entfernter und geänderter Entitäten und geänderten
  Release-Fakten, oder den Fehlercode, warum nicht geprüft werden konnte. Ist die Prüfung aus
  (`enabled: false`), steht das da statt einer leeren Liste. Während die Prüfung läuft, fragt die Seite
  nach jeder Antwort nach 3 s erneut; schlägt eine Anfrage fehl, bleibt die letzte Liste mit einem Hinweis
  und „Try again“ stehen. Die Antwort wird gegen `GuidePatchStatusView` der Verträge geprüft.
- **Katalog-Seite** (`src/views/CatalogPage.tsx`, F-05, nur Desktop-App): Suche nach Name und Text, Filter nach Art mit Anzahl (Beschriftungen, Wartezeit beim Tippen und Trefferzahl in `src/config/catalog-browser.json`) und die Karte des gewählten Eintrags, verlinkbar über `#/catalog/<Art>/<Id>`. Daten kommen von `GET /api/catalog/search` und `GET /api/catalog/:kind/:id` (`api/catalog.ts`, geprüft gegen contracts 0.49.0). Die Karte entsteht mit derselben Logik wie die Hover-Karten im Guide (`MentionSource` in `guide/entity-card.ts` statt der ganzen `GuideView`); Einträge ohne Namen zeigen „(no text in this release)“, nie die Id, Fehler stehen sichtbar auf der Seite. Mechaniken in Kartentexten sind hier noch nicht verlinkt (der Server liefert keine Wortformen).
- **Guide-Seite** (`src/views/GuidePage.tsx`, F-12): Liste gespeicherter Guides und ein Guide mit Zusammenfassung, Stufen, Gear (`GuideGear.tsx`, Items mit Katalogtexten; je Budget-Tab darunter „What to improve next“ aus `GearNextUpgrades.tsx` mit `Ledger` aus `packages/ui`: Gewinn pro Preis und Gewinn mit drei signifikanten Stellen, Änderung je Metrik mit Labels aus `config/web/guide-stats.json` und Preis im üblichen Format, unter 1 mit drei signifikanten Stellen (`smallSafe`), damit nichts als 0 oder 0.0 erscheint; ein Slot, den die nächste Stufe leert, steht als „left empty“, jeweils mit Herkunft; mitgetauschte abhängige Slots, ein Badge „Not an upgrade for this tier“ und die Zahl nicht gemessener Kandidaten; „uncalibrated“ und Fehler bleiben sichtbar, `unavailable` zeigt den Grund, ältere Guides ohne Liste zeigen nichts), Crafting als Ablauf (`GuideCrafting.tsx`, Zahlen mit Herkunft über `guide/measured.ts`; „uncalibrated“ und Fehler bleiben sichtbar, nie 0) und Passive Tree je Stufe (`GuideTree.tsx`; Symbole, Rahmen, Verbindungen und Hintergründe wie in PoB lädt `api/guides.ts` (`loadTreeIconSheet`, `loadTreeBackdrop`) vom lokalen Server, fehlt etwas davon, steht ein Hinweis über dem Baum und er wird mit einfachen Formen bzw. Linien gezeichnet; `guide/tree-stages.ts` hängt die Ascendancy-Knoten, die eine Stufe neu trägt, hinter ihre Hauptbaum-Punkte, damit das Ascendancy-Inset sie zeigt) und die Zahlen je Stufe (`StageNumbers.tsx`): welche PoB-Werte gezeigt werden und in welcher Reihenfolge die Calc-Profile einer Stufe geprüft werden, steht in `config/web/guide-stats.json` (gelesen und geprüft in `guide/guide-stats.ts`; `apps/web/turbo.json` nimmt die Datei als Eingabe in den Cache-Schlüssel). Das erste vorhandene Profil zählt, auch wenn seine Rechnung fehlgeschlagen ist (dann steht der Fehler da, kein Ausweichen auf ein anderes Profil). Fehlendes Ergebnis, fehlgeschlagene Rechnung und fehlender Stat sind sichtbare Zustände, nie 0; ein Ergebnis eines anderen Daten-Release trägt „Outdated after patch“. Unter den Zahlen listet `StageUnsupported.tsx` (Gate G2) die Zeilen, die PoB in einer Stufe nicht oder nur teilweise rechnet, über alle gespeicherten Ergebnisse der Stufe, je mit Quelle (Item-Slot oder Passive mit Katalognamen) und dem Hinweis, dass die Zahlen sie auslassen; ein Ergebnis ohne gespeicherte Quellen zeigt „source not recorded“. Rechnet PoB alles, fehlt der Abschnitt. Konnte PoB die Respec-Prüfung einer Stufe nicht berechnen (`respecSkipped`, contracts 0.35.0), zeigt `StageNumbers.tsx` unter den Zahlen den Hinweis „Respec check could not be calculated for this stage“ mit Grund (`Callout` aus `packages/ui`). Hat eine Stufe einen Respec gemessen und die Regel ihn abgelehnt (`respecDeclined`, contracts 0.40.0), steht dort ein neutraler Hinweis „Respec considered, previous tree kept“: die Gründe als Spielertext (`RESPEC_DECLINE_TEXT`), die behaltenen Passives mit Katalognamen (nicht aufgelöste als markierte ID), der Wert von `metric` für den Baum der Stufe („this stage“) und den neu gewählten („re-picked tree“) je Profil aus den gespeicherten Ergebnissen (`statState`, fehlendes Ergebnis als „not available“) und der Gewinn in Prozent mit Herkunft (`guide/measured.ts`; „uncalibrated“ und Fehler bleiben sichtbar). Preise (Respec, Crafting) laufen über `guide/price.ts`. Die Stufen zeigen, was sich bei den Skills seit der Vorstufe ändert (`guide/gem-changes.ts`, über den stabilen Skill-Schlüssel), danach folgen die Textteile Playstyle, Atlas, Varianten und Troubleshooting (`GuideText.tsx`); Entitäten, die der Katalog nicht kennt, stehen als ID und sind markiert. Alles kommt von `GET /api/guides/:id/view` (`GuideView`); bei einem Guide älterer Daten gibt es keine Namen, Items und keinen Baum, sondern den Hinweis zur Revalidierung.
- **Hover-Karten** (F-11, `guide/EntityMention.tsx`, `guide/entity-card.ts`): Jeder Name, den der Guide als Entität nennt (Fließtext, Begründungen, Gear, Gems), zeigt bei Hover oder Fokus seine Karte (`HoverCard` aus `packages/ui`), wie bei Maxroll; ein Klick, Tippen oder Enter pinnt sie. In einer gepinnten Aszendenz-Karte öffnen die gelisteten Knoten ihre eigene Karte daneben (Unterkarte, z. B. was „Endless Munitions“ tut), sofern der Server sie mitliefert (Knoten-`id`, contracts 0.43.0); die erste Karte bleibt offen. Spielmechaniken, die eine Karte in ihren Texten nennt (Effektzeilen, Beschreibung, Stat-Sets, Mod-Zeilen eines Items, auch die Erklärung einer Mechanik selbst), öffnen ihre Erklärung als Unterkarte (`GuideView.keywordForms`, `keywordSpans`, contracts 0.44.0); das Wort bleibt in der Schreibweise der Zeile und nicht fett (`guide-entity--term`), und eine Erklärung verlinkt sich nicht selbst. Die Karte kommt nur aus `GuideView.entities` (contracts 0.38.0) des Servers: Items als `ItemTooltip` mit Werten der Basis (Labels in `config/web/item-properties.json`, gelesen in `guide/item-properties.ts`; was die Basis nicht hat – fehlend oder 0 in PoBs Daten – hat keine Zeile, ein Bereich behält sein 0-Ende, Werte ohne Label zählt der Hinweis unter der Karte, außer die Config führt sie unter `hidden` (PoB-Felder ohne Kartenzeile wie Ward, Bewegungsmalus, Reichweite); „Base values“, sobald das Item Mods hat), Anforderungen, Implizite, Mods, Bild und Variante eines Uniques; Gems, Passives, Aszendenzen, Mods, Crafting-Aktionen und Klassen als `EntityTooltip` (Farbe je Knotenart und die Knotenarten, die eine Aszendenz-Karte listet, in `config/web/entity-cards.json`). Hat der Server keine Karte, bleibt der Name ohne Karte; unbekannte Entitäten bleiben markiert. Was der Daten-Release nicht beschreibt (Gem-Stats ganz oder teilweise, Passive ohne Text, Mod ohne Text), sagt die Karte. Spielbilder tragen den Credit aus `config/web/entity-cards.json` (ADR-0007). In interaktiven Elementen (Frage-`<summary>` der FAQ) steht der Name ohne Karte (`RichTextView cards={false}`). Die App hält unter der festen Leiste Platz über `--ef-hovercard-inset-top` (`src/app.css`). Die Hover-Karte eines Gear-Slots liegt immer in der obersten Ebene (`--ef-z-hovercard`), auch über der Detailkarte des gewählten Slots: Solange eine Zelle Hover oder Fokus hat, hebt `.gear-doll:has(…)` die ganze Puppe in diese Ebene.
- **Guide-Dateien** (`src/views/GuideFile.tsx`, `src/api/guide-file.ts`, F-20): Die Guide-Liste hat „Import a guide file“ (`POST /api/guides/import`; der Server prüft die Datei gegen `GuideFile` und nennt den Grund, wenn er sie ablehnt; die Liste lädt danach neu), jeder Guide „Save as guide file“ (`GET /api/guides/:id/file`, die Datei bleibt, wie der Server sie schrieb). So kommt ein Guide samt seinen gespeicherten PoB-Ergebnissen auf einen anderen Rechner.
- **Export** (`src/views/BuildFileExport.tsx`, F-12): Ist ein Guide fertig (`guide.ready` liefert die
  `guideId`), speichert „Save as .build file“ ihn über `GET /api/guides/:id/build-file` als Datei des
  Build Planners. Was das Release nicht kennt (`omitted`), steht als Hinweis unter dem Knopf; Fehler
  des Servers erscheinen mit seinem Text, dann wird nichts gespeichert.
- **Markdown-Export** (`src/views/MarkdownExport.tsx`, `src/api/markdown.ts`, F-12): Neben „Save as
  .build file“ (Guide-Kopf und fertiger Lauf im Live-Status) speichert „Export Markdown“ den Guide
  über `GET /api/guides/:id/markdown` als `.md`-Datei, Text unverändert wie vom Server. Der Dateiname
  kommt aus `Content-Disposition` (nur Buchstaben, Ziffern, Leerzeichen, `_ - .` und Endung `.md`),
  sonst `guide.md`. Während des Exports ist der Knopf gesperrt („Exporting…“); ein Fehler steht mit
  Code (`error.code`, z. B. `invalid_request`) und Text des Servers im Hinweis, dann wird nichts
  gespeichert. Gespeichert wird wie beim `.build`-Export über eine `blob:`-URL und einen
  `download`-Link; `ApiError` trägt dafür den optionalen Server-Code (`code`).
- **PoB-Code je Stufe** (`src/views/StagePobCode.tsx`, `src/api/pob-code.ts`, F-12): Jede Stufe hat
  „Get Path of Building code“ (`GET /api/guides/:id/stages/:key/pob-code?profile=…`, erst auf Klick,
  weil PoB dafür rechnet). Das Profil ist das der angezeigten Stufen-Zahlen (`shownCalc` in
  `guide/guide-stats.ts`), damit PoB dieselben Zahlen zeigt. Der Code steht in einem Lesefeld, „Copy code“ kopiert ihn; verweigert das Fenster
  die Zwischenablage, wird das Feld markiert (Ctrl+C). Fehler des Servers stehen mit seinem Text da.
- Im Nur-Katalog-Modus (`calcEngine: "none"`) ersetzt ein Hinweis das Planungsformular.

- **Referenz-Builds** (`reference/`, `evals/reference-builds/`): `pnpm dev:reference` startet das Fenster mit Hot Reload auf gespeicherten Guides samt PoB-Ergebnissen, ohne Server und PoB (`reference/reference-api.ts` beantwortet die Guide-API aus Dateien). Der Playwright-Test `reference-builds` öffnet jeden Guide; `REFERENCE_SHOTS=<Ordner>` schreibt Screenshots. Keine Pixel-Baseline.
  Item-Bilder: Die Referenz-Builds stammen aus r15, das keine `assets/items` hat. Mit `ASTROLABE_REFERENCE_RELEASE=<entpacktes Daten-Release ab r16>` liefert der Referenzmodus `/api/release-assets/assets/items/*` aus diesem Release und ergänzt `icon` der Gear-Karten über Basis-/Unique-ID (wie der Server in `guide-view.ts`). Die Bilder kommen nicht ins Repo (ADR-0007).

## Suche im Guide und Benachrichtigungen

- `views/GuideSearch.tsx` + `guide/find.ts`: Strg+K (und in der Desktop-App Strg+F) öffnet die
  Suche; sie markiert Treffer im DOM der Guide-Seite und nennt Stufen mit Treffern (`guide/stage-search.ts`).
  Mehr als 500 Treffer werden als „500+“ gezeigt.
- `live/useRunNotifications.ts`: ruft `window.astrolabe.notify(kind)`, wenn `noticeFor` (in
  `live/run-state.ts`) eine frische Änderung des Laufs meldet (fertig, Frage, Fehler). Gilt nur,
  solange die Seite „Plan with Claude“ offen ist. Details zum Main-Teil: `apps/desktop/README.md`.
