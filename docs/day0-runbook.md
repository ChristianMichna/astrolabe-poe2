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
| Patch-Watcher | `.github/workflows/patch-watch.yml`, stündlich | Vergleicht den Patch des Update-Servers mit den Daten-Releases und das neueste PoB-PoE2-Release mit dem Pin. Öffnet/aktualisiert das Issue mit Label `patch-watch`. Bei neuem PoB-Release: Branch `pob-bump/<tag>` mit neuem Pin, neu aufgezeichneten Golden Builds, Vergleichstabelle und PR. |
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
4. Repo-Einstellung prüfen: Settings > Actions > General > „Allow GitHub
   Actions to create and approve pull requests“. Ohne sie legt der Watcher nur
   den Branch an und schreibt den Vergleichslink ins Issue.

## Am Release-Tag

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
   Patches. **Sie zeigt dabei keinen Hinweis**, dass ein neuer Patch draußen
   ist (siehe Bekannte Grenzen). Neue Guides für 1.0 gibt es erst mit Fall B.
4. Optional die Generalprobe von Hand mit `dry-run` gegen den neuen Patch
   starten: Sie zeigt, ob Spieldaten-Extraktion und dat-Schema mit 1.0
   zurechtkommen, bevor PoB nachzieht.

### Fall B: PoB-Release für 1.0 ist da

1. Beim nächsten stündlichen Lauf des Watchers baut er PoB und rechnet die
   Golden Builds (bis zu 40 Minuten), dann legt er `pob-bump/<tag>` und den PR
   an und kommentiert das Issue mit der Vergleichstabelle. Rechnen mit bis zu
   zwei Stunden ab dem PoB-Release.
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

## Bekannte Grenzen

- Die App erkennt einen neuen Spielpatch nicht selbst. Solange es dafür kein
  Daten-Release gibt (Fall A Schritt 3), zeigt sie Guides auf dem Stand des
  alten Patches ohne Hinweis (Lückenliste, Folgeaufgabe).
- Das Neumessen gespeicherter Guides mit einer neuen PoB-Version fehlt noch;
  die Neuprüfung vergleicht Katalog-Diffs (Lückenliste P2-6).
- Ob PoB 1.0 rechtzeitig erscheint, liegt nicht bei uns. Der Nur-Katalog-Modus
  ist dafür gebaut.
