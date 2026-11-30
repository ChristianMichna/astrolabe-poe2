# Golden Builds

Feste Sammlung von PoE2-Builds mit Sollwerten. Die Sollwerte hat der
gepinnte headless Path of Building berechnet, nie ein Mensch und nie ein
Modell. Jede Änderung an Bridge, Calc-Service, Exportern oder PoB-Version
rechnet gegen diese Sammlung (Testebene „Calc-Golden" im Projektplan, Skill
`tdd-workflow`).

## Dateien

| Datei | Inhalt |
|---|---|
| `manifest.json` | Liste der Builds: `id`, `source` (Link, Build-Code oder Pfad im Repo), `origin` (`gui`, `synthetic` oder `headless-export`, siehe unten), `note` |
| `config.json` | Welche PoB-Werte verglichen werden und mit welcher Toleranz |
| `builds/<id>.xml` | Der Build selbst, einmal geladen und eingefroren (keine Abhängigkeit von Links, die verschwinden) |
| `expected/<id>.json` | Sollwerte: alle Werte, die der Runner liefert, plus PoB-Version, gepinnter PoB-Commit, Aufnahmezeit und, nur zur Information, die Werte, die die PoB-GUI in der Datei gespeichert hatte |

## Ablauf

```bash
python tools/golden_builds.py fetch     # fehlende builds/<id>.xml laden
python tools/golden_builds.py record --missing   # Sollwerte für neue Builds
python tools/golden_builds.py check     # alles gegen die Sollwerte rechnen
```

