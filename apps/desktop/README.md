# @astrolabe/desktop

Electron-Hülle der lokalen Windows-App (ADR-0004, F-13/F-05). Sie startet den
lokalen Server (`apps/server`) im selben Prozess, zeigt das Frontend
(`apps/web`) an, verbindet Claude und installiert und aktualisiert sich selbst.
Der Kern (`contracts`, `server`, `calc`, `ui`) kennt Electron nicht.

## Aufbau

| Datei                                    | Aufgabe                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/main.ts`                       | Start: Fenster, Protokoll, IPC, Server, Updates (dünner Kleber, nicht unit-getestet)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/main/app-protocol.ts`               | `astrolabe://app/`: liefert das Frontend und leitet `/api/*` mit Token an den Server                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/main/security.ts`                   | CSP, erlaubte Ursprünge und Schemas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/main/ipc-handlers.ts`               | Aktionen des Fensters („Plan with Claude", Befehl kopieren, Erweiterung, Update)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/services.ts`                   | startet `startServer` und prüft den Health-Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/resources.ts`                  | Ordnerlayout (installiert / Entwicklung), Wahl des Daten-Release                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/data-sync.ts`                  | sucht neue Daten-Releases (GitHub Releases), installiert sie über `@astrolabe/release-sync` nach `<userData>/data-releases/<Release-ID>/`; neu geladene Daten gelten nach einem Neustart. Lädt außerdem die Release-Kette nach, die die Patch-Prüfung älterer Guides liest: alle angebotenen Releases vom ältesten Guide-Release bis vor das laufende, soweit der Server sie nicht schon lesen kann (`planNeededReleases`; das mitgelieferte zählt nicht, sobald ein neueres läuft). Neuere Guide-Releases werden nie geladen, sie würden sonst beim nächsten Start zum laufenden Release. Fehler beim Nachladen gehen einzeln mit Ursache ins Log und ändern den Datenstatus nicht. Danach wartet `src/main/guide-recheck.ts`, bis keine Prüfung mehr läuft (`dataSync.guideRecheck` in `config/desktop/desktop.json`), und stößt die Patch-Prüfung neu an, damit ältere Guides mit den aktuellen Daten angezeigt werden (F-19) |
| `src/main/updater.ts`                    | `electron-updater` → Status; Installation erst nach fertigem Download                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/preload.ts`, `src/shared/bridge.ts` | schmale Brücke `window.astrolabe` (Vertrag in `bridge.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `electron-builder.yml`, `scripts/`       | Installer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Einstellungen (Port, Fenstergröße, Claude-Link, Startsatz, Update-Takt) stehen
in `config/desktop/desktop.json`.

## Sicherheit

- Das Fenster lädt über ein eigenes Protokoll (`astrolabe://app/`), nicht über
  `file://` oder einen Webserver. `/api/*` leitet die Hülle an den lokalen Server
  weiter und setzt dabei das **Zugriffstoken**. Die Seite kennt das Token nie,
  und `/mcp` ist über das Fenster nicht erreichbar.
- Weitergeleitet werden nur ausgewählte Header. Zum Server: `content-type`,
  `accept`, `last-event-id` (plus Token). Zurück ins Fenster: `content-type`,
  `cache-control` und `content-disposition`, Letzteres nur in der Form
  `attachment; filename="<A-Za-z0-9_->.md|.build"` (Stamm höchstens 200
  Zeichen). Jeder andere Wert wird verworfen und protokolliert; der Export
  speichert dann unter dem Standardnamen.
- `contextIsolation`, `sandbox`, kein Node im Fenster, `will-navigate` und
  `window.open` nur auf die eigene App, keine Berechtigungen (Kamera, Standort
  …), Netzanfragen nur an die App und den lokalen Server. CSP: nur eigene
  Skripte und Stile, `connect-src 'self'`.
- IPC nimmt nur Aufrufe von Frames mit App-Ursprung an und prüft Argumente.
  `shell.openExternal` öffnet nur Schemas aus der Konfig (`claude:`).
- Der Server lauscht nur auf `127.0.0.1`; eine zweite App-Instanz startet nicht
  (Einzelinstanz), damit sie nicht um den Port kämpft.
- Der Claude-Code-Befehl mit Token geht aus der Hülle direkt in die
  Zwischenablage und wird nicht an die Seite zurückgegeben.

## „Plan with Claude"

1. Frontend → Ansicht **Plan**: Skill-Idee und Vorlieben → `POST /api/runs`
   (Formular ist minimal; die volle Eingabe folgt mit F-05).
2. Knopf **Plan with Claude**: Die Hülle holt einen Sitzungscode vom Server,
   legt den Startsatz in die Zwischenablage und öffnet Claude Desktop
   (`desktopUrl` in der Konfig). Klappt das Öffnen nicht, steht das im Fenster;
   der Satz liegt trotzdem in der Zwischenablage.
3. **Install Claude extension** kopiert die mitgelieferte `astrolabe.mcpb` nach
   `Dokumente\Astrolabe` und zeigt sie im Explorer (Windows hat keine Zuordnung für
   `.mcpb`, ein Öffnen brächte nur den „Öffnen mit“-Dialog); installiert wird sie in
   Claude Desktop unter Settings > Extensions (Datei ins Fenster ziehen).
   **Copy Claude Code command** kopiert `claude mcp add …`.
4. Der Live-Status kommt aus dem Event-Stream des Laufs (SSE) und zeigt Phase,
   aktuelle Aufgabe, zurückgeschickte Antworten, Rechnungen, Fragen.

**Ungeprüft:** ob Claude Desktop unter Windows den Link `claude://` annimmt, ist
nicht gegen eine Installation getestet (hier gibt es kein Windows). Der Link
steht in der Konfig und lässt sich ändern.

## Nur-Katalog-Modus

Gibt es für das geladene Daten-Release noch keine passende PoB-Version, meldet
der Server `calcEngine: "none"` mit `catalogOnlyReason` im Health-Check
(`src/main/services.ts` prüft beides gemeinsam). Das Fenster zeigt dann das
Badge „Catalog only“ und statt des Planungsformulars einen Hinweis; Katalog und
die Prüfung gespeicherter Guides laufen weiter.

## Entwickeln und Bauen

```bash
pnpm --filter @astrolabe/web build && pnpm --filter @astrolabe/desktop dev
```

`dev` baut die Hülle und startet Electron. Ohne Daten-Release endet der
Serverstart mit einer klaren Meldung im Fenster; dann
`ASTROLABE_DATA_RELEASE=<Ordner mit manifest.json>` setzen (z. B.
`data-snapshots/current/catalog` aus der Daten-Pipeline).

Installer (Windows):

```bash
pnpm build
pnpm --filter @astrolabe/mcp-bridge pack:mcpb
cp -r <Daten-Release> apps/desktop/data-release
pnpm --filter @astrolabe/desktop dist     # → apps/desktop/release/Astrolabe-Setup-<version>.exe
```

`scripts/stage.mjs` bricht mit einer Anleitung ab, wenn etwas fehlt (Frontend,
`.mcpb`, Daten-Release). In CI baut `.github/workflows/desktop.yml` das
automatisch: bei PRs als Artefakt zum Ausprobieren, per „Run workflow" mit
`publish` als GitHub-Release.

## Auto-Update

`electron-updater` prüft GitHub Releases (15 s nach dem Start, dann stündlich,
einstellbar), lädt im Hintergrund und installiert nur per Knopf
„Update to … restart now" in der Kopfzeile. Die Kopfzeile zeigt immer die laufende Version
(„up to date", Download-Fortschritt, Fehler mit Retry) und den Knopf „Check for updates". Fehler erscheinen als Status, nie still.
Für ein Release: Version in `apps/desktop/package.json` erhöhen, dann den
Workflow mit `publish` starten.

## Windows-Warnung (keine Signatur)

Der Installer ist **nicht signiert**. Beim ersten Start zeigt Windows
SmartScreen „Der Computer wurde durch Windows geschützt": **Weitere
Informationen → Trotzdem ausführen**. Das gilt für jeden neuen Installer, bis
er genug Verbreitung hat oder signiert wird. Updates prüft `electron-updater`
über den Hash in `latest.yml` aus demselben GitHub-Release; ohne Signatur
schützt das nicht gegen ein manipuliertes Release-Konto. Eine Signatur
(Zertifikat, Azure Trusted Signing) ist ein eigener Schritt.

## Offen

- **PoB-Rechendienst**: Der Installer bringt PoB (ohne Bilder und Texturen), `luajit.exe`, die
  Worker-Lua-Datei, `config/calc`, `config/calc-profiles` und `config/optimizer` mit
  (`extraResources`, `.github/workflows/desktop.yml` holt PoB und baut `luajit.exe` mit MSVC). Beim Start
  prüft die App `pob/PathOfBuilding-PoE2/src/HeadlessWrapper.lua` (in der Entwicklung `.pob/` nach
  `tools/setup_pob.sh`): ist PoB da, startet der Pool (`calcEngine: "pob"`); fehlt es ganz, läuft die App mit
  `calc-fake` und sagt das („PoB offline"). Startet ein vorhandenes PoB nicht, bricht der Start mit dem Fehler
  ab, es gibt keinen stillen Rückfall auf Fantasiewerte. Ungeprüft: ein Lauf des installierten Programms auf
  einem Windows-PC (nur der CI-Build deckt die Pakete ab). Der Pool ist im CJS-Bundle geprüft
  (`WORKER_LUA` ist dort `undefined`, der Pfad kommt aus `AppDirs.calcWorkerLua`).
- **Daten-Releases nachladen** (ADR-0004 Punkt 5): Die App findet heruntergeladene
  Releases schon (`<userData>/data-releases/`), der Download selbst fehlt noch.
- Windows-Verhalten (Installer, SmartScreen, Update, `claude://`) ist hier nur
  durch den CI-Build gedeckt, nicht durch einen Lauf auf einem Windows-PC.

## Neue Patches: Daten-Releases (F-01)

Ein neuer Spielpatch ist ein Daten-Release, kein App-Update. Die App prüft stündlich
(`dataSync` in `config/desktop/desktop.json`: Repo, Pre-Releases, Takt, Hosts, Größengrenzen), lädt ein neueres
Release, prüft Prüfsumme, Manifest und Shard-Hashes und legt es atomar ab. Der Server liest den Katalog beim
Start; das Fenster zeigt „New game data … restart“, der Knopf startet die App neu. Beim Start gewinnt das neueste
Release aus Downloads und mitgeliefertem Release (nach Spielversion und Revision). Fehler stehen als „Game data check
failed“ im Fenster und im Log; nichts wird still übersprungen. Derselbe Ordner ist `releasesDir` des Servers, aus dem
`guide_revalidate` die Release-Kette liest.

Netz: Die Datenprüfung läuft in einer eigenen Sitzung (`astrolabe-data-sync`) mit eigenem Filter, der nur
`api.github.com` und die konfigurierten Download-Hosts (https) zulässt; die Sitzung des Fensters bleibt
geschlossen. Abfragen haben Zeitgrenzen (`listTimeoutSeconds`, `installTimeoutMinutes`) und werden beim Beenden
abgebrochen. Ein bereits installiertes, wartendes Release bleibt auch dann sichtbar, wenn eine spätere Prüfung
fehlschlägt. Kein Rückfall auf ein älteres Release, wenn das neueste nachträglich beschädigt wird (Folgeaufgabe).

**Neuer Spielpatch ohne Daten-Release** (Day 0): `src/main/patch-check.ts` liest im selben Takt und in derselben
Sitzung den Patch-Hinweis des Patch-Watchers (`dataSync.patchNotice`: Tag und Datei wie in
`config/data-pipeline/watch.json`, ein Test hält beide gleich; `maxBytes`, `maxAgeHours`) über
`fetchPatchNotice` aus `@astrolabe/release-sync` und vergleicht ihn mit dem Daten-Release des laufenden Servers
(`patchVerdictOf`). Ergebnis ist `AppStatus.patch`: `behind` mit Grund (`awaiting-pob`, `awaiting-data-release`,
`available`, `restart`), `current`, `unknown` (Server läuft nicht, noch kein Hinweis veröffentlicht), `stale`
(Hinweis älter als `maxAgeHours`) oder `failed`. Ein Fehler wird nie zu `current`. Wird ein Daten-Release für den
Patch installiert, wechselt das Banner ohne neue Abfrage auf „restart“; „Check for game data“ prüft den Hinweis
mit. Die App fragt nie den Spielserver.

**Beispiel-Guides** (F-20): Der Installer bringt `examples/guides/` als `example-guides/` mit (`extraResources`); `AppDirs.exampleGuidesDir` reicht den Ordner an den Server, der die Guide-Dateien beim Start einspielt, soweit er sie noch nicht kennt.

**Marktpreise und Crafting-Simulator** (F-14): Der Installer bringt `config/crafting` und `config/economy` mit; `AppDirs` nennt die Pfade, `startServices` reicht sie an den Server (`craftConfigPath`, `economy`). Damit gibt es in der App `craft_simulate` und `economy_price`; Preise kommen nur von poe.ninja (identifizierbarer User-Agent aus `config/economy`), Cache und Preisbücher liegen in `<userData>/economy/`. `economy.enabled` in `config/desktop/desktop.json` schaltet die Preise ab; dann bleiben Crafting-Kosten „unkalibriert“. Beim Start wird nichts abgerufen, die Abfrage passiert erst, wenn ein Lauf eine Liga nennt.

**Synergie-Kandidaten** (F-26, ADR-0008): Der Installer bringt `config/synergy` mit; `AppDirs.synergyConfigPath` zeigt auf `config/synergy/candidates.json`, und `startServices` reicht den Pfad als `synergyConfigPath` an den Server. Damit liefert `synergy_lookup` in der App Kandidaten aus `packages/synergy`, sofern das Daten-Release einen Mechanik-Index hat. Ist die Datei unlesbar oder ungültig, startet der Server nicht und die App zeigt den Fehler.

**Upgrade-Pfade im Build-Review** (F-18): Der Installer bringt `config/review` mit; `AppDirs.reviewConfigPath` zeigt auf `config/review/upgrades.json`, `startServices` reicht den Pfad als `reviewConfigPath` an den Server. Damit bietet die Import-Seite „Find upgrades“ an. Ist die Datei unlesbar oder ungültig, startet der Server nicht und die App zeigt den Fehler.

**Neu messen nach einem PoB-Update** (F-19): `AppDirs.remeasureConfigPath` zeigt auf `config/calc/remeasure.json` (liegt mit `config/calc` im Installer), `startServices` reicht den Pfad als `remeasureConfigPath` an den Server. Damit misst die Patch-Prüfung gespeicherte Guides neu, wenn nur Path of Building gewechselt hat, und markiert Abweichungen über der Toleranz als veraltet. Ist die Datei unlesbar oder ungültig, startet der Server nicht und die App zeigt den Fehler.

**Synergie-Messung in S7** (F-26): `AppDirs.synergyDiscoveryConfigPath` zeigt auf `config/synergy/discovery.json`, `startServices` reicht ihn als `synergyDiscoveryConfigPath` an den Server. Damit misst S7 die Synergie-Kandidaten des Zielbuilds mit PoB; ohne die Option meldet S7, dass keine Synergie-Bibliothek geladen ist. Ist die Datei unlesbar oder ungültig, startet der Server nicht.

## Updates, Release und Selbsttest (F-09)

- **Auto-Update:** Jeder Push auf `main` (außer reinen Doku-/Agent-/Eval-/Fremd-Workflow-Änderungen,
  `paths-ignore` in `desktop.yml`; also auch Änderungen in `packages/**`) baut in `desktop.yml` den
  Installer, prüft ihn (siehe unten) und veröffentlicht ihn als GitHub-Release `v<major>.<minor>.<Lauf-Nr.>`
  (kein Pre-Release; Daten-Releases sind Pre-Releases und stören nicht). Die installierte App
  fragt über `electron-updater` das neueste Release ab (15 s nach dem Start, danach stündlich),
  lädt es im Hintergrund und bietet „Restart to update“ an. Das Repository ist öffentlich, es
  braucht keinen Token. Neue Spieldaten kommen getrennt über Daten-Releases (`data-sync.ts`).
- **Selbsttest (`e2e/run.ts`, Job „Windows end-to-end“):** installiert den echten Installer still
  auf einem sauberen Windows-Runner, startet die App, liest den Status über das Fenster
  (Playwright per DevTools-Port; die Fuses erlauben kein Playwright-Electron), packt die mitgelieferte
  `astrolabe.mcpb` aus und startet sie wie Claude Desktop (Manifest, `${__dirname}`, Objekt-Argumente
  als JSON-Strings, Windows-Pfade). Geprüft werden: Dateien der Installation, gebündeltes Daten-Release,
  Start mit echtem PoB, „Install Claude extension“, Tool-Liste, Katalogsuche, `forge_attach`, eine
  echte PoB-Berechnung und eine zurückgewiesene `forge_submit`-Antwort als String. Screenshots und
  Logs liegen im Artefakt `e2e-windows`. Lokal (Windows):
  `pnpm --filter @astrolabe/desktop e2e:windows <Astrolabe-Setup.exe> <Ausgabeordner>` mit
  `EXPECT_DATA_RELEASE_ID=poe2-<Version>+r<n>`.
- **Release-Gate:** Der Job „Publish release“ läuft nur, wenn „Windows end-to-end“ und der lokale Update-Check grün sind.
  Der Selbsttest endet mit zwei weiteren Beenden-und-Starten-Zyklen (kein `Astrolabe.exe` darf zurückbleiben, jeder
  Start muss allein antworten, Schutz gegen Fehler wie den Startabsturz in v0.1.256) und einer stillen Deinstallation.
- **Update-Test (`e2e/update.ts`):** installiert das vorige App-Release, lässt die App die neue Version
  finden, laden, prüfen (SHA-512 aus `latest.yml`) und per „Restart to update“ installieren, und startet
  sie als neue Version. Job „Windows update check (local feed)“ läuft in jedem PR gegen einen lokalen
  Webserver mit dem neuen Build (der Server liefert keine Blockmap, der Updater lädt die ganze Datei);
  Job „(GitHub release)“ läuft nach dem Veröffentlichen gegen die echte Quelle.
  Nach „Restart to update“ wartet der Test, bis der Update-Installer (`Astrolabe-Setup-*.exe`) beendet ist
  und die von ihm gestartete App läuft, beendet diese und wartet, bis kein `Astrolabe.exe`/`luajit.exe`
  mehr läuft; erst dann startet er die neue Version selbst. Eine App, die der Installer später startet,
  hielte sonst die Single-Instance-Sperre, der Teststart gäbe nur an sie ab und der DevTools-Port öffnete
  nie. Endet der Teststart vor dem Port, schlägt der Schritt sofort fehl, mit laufenden Prozessen und
  dem App-Log (`app-old.log`, `app-new.log` im Artefakt).
  Ohne früheres Release wird der Test mit Warnung übersprungen.
- **Aufgezeichneter Guide:** `e2e/fixtures/guide-file.json` ist das Ergebnis eines echten Laufs (Boneshatter, r14). Der Windows-Test startet die App auf diesem Daten-Release, spielt die Datei ein, öffnet die Guide-Seite (Screenshot `04-guide.png`) und speichert die `.build`-Datei (`guide.build` im Artefakt). Ein vollständiger Lauf S0 bis S11: `e2e/recording.ts` spielt die Aufzeichnung eines echten Laufs
  (`e2e/fixtures/run-recording.json`) gegen die App ab, mit echtem PoB und allen Gates; nur die Entscheidungen
  (Antworten von Claude, Aktionen des Spielers) sind fest. Aufnehmen auf dem PC, auf dem der Lauf fertig wurde:
  `node --experimental-strip-types e2e/record.ts <runId>` oder `--from <run.json>` (liest das Token aus `%APPDATA%\\Astrolabe`), die Datei
  nach `e2e/fixtures/run-recording.json` legen und committen. Ohne die Datei wird der Schritt mit Warnung
  übersprungen und als „skipped“ im Ergebnis geführt. Die Aufzeichnung wird auch auf einer anderen Revision derselben
  Spielversion abgespielt (`retargetRecording`; fehlende Ids scheitern an G1); für einen anderen Patch muss sie
  neu aufgenommen werden. Zitiert eine Antwort eine Messung, die Claude selbst mit `calc_evaluate` gemacht hat (nicht Teil des Laufs), kennt die Aufzeichnung ihr Profil nicht: sie bekommt das erste Profil des Zielbuilds (`calcProfilesAssumed`, `record.ts` warnt) und wird beim Abspielen auf die Messung der Aufgabe für dieses Profil umgebunden. Die Wiedergabe läuft nachts (Zeitplan in `desktop.yml`) und auf
  Wunsch („Run workflow“ mit `full-run`), nicht in jedem PR: die Baumsuche (S5) rechnet echt und braucht Stunden.

## Diagnose, Benachrichtigungen und Guide-Suche

- **Logdatei**: Alles, was die Logger auf stderr schreiben, landet zusätzlich in
  `%APPDATA%\Astrolabe\logs\astrolabe.log`. Ab `diagnostics.maxLogKilobytes` wandert die Datei
  nach `astrolabe.1.log` (höchstens doppelt so viel liegt auf der Platte). Schlägt das
  Schreiben fehl, steht das einmal auf stderr und das Loggen in die Datei endet.
- **Hilfe → Copy diagnostics** (Menü mit Alt): legt Versionen, App-Status, die lokale Telemetrie der letzten drei Läufe (`/api/telemetry/report`, siehe Server-README) und das Ende des Logs
  (`diagnostics.reportLogKilobytes`) in die Zwischenablage. Zugangstoken, E-Mail-Adressen und der
  Benutzerordner werden vorher entfernt (`redact`). **Hilfe → Open log folder** öffnet den Ordner.
- **Windows-Benachrichtigung**: Die Seite meldet über `notify(kind)`, dass ein Lauf fertig ist,
  fehlschlug oder Claude eine Frage hat (`noticeFor` in `apps/web/src/live/run-state.ts`; nur
  Änderungen, die jünger sind als `freshSeconds`, damit ein Neuladen nichts doppelt meldet). Den
  Text legt der Main-Prozess fest; angezeigt wird nur bei nicht fokussiertem Fenster, ein Klick
  holt es nach vorn. Abschaltbar mit `notifications.enabled` in `config/desktop/desktop.json`.
- **Suche im Guide**: Strg+F (in der Desktop-App) und Strg+K öffnen die Suchleiste, Enter springt
  zum nächsten Treffer, Esc schließt. Markiert wird, was die Seite zeigt; weil nur die gewählte
  Stufe im DOM liegt, nennt die Leiste zusätzlich die anderen Stufen mit Treffern (Klick wechselt).
