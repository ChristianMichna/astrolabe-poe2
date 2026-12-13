# Day-0-Ablauf: PoE2 1.0 am 11.12.2026

Was am Release-Tag passiert, wer was tut und woran man erkennt, dass es klappt.
Grundsatz aus dem Projektplan: Ein neuer Patch ist ein Daten-Release, kein
Code-Release. Fehlt ein passendes PoB-Release, gibt es für den Patch kein
Daten-Release; es gibt keine Workarounds (Christian, 26.11.2026).

Setzt den vorbereiteten PoB-Bump des Patch-Watchers voraus (PR „Patch-Watcher
bereitet PoB-Updates vor“, F-04) einschließlich des Installer-Builds bei
geändertem Pin.

## Bausteine

| Baustein | Wo | Was er tut |
|---|---|---|
| Patch-Watcher | `.github/workflows/patch-watch.yml`, stündlich geplant (in der Praxis seltener, siehe Bekannte Grenzen), von Hand startbar | Vergleicht den Patch des Update-Servers mit den Daten-Releases und das neueste PoB-PoE2-Release mit dem Pin. Öffnet/aktualisiert das Issue mit Label `patch-watch`. Bei neuem PoB-Release: Branch `pob-bump/<tag>` mit neuem Pin, neu aufgezeichneten Golden Builds, Vergleichstabelle und PR. |
| Generalprobe | `.github/workflows/data-release.yml`, nachts (`schedule`) oder von Hand mit `dry-run` | Baut das Daten-Release komplett gegen den gerade angekündigten Patch, inklusive Spieldaten, Item-Bildern, Katalog und Diff zum neuesten veröffentlichten Release, veröffentlicht aber nichts. |
| Daten-Release | `.github/workflows/data-release.yml`, von Hand von `main` | Veröffentlicht `poe2-<Spielversion>+r<n>` als Pre-Release. Unveränderlich. |
| Installer | `.github/workflows/desktop.yml`, bei Push auf `main` | Baut die App mit dem gepinnten PoB und veröffentlicht sie; die App holt sich das Update selbst (`electron-updater`). Läuft auch bei geändertem PoB-Pin. |
| Release-Sync in der App | `apps/desktop/src/main/data-sync.ts`, stündlich | Lädt neue Daten-Releases, prüft Prüfsummen, bietet einen Neustart an. |
| Nur-Katalog-Modus | Server (`calc-none.ts`) | Passt die PoB-Version der App nicht zum PoB, mit dem das Daten-Release gebaut wurde, rechnet die App nicht und zeigt „Catalog only“. Katalog und Guide-Prüfung laufen weiter. Tritt nur im Übergang von Fall B auf, nicht für einen Patch ohne PoB-Release. |
| Neuprüfung | Server (`GuideSweeper`) | Nach jedem neuen Daten-Release werden alle gespeicherten Guides gegen den Diff geprüft und in der Guide-Seite markiert. |

## Vorher (bis 10.12.)

1. Die Generalprobe läuft jede Nacht. Ein roter Lauf heißt: am Release-Tag
   bräche der Daten-Release-Lauf an derselben Stelle. Sofort beheben. Von Hand
   nur von `main` starten; auf einem anderen Branch wird der Build übersprungen.
2. Golden-Korpus breit halten (Ziel 20+ Builds, `evals/golden/`), damit ein
   PoB-Update Rechenänderungen sichtbar macht.
3. Geplante Workflows schaltet GitHub nach 60 Tagen ohne Aktivität ab. Im Tab
   „Actions“ prüfen, dass Patch-Watcher und Generalprobe zuletzt gelaufen sind.
4. Geplante Läufe von GitHub sind kein Zeitgeber: Zwischen dem 27. und 30.11.2026 kam der Watcher etwa alle 8 Stunden statt stündlich (10 Läufe in 3,5 Tagen). Am Release-Tag deshalb von Hand starten, nicht auf den Zeitplan warten.
5. Repo-Einstellung prüfen: Settings > Actions > General > „Allow GitHub
   Actions to create and approve pull requests“. Ohne sie legt der Watcher nur
   den Branch an und schreibt den Vergleichslink ins Issue.