Voraussetzung: PoB-Bridge (`pob_bridge/`, `tools/setup_pob.sh`, PR #2) und
`tools/dev-setup.sh` bzw. `tools/setup_pob.sh`. Ohne Bridge überspringt die
CI den Vergleich mit einem Hinweis.

`check` meldet je Build:

- ✅ unverändert
- ❌ **Abweichung**: ein verglichener Wert liegt außerhalb der Toleranz. Ein
  fehlender Wert zählt als Abweichung, nie als 0.
- ❌ **Fehler**: PoB konnte den Build nicht laden oder rechnen.
- 🔁 **PoB-Version gewechselt**: aufgezeichnet mit einem anderen PoB-Commit
  als dem gepinnten. Neu aufzeichnen und den Diff der Sollwerte prüfen; das
  ist die geplante Patch-Neuprüfung im Kleinen.
- ⚠️ **nicht aufgezeichnet**: neu im Manifest. Wird gemeldet, lässt den Lauf
  aber nicht scheitern, damit offene PRs nicht rot werden.

## Build hinzufügen

1. Eintrag in `manifest.json` mit stabiler `id` (Kleinbuchstaben, Bindestriche),
   `source` und `origin` (ohne gültige Herkunft bricht das Skript ab).
2. Lokal `fetch` und `record --missing`, oder PR öffnen: Die CI lädt und
   rechnet neue Builds und legt sie als Artefakt `golden-recorded` ab. Dateien
   aus dem Artefakt in den PR übernehmen.
   Kommt man an das Artefakt nicht heran (Sandbox ohne Zugriff auf GitHubs
   Artefakt-Speicher), steht der Build im Log des Schritts *Fetch missing
   builds* als `BUILDCODE <id> <code>`. Nach `builds/<id>.xml` schreiben:
   `python tools/golden_builds.py import --only <id> --code <code>`, dann
   lokal `record --missing`.
3. Im PR die neuen `expected/<id>.json` ansehen (Klasse, Level, Hauptskill,
   `gui.differs`). Werte nie von Hand ändern.

## Nach einem PoB-Update

Den Bump bereitet der Patch-Watcher vor (`.github/workflows/patch-watch.yml`,
Branch `pob-bump/<tag>`, Details in `apps/data-pipeline/README.md`). Von Hand
geht es so:

1. `POB_REF` in `tools/setup_pob.sh` ändern (eigener PR) und `tools/setup_pob.sh` ausführen.
2. `python tools/golden_builds.py compare --out compare.md`: rechnet alle
   Builds mit dem neuen PoB und listet jeden Wert, der sich gegenüber den mit
   dem alten Pin aufgezeichneten Sollwerten bewegt hat, exakt ohne Toleranz (vorher, nachher,
   Prozent). Ein Build, der nicht mehr rechnet, steht als Fehler in der Tabelle.
3. `python tools/golden_builds.py record --pob-update`: zeichnet alle Builds
   neu auf, ohne den GUI-Abgleich (die GUI-Werte in der Datei stammen vom alten
   PoB); `expected/<id>.json` nennt den ersetzten Commit in `replacedPobRef`.
4. Die Tabelle im PR prüfen und jede Änderung mit den Release Notes von PoB
   begründen. Unerwartete Änderungen sind entweder ein PoB-Fehler (upstream
   melden) oder ein Fehler bei uns.

## Welche Builds taugen als Golden Build

Nur Builds, die headless **genau** die Werte ergeben, die die PoB-GUI beim
Speichern in die Datei geschrieben hat. `record` lehnt andere ab (Meldung
`REJECTED`). Builds aus älteren Patches oder anderen PoB-Versionen rechnen
heute anders und wären falsche Sollwerte. Ausnahme nur mit
`"acceptGuiDiff": "<Begründung>"` im Manifest.

Der breite Vergleich vieler öffentlicher Builds mit den GUI-Werten läuft in
`real-builds.yml` (PR #2, bei jedem PR und montags). Die Golden Builds doppeln
das nicht: Sie laufen nur, wenn sich etwas ändert, das eine Zahl ändern kann
(Bridge, PoB-Pin, Calc-Pakete, Verträge, Korpus), und prüfen dann, dass sich
unsere Werte nicht unbemerkt verschieben.

## Herkunft der Builds

- `pr2-synthetic-fixture` (`origin: "synthetic"`): synthetischer Testbuild aus den Bridge-Tests
  (PR #2), mit PoB-Release v0.23.1 aufgezeichnet.
- `pobb-ljOBlCON5WGB` (`origin: "gui"`): öffentlicher Build von pobb.in (Tree 0.5), der im
  PR-#2-Lauf vom 2026-11-24 exakt den GUI-Werten entsprach. In der CI geladen
  und aufgezeichnet, weil pobb.in aus der Entwicklungs-Sandbox nicht
  erreichbar ist.
- `guide-<skill>-<teil>-<profil>` (23 Builds, `origin: "headless-export"`):
  **Regressionskorpus aus unseren eigenen Guides**, keine GUI-Referenzen.
  Quellen: `examples/guides/lightning-arrow.json` (Ranger/Deadeye),
  `examples/guides/boneshatter.json` (Warrior/Titan) und
  `evals/reference-builds/skeletal-storm.view.json` (Witch/Infernalist),
  Daten-Release `poe2-0.5.5.10+r15`. Die Beispiel-Guides unter `examples/guides/` wurden am 30.11.
  auf r19 neu erzeugt (#359); die Builds hier bleiben der eingefrorene r15-Stand, die `note`s im
  Manifest sagen das.
  - je Guide die 6 Stufen (Akt 1 bis 5, Endgame; Level 12 bis 100) mit dem
    Calc-Profil `mapping`, das Endgame zusätzlich mit `pinnacle` (7 je Guide);
  - je Guide die Gear-Stufen (`gear-<tier>`), also der Endgame-Build mit den
    Items der Stufe, so wie S7 ihn gemessen hat (`geared()` in
    `packages/agents`), einmal je gespeichertem Ergebnis: Lightning Arrow und
    Boneshatter je 1. Bei beiden Guides sind `start` und `mid` derselbe Build
    (gleiche Items), deshalb nur einer. Basis ist der Ziel-Build `S5.target`
    des Guide-Laufs, aus der Lauf-Datei nach
    `evals/golden/sources/<skill>.target.json` kopiert.
  - Abgelehnt: `guide-skeletal-storm-gear-start-mapping`. Ohne Lauf-Datei gibt
    es keinen `S5.target`, und die Endgame-Stufe mit den Items weicht vom
    gespeicherten Ergebnis ab (Life, Mana, TotalEHP).

  Die Stufen tragen außer der Platzhalter-Waffe keine Items. Rüstung und
  Resistenzen ändern sich deshalb nur in den Gear-Builds, und bei
  `TotalDot`, `EnergyShield`, `Spirit` und `ChaosResist` ändert sich in diesen
  Builds nichts. Schaden von Minions vergleicht der Runner nicht
  (`compareStats` in `config.json`): Bei Skeletal Storm ist `CombinedDPS` 0,
  dort prüfen die Builds nur Verteidigung und Attribute. Die beiden Profile
  unterscheiden sich dort nur in `TotalEHP`.

  `tools/make-golden-builds.mjs` lädt jeden Build so in den headless PoB wie
  der Server (Klassen-Basisbuild plus Patch, Item-Text aus dem Katalog des
  Daten-Release), mit den Config-Werten des Calc-Profils
  (`config/calc-profiles/`), und speichert PoB's eigenen XML-Export. Bei
  `mapping` steht `enemyIsBoss=None` in der Datei. Bei `pinnacle` fehlt der
  Eintrag, weil `Pinnacle` PoB's Standardwert ist (`defaultIndex` in
  `Modules/ConfigOptions.lua`) und PoB Standardwerte nicht speichert. Die
  Notiz im Manifest nennt deshalb die Config-Werte des Profils, dazu
  Guide-Datei, Stufe, Daten-Release, PoB-Commit und das Guide-Ergebnis
  (`calcId`).

  Vor dem Schreiben prüft das Skript zweimal gegen das im Guide gespeicherte
  PoB-Ergebnis. Erstens muss der Zustand mit dem Profil gerechnet in allen
  verglichenen Werten (`config.json`) dem gespeicherten Ergebnis gleichen.
  Zweitens muss die exportierte XML, neu geladen und wie gespeichert
  gerechnet, dieselben Werte ergeben. Weicht etwas ab, ist das ein Fehler,
  und der Build wird nicht geschrieben. `calcId` und `inputHash` werden nicht
  verglichen: Sie hängen am Daten-Hash der PoB-Installation und am Text der
  gespeicherten XML und sind auf einem anderen Rechner mit demselben
  gepinnten PoB anders. Das Skript bricht ab, wenn der Commit in
  `<pob-home>/PathOfBuilding-PoE2` nicht `POB_REF` aus `tools/setup_pob.sh`
  ist.

  **Was diese Builds beweisen und was nicht:** Die XMLs hat headless PoB
  geschrieben, nicht die PoB-GUI. Der GUI-Abgleich in `record` vergleicht hier
  PoB mit sich selbst und zeigt nur, dass Export und erneutes Laden dieselben
  Zahlen ergeben (Round-Trip). Dass headless so rechnet wie die GUI, zeigen nur
  Builds mit `origin: "gui"` und `real-builds.yml`. Die im Projektplan
  geforderten 20+ GUI-Referenzen sind damit **weiter offen**. Nützlich ist der
  Korpus trotzdem: Er enthält genau die Builds, die Astrolabe selbst erzeugt
  (mehrere Klassen und Aszendenzen, Level 12 bis 100, zwei
  Gegner-Einstellungen, Builds mit Ausrüstung). Nach einem PoB-Update oder
  einer Änderung an Bridge, Patch-Pfad oder Item-Text zeigt der Diff der
  Sollwerte, welche dieser Zahlen sich verschieben. `check` und `compare` zählen die Builds
  je Herkunft getrennt.

  Neu erzeugen (Katalog des Daten-Release der Guides, z. B. aus dem
  GitHub-Release `data-poe2-0.5.5.10-r15`, in ein leeres Verzeichnis
  entpackt):

  ```bash
  pnpm build
  node tools/make-golden-builds.mjs --catalog <katalog> --pob-home .pob \
    --target lightning-arrow=evals/golden/sources/lightning-arrow.target.json \
    --target boneshatter=evals/golden/sources/boneshatter.target.json \
    lightning-arrow=examples/guides/lightning-arrow.json \
    boneshatter=examples/guides/boneshatter.json \
    skeletal-storm=evals/reference-builds/skeletal-storm.view.json
  python tools/golden_builds.py record --missing
  ```

  Das Profil fürs Endgame und für die Stufen davor kommt aus
  `config/agents/stages.json` (`s6.calcProfiles`, das erste für alle Stufen,
  alle für das Endgame), das Profil der Gear-Builds aus dem Guide. Ids, die
  schon im Manifest stehen, bleiben, wie sie sind. `--force` schreibt sie neu
  und löscht ihre `expected/<id>.json`, die danach `record --missing` neu
  aufnimmt. Höchstens `--max-stages` Stufen je Guide (Standard 8), gleichmäßig
  verteilt, die erste und die letzte immer dabei. Der Lauf mit den Builds
  oben endet mit Code 1, weil er die abgelehnte Gear-Stufe von Skeletal Storm
  meldet.
- Abgelehnt: `pobb-fFCc0Ca4ROzt` (Tree 0.4). Stimmt bei DPS, Leben und
  Resistenzen, aber Rüstung, Ausweichen und EHP weichen von den GUI-Werten ab
  (PR #2 vergleicht diese Werte nicht).
