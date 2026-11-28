# ADR-0008: Synergie-Bibliothek aus PoBs Modifier-Daten, Entdeckung per Messung

- Status: **angenommen** (Christian, 2026-11-28, Projekt-Chat: Vorgehen in zwei Stufen, „hochkomplex, mit hoher Qualität angehen")
- Datum: 2026-11-28
- Feature: F-26 (neu, Synergie-Bibliothek)
- Auslöser: Christians Frage vom 28.11.2026, woher die KI nischige Item-Kombinationen kennt
  (Beispiel aus PoE1: ein Unique, das eigene negative Resistenzen in einen Vorteil verwandelt,
  zusammen mit Schmuck, der negative Resistenzen als Preis für starke Werte trägt).

## Kontext

Die Pipeline wählt Ausrüstung heute je Slot (S7) aus Katalogsuche und PoB-Messung. Kombinationen,
deren Wert erst im Zusammenspiel entsteht, findet sie nur zufällig: Einzeln bewertet ist ein
Gegenstand mit Nachteil schlecht, und das Teil, das den Nachteil umdreht, wirkt allein ebenfalls
schwach. Aus dem Modellgedächtnis darf dieses Wissen nicht kommen (CLAUDE.md), und Community-Wissen
ist je Patch veraltet.

PoB besitzt bereits ein maschinenlesbares Verständnis jeder Mod-Zeile: Sein ModParser macht aus dem
Text Modifier mit Namen, Art (`BASE`, `INC`, `MORE`, `FLAG`, `OVERRIDE`, `LIST`) und Bedingungen
(Tags wie `Condition`, `ActorCondition`, `Multiplier`, `PerStat`, `StatThreshold`, `ItemCondition`,
`SkillType`). Geprüft am 28.11.2026 im headless PoB des Dev-Setups:

- Unique-Zeilen tragen in `main.uniqueDB` schon `modList` und `extra` (den Rest, den PoB nicht
  versteht). Passive-Zeilen tragen `node.mods[i].list` und `.extra`; rund ein Zehntel der Zeilen
  im Baum hat keine PoB-Wirkung.
- Ein Teil der Zusammenhänge steht in Tags (z. B. Bedingung, die ein anderer Gegenstand setzt;
  Wirkung je Wert einer anderen Größe; Bedingung an Slot und Seltenheit eines Gegenstands).
- Ein anderer Teil steht nur im Modifier-Namen, weil PoB ihn in seinem Rechencode auswertet
  (z. B. ein `FLAG`, das den Gegnern einen eigenen Wert überträgt). Solche Bezüge sind nur über
  Namensbestandteile erkennbar und unsicher.

## Entscheidung

Zwei Stufen, jeweils patch-versioniert und ohne Zahlen aus dem Modell.

### 1. Mechanik-Index im Daten-Release (CI)

Die Daten-Pipeline liest in CI für jede Zeile von Uniques, Passives (inkl. Keystones und
Ascendancy) und Affix-Mods PoBs Modifier aus und schreibt einen **Mechanik-Index** neben die
Katalog-Shards (`MechanicsIndex`, im Manifest unter `indexes` mit SHA-256). Je Zeile:

- `support`: `full` (PoB versteht die ganze Zeile), `partial` (Rest unverstanden), `none`.
- `facets`: Beziehung (`effect`, `grants`, `requires`, `scalesWith`, `overrides`, `mentions`) zu
  einem **Mechanik-Schlüssel** `<namespace>:<name>` mit Vorzeichen statt Wert. Namensräume sind
  Astrolabes Gruppierung der PoB-Tag-Arten (`mod`, `condition`, `enemyCondition`, `multiplier`,
  `enemyMultiplier`, `modFlag`, `stat`, `skillType`, `skill`, `keystone`, `itemCondition`,
  `slot`). Welche Tag-Art in welchen Namensraum geht, steht in
  `config/data-pipeline/mechanics.json` (kommt mit dem Pipeline-PR), nicht im Code. Jede Facette
  nennt den PoB-Modifier, aus dem sie stammt, damit eine Bedingung bei ihrer Wirkung bleibt.
  `keystone`- und `skill`-Schlüssel tragen zusätzlich die aufgelöste Katalog-ID (Leitprinzip 2).
- Je Schlüssel `usualPolarity`: das übliche Vorzeichen über die rollbaren Affixe des Releases.
  Damit ist „negativer Wert auf etwas, das sonst positiv rollt" als **Nachteil** erkennbar, ohne
  Spielwissen.

Keine Zahl der Spieldaten steht im Index; Werte bleiben im Katalog (`GamedataSource`). Der
Zeilentext ist Katalogtext und nie Guide-Inhalt.

Bewusste Grenze der ersten Fassung: Gems (Supports, die Bedingungen setzen) stehen nicht im Index,
weil PoB ihre Wirkung über Skill-Stat-Tabellen statt über den ModParser abbildet. Sie kommen über
Recherche-Notizen und in einer späteren Fassung dazu.

### 2. Kandidaten, Messung, Hinweis

Ein neues Paket (`packages/synergy`) erzeugt deterministisch **Kandidaten** aus dem Index:

| Beziehung             | Bedeutung                                                                   |
| --------------------- | --------------------------------------------------------------------------- |
| `enables`             | A setzt eine Bedingung, einen Multiplikator oder Keystone, B braucht ihn     |
| `exploitsDrawback`    | A trägt einen Nachteil auf Schlüssel K, B skaliert mit K oder nennt K        |
| `neutralizesDrawback` | A trägt einen Nachteil auf K, B setzt K fest (`OVERRIDE`)                    |
| `scales`              | B skaliert mit einer Größe, die A ungewöhnlich stark verändert              |
| `itemCondition`       | B wirkt nur mit einem Gegenstand bestimmter Seltenheit in einem Slot        |
| `mentions`            | Bezug nur über Namensbestandteile (niedrige Sicherheit, nur mit Messung)    |

Kandidaten werden für den konkreten Build gefiltert (Skill-Typen, vorhandene Bedingungen, belegte
Slots) und über die Seltenheit des Schlüssels gewichtet: Seltene Schlüssel sind die Nischen.

Die **Entdeckung** misst jeden Kandidaten mit PoB: Basis, Basis+A, Basis+B, Basis+A+B je
Kalkprofil. Ein Kandidat gilt als Synergie, wenn der gemeinsame Gewinn den Einzelgewinn
übersteigt (Schwelle in `config/`); nur das kommt mit `calcRef` in den Guide. Zeilen mit
`support: none` werden nicht gemessen, sondern als **Hinweis** mit „uncalibrated" geführt, bis PoB
sie rechnet (Entscheidung vom 26.11.: PoB-Update abwarten statt Workaround).

### 3. Recherche-Notizen

Community-Kombinationen kommen als **Synergie-Notizen** dazu: Claude recherchiert im Client des
Spielers (ADR-0006), liefert Katalog-Referenzen, eine Paraphrase ohne Zahlen und die Quelle. Die
App prüft IDs (G1) und Zahlen (Linter), speichert die Notiz lokal je Daten-Release und reicht sie
als Kandidat in die Messung. Bei einem neuen Daten-Release bleibt eine Notiz gültig, wenn sich keine
ihrer Entitäten im `CatalogDiff` geändert hat; sonst wird sie `stale` und neu gemessen.

### Auslieferung

Werkzeug `synergy.lookup` (MCP `synergy_lookup`, nur lesend): Kandidaten und Notizen zu
Entitäten oder Schlüsseln. Die S7-Aufgaben bekommen per `forge.next` nur die gemessenen Synergien
und Hinweise ihres Builds (Progressive Disclosure) und dürfen das Werkzeug nutzen.

## Verworfene Alternativen

- **Handgepflegte Synergie-Liste.** Veraltet je Patch, zweite Wahrheit neben dem Katalog,
  braucht Spielwissen von Hand.
- **Synergien aus dem Modell.** Verstößt gegen „kein Spielwissen aus dem Modellgedächtnis".
- **Alle Paare messen.** Zehntausende Paare; ohne Vorauswahl über Mechanik-Schlüssel nicht
  bezahlbar, auch mit schnellem Auswertungspfad.
- **Eigener Text-Parser für Mod-Zeilen.** Doppelt PoBs ModParser und weicht von der Rechnung ab;
  PoB wird ohnehin nicht gepatcht, wir lesen nur seine Ergebnisse.

## Folgen

- Neues Release-Artefakt, Vertrag `catalog/mechanics` und `synergy` (contracts 0.31.0).
- Daten-Pipeline: Lua-Loader für Modifier, Normalisierung, Konfiguration, CI.
- `packages/synergy`, Server-Werkzeug, S7-Kontext und Entdeckungsjob in `packages/agents`.
- Die Entdeckung braucht den schnellen Auswertungspfad (Plan „Guide-Erstellung beschleunigen",
  Option A) auch für Item-Patches; bis dahin läuft sie mit `calc.evalBatch` und kleinem Budget.
- `mentions`-Kandidaten erzeugen Fehlalarme; die Messung filtert sie, die Rate wird in den Evals
  verfolgt.