## Am Release-Tag

Zuerst den Watcher von Hand starten (`gh workflow run patch-watch.yml` oder Actions > Patch watch > Run workflow) und danach jedes Mal, wenn sich etwas ändern kann: beim Spielpatch, beim PoB-PoE2-Release und nach jedem Merge, der den Pin berührt. Der Lauf dauert wenige Minuten. Die „stündlichen“ Läufe unten sind der Sollwert, nicht die Zusage von GitHub.

Die Reihenfolge hängt davon ab, wann PoB-PoE2 sein 1.0-Release veröffentlicht.

### Fall A: Spielpatch ist da, kein neues PoB-Release

1. Der Watcher öffnet das Issue „New game patch or PoB release to handle“ und
   fragt nach den Release Notes des gepinnten PoB.
2. Deckt das gepinnte PoB den Patch ab (kleiner Hotfix, Pin früher angehoben):
   „Data release“ mit der neuen Spielversion starten, weiter wie Fall B ab
   Schritt 4. Das Issue schließt sich beim nächsten Lauf des Watchers.
3. Deckt es ihn nicht ab (der Normalfall für 1.0): kein Daten-Release
   veröffentlichen, es trüge die PoB-Daten des alten Patches. Die App bleibt
   auf dem bisherigen Release und rechnet weiter mit den Daten des alten
   Patches. Der stündliche Watcher legt dafür den Patch-Hinweis
   (`game-patch-notice`) ab; die App zeigt das Banner „Game patch X is out“
   (Grund `awaiting-pob`), solange ihr Daten-Release älter ist. Neue Guides für
   1.0 gibt es erst mit Fall B.
4. Optional die Generalprobe von Hand mit `dry-run` gegen den neuen Patch
   starten: Sie zeigt, ob Spieldaten-Extraktion und dat-Schema mit 1.0
   zurechtkommen, bevor PoB nachzieht.

### Fall B: PoB-Release für 1.0 ist da

1. Beim nächsten Lauf des Watchers (von Hand gestartet, sonst nach Zeitplan) baut er PoB und rechnet die
   Golden Builds (bis zu 40 Minuten), dann legt er `pob-bump/<tag>` und den PR
   an und kommentiert das Issue mit der Vergleichstabelle. Rechnen mit bis zu
   zwei Stunden ab dem PoB-Release, wenn der Watcher rechtzeitig läuft (Start von Hand, s. o.).
2. Im PR prüfen:
   - Tabelle der Golden Builds gegen die Release Notes von PoB. Jede Änderung
     muss sich erklären lassen; Unerklärliches upstream melden.
   - Braucht das neue PoB eine neuere LuaJIT (`LUAJIT_REF` in
     `tools/setup_pob.sh`, „update together“)? Schlägt `tools/setup_pob.sh` im
     Lauf fehl, dort anheben.
   - CI und Golden Builds auf dem Branch grün (der Watcher startet beide).
3. PR mergen. Der Installer-Workflow baut die App mit dem neuen PoB, die
   installierten Apps aktualisieren sich selbst.
4. Workflow „Data release“ von `main` starten: `game-version` = der Patch aus
   dem Issue, `revision` = 1 (bzw. die nächste freie), `previous-tag` = das
   letzte Daten-Release. Der Lauf bricht ab, wenn die Spielversion nicht zum
   gelesenen Patch passt.
5. Die Apps laden das Release innerhalb einer Stunde und bieten den Neustart
   an. Bis Installer und Daten zusammenpassen, zeigt eine App „Catalog only“;
   das ist erwartet.
6. Gespeicherte Guides werden automatisch gegen den Diff geprüft und in der
   Guide-Seite markiert.

### Fall C: Hotfixes

- Neuer Spielpatch (neue Spielversion): wie Fall A; deckt das gepinnte PoB ihn
  ab, ist es Fall A Schritt 2, sonst Fall A Schritt 3 bis zum nächsten
  PoB-Release.
- Neues PoB-Fix-Release für dieselbe Spielversion: wie Fall B, aber das
  Daten-Release bekommt dieselbe Spielversion und die nächste Revision.
- Fehler in einem veröffentlichten Daten-Release: Daten-Releases sind
  unveränderlich; behoben wird mit der nächsten Revision, nie durch
  Überschreiben.

## Danach

- Beispiel-Guides und Referenz-Builds neu erzeugen (`tools/make-guide-file.mjs`,
  `tools/make-reference-builds.mjs`), sobald ein Lauf auf dem neuen Release
  alle Gates besteht.
- G4/G5 leiten ihre Schwellen aus Messwerten ab; neue Messungen nach dem Patch
  ändern sie ohne Code-Änderung.
- Preise: Die Liga ist die aktuelle Challenge-Liga von poe.ninja; neue
  Ligen erscheinen dort erst nach dem Start.

## Generalprobe lokal (durchgespielt am 30.11.2026)

Alles außer den GitHub-Teilen lässt sich ohne Netz zum Update-Server auf einem
Rechner nachspielen. Gemessen auf dem Cloud-Container, PoB-Paar 0.22.0 (alt)
und 0.23.1 (Pin), Daten-Release r19 als Ausgang.

| Schritt | Befehl | Dauer | Ergebnis |
|---|---|---|---|
| Snapshot je PoB-Version | `astrolabe-data snapshot --pob-home <home>` | je 16 s | echter Unterschied: Gems, Uniques, Mods |
| Katalog + Diff | `astrolabe-data catalog`, `catalog-diff` | 3 s + 1 s | Diff 0.22.0→0.23.1: 4 Gems, 15 Uniques geändert, nichts entfernt |
| Golden-Vergleich | `python tools/golden_builds.py compare --pob-home <home>` | 55 s (25 Builds) | 1 Build mit anderen Werten, 0 nicht gerechnet |
| Bump vorbereiten | `pob-pin`, `golden_builds.py record --pob-update`, `git diff` | 58 s | Patch besteht `tools/check_bump_patch.py` |
| Neuer Patch simuliert | `node tools/simulate-patch.mjs` + `catalog-diff` | unter 5 s | Release `poe2-1.0.0.1+r1` mit entfernten/geänderten Einträgen |
| Neuprüfung (Server-Start) | `apps/server/dist/main.js --releases-dir …` | 1 s bis zum Urteil | Lightning Arrow `broken` (Gem und Unique entfernt, Mod geändert), Boneshatter `unaffected` und mit laufendem Katalog angezeigt (`carriedOver`) |
| Neumessung mit anderem PoB | gleicher Start, Release mit anderer `pobVersion` | ca. 45 s je Guide (12 Rechnungen) | Urteil `current`, Fehler sichtbar, nie still |
| Neuer Lauf auf dem neuen Release | `POST /api/runs` | sofort | Lauf entsteht; ein Request mit der alten Release-ID wird mit `invalid_request` abgelehnt |

Ablauf zum Nachspielen (alles unter einem Scratch-Ordner, nichts davon ins Repo):

1. Zweites PoB bereitstellen: `.pob` kopieren, im Ordner `PathOfBuilding-PoE2`
   `git fetch --depth 1 origin tag v0.22.0 && git checkout FETCH_HEAD`.
2. Das veröffentlichte Release als Ausgang holen (`gh api` auf das Asset
   `catalog-poe2-<version>-r<n>.tar.gz`, entpacken nach `<releases>/<Release-ID>`).
3. Synthetischen Nachfolger bauen:
   `node tools/simulate-patch.mjs <alt> <neu> --game-version 1.0.0.1 --pob-version 0.23.1 --remove gem:<id> --touch mod:<id>`,
   danach `astrolabe-data catalog-diff <alt> <neu>`. Mit `--pob-version` höher
   als das eigene PoB lässt sich der Nur-Katalog-Modus testen, mit einer
   anderen echten Version (zweites PoB als `--pob-root`, Ordner mit `.pob` und
   Link auf `config`) die Neumessung.
4. Server mit `--catalog <neu> --releases-dir <releases> --calc pob` starten,
   die Beispiel-Guides per `POST /api/guides/import` einspielen, dann
   `GET /api/guides/patch-status` lesen.

Befunde der Probe:

- Nichts davon brach ab. Einziger Fehler im Probelauf war meine Simulation (das
  Mechanik-Index-Dokument trug noch die alte Release-ID, der Server lehnte es
  ab und lud es nicht); das Skript schreibt es jetzt mit um. Ein echtes
  Daten-Release baut den Index mit der eigenen ID.
- Im Nur-Katalog-Modus schrieb die Neumessung je Guide eine Warnung mit
  Stacktrace, obwohl der Zustand erwartet und in der App sichtbar ist. Jetzt
  eine Info-Zeile ohne Stack (andere Fehler bleiben Warnungen).
- Die Neumessung braucht nur dann eine PoB-Version, wenn Release und
  gespeicherter Guide verschiedene haben; bei gleicher entfällt sie, auch
  wenn sich Katalogeinträge ändern (dann entscheidet allein der Diff).
- Das Urteil `broken` nennt je entferntem oder geändertem Eintrag alle Stellen
  im Guide und die betroffenen Stufen; ein entfernter Eintrag blockiert das
  Mitnehmen des Guides (kein `carriedOver`), der Guide muss neu erzeugt werden.

Nicht nachspielbar (und woran man es sieht):

- Spieldaten-Extraktion vom Update-Server (`gamedata`, Item-Bilder): läuft nur
  in CI. Die nächtliche Generalprobe deckt sie ab und war zuletzt grün
  (30.11.).
- Die GitHub-Hälfte des PoB-Bumps (`bump-publish`: Branch, PR, Issue-Kommentar,
  Start der Workflows) ist noch nie gegen ein echtes neues PoB-Release gelaufen.
  Lokal geprüft sind alle Schritte davor und der Patch-Check. Erwartung am Tag:
  Branch `pob-bump/<tag>` erscheint binnen einer Stunde nach dem PoB-Release; wenn
  nicht, im Lauf „Patch watch“ den Job `bump-prepare` ansehen und den Bump von
  Hand machen (siehe Fall B Schritt 2: `pob-pin`, `setup_pob.sh`,
  `golden_builds.py compare`, `record --pob-update`).
- Installer, Auto-Update und Daten-Download in der Windows-App: CI baut und prüft
  den Installer (`desktop.yml`); das Verhalten auf einem echten Windows-Rechner
  ist nicht Teil der Probe.
- Ein vollständiger Guide-Lauf mit Claude: ein Lauf samt Critic-Runden braucht
  etwa 1 bis 2 Stunden (Erfahrung der Beispiel-Guides, 30.11.). Für die erste
  Stunde nach dem Release also nicht mit neuen 1.0-Guides rechnen.

## Bekannte Grenzen

- **Pin auf einem dev-Commit (seit 13.12.2026, Christian):** `tools/setup_pob.sh` zeigt
  auf Commit `868135a` des PoB-`dev`-Branches (Manifest meldet weiter 0.25.0, enthält aber
  1.0-Daten und Cyclone), bis ein offizielles Release erscheint. Der Watcher bumpt nicht auf
  ein Release zurück, das der Pin schon enthält (`isPinAheadOfRelease`); erscheint ein
  Release, das er nicht enthält, läuft der Bump wie in Fall B und stellt auf das Release um.
  Nach dem Merge das Daten-Release neu bauen (Fall B Schritt 4, nächste Revision), weil die
  Version „0.25.0“ nicht mehr zwischen altem und neuem PoB unterscheidet.
- GitHub führt geplante Workflows nicht pünktlich aus. Gemessen (27. bis 30.11.2026): Der Patch-Watcher (Zeitplan `17 * * * *`) lief 10-mal in rund 3,5 Tagen. Das Banner in der App („Game patch X is out“) hängt an der Meldung dieses Watchers und kommt deshalb am Release-Tag verspätet, solange niemand ihn von Hand startet.
- Ohne PoB-Release für 1.0 bleibt die App auf dem alten Patch. Sie sagt das mit
  dem Banner, rechnet aber weiter mit den alten Daten und erzeugt Guides für
  den alten Patch.
- Eine reine Umbenennung ohne ID-Wechsel gilt der Neuprüfung als `changed`.
- Ob PoB 1.0 rechtzeitig erscheint, liegt nicht bei uns. Der Nur-Katalog-Modus
  ist dafür gebaut.
