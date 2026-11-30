# Guide-Benchmark und Halluzinationstests (`@astrolabe/evals-guides`)

Testebene „LLM-Evals" und „Benchmark-Suite für Guides" aus `docs/projektplan.md` (WS9). Zwei Teile:

1. **Halluzinationstests** (laufen in jeder CI mit `pnpm test`): Eine Entität, die das Daten-Release nicht
   hat, darf Gate G1 nie passieren, egal wo sie im Guide steht.
2. **Benchmark-Suite** (`suite.json`, CLI `evals/guides/dist/cli.js`): Fälle Skill × Klasse × Spielerprofil,
   Kennzahlen je fertigem Lauf und Vergleich gegen eine Baseline („nicht schlechter").

Hier ruft nichts ein Modell auf. Läufe entstehen in der App (Claude über den lokalen MCP-Endpunkt) und
werden danach gemessen. Spielwissen steht hier keins: IDs kommen aus dem Daten-Release, erfundene IDs
sind als solche erkennbar (`astrolabe-eval-invented-…`) und werden gegen den Katalog geprüft.

## Halluzinationstests (`test/hallucination.test.ts`)

Grundlage sind die drei Referenz-Guides aus `evals/reference-builds/` (Bogen, Nahkampf, Minions) und ihr
echtes Release `poe2-0.5.5.10+r15`. Damit der Test ohne Download läuft, liegt ein Ausschnitt des
Releases in `fixtures/catalog.json`: der Release-Datensatz und genau die Entitäten, auf die Guides und
Suite verweisen, unverändert kopiert (Klassen und Ascendancies vollständig). Quelle und Hash des
Release-Assets stehen in der Datei.

Je Guide wird geprüft:

- Der Guide besteht G1 so, wie er veröffentlicht wurde (sonst wäre jeder folgende Fehler wertlos).
- G1 prüft **genau die Referenzen**, die auch die Patch-Neuprüfung (`@astrolabe/revalidate`) kennt.
  Dieser Abgleich hat zwei Lücken in G1 gefunden, die mit diesem PR geschlossen sind: Recherche-Befunde
  (`/research`) und Quell-Entitäten gemessener Werte (`source.inputs[].entity`) wurden nicht geprüft,
  und Gear-Pfade zeigten nicht auf `target`/`minimum`/`alternatives/<n>`.
- Jede ID durch eine erfundene ersetzt: G1 meldet jede Stelle genau einmal.
- Je Form von Stelle (Summary, Stufen-Tree, Gems, Items, Mods, Crafting, Rich Text, Recherche …) eine
  erfundene ID: G1 meldet genau diese Stelle, mit ID und Release in der Meldung.
- Echte ID der falschen Art (z. B. Basis-Item als Unique): G1 meldet die Stelle. (Ob die ID unter der anderen Art fehlt,
  prüft der Test im Ausschnitt; G1 selbst schlägt nur die Art nach, die die Stelle verlangt.)
- **Im Diff entfernte Entitäten:** Aus dem Release wird ein Folge-Release gebaut, das je Art eine vom
  Guide benutzte Entität entfernt, mit dem Diff, den die Daten-Pipeline veröffentlichen würde. G1
  scheitert gegen das neue Release an genau den Stellen, und die Patch-Neuprüfung meldet dieselben
  Entitäten als `removed` an denselben Stellen.

- **Abgelehnter Respec (`respecDeclined`):** Die Referenz-Guides haben keinen (`maxRespecs` 0), deshalb bekommt
  eine Stufe des Bogen-Guides einen aus eigenen Knoten. Geprüft wird: G1 und die Patch-Neuprüfung kennen die
  `refunds` an denselben Stellen, eine erfundene Id scheitert an genau den Stellen der Stufe (der Vertrag
  verlangt, dass ein Refund in der Stufe belegt bleibt), und ein im Folge-Release entfernter Knoten wird von
  beiden an denselben Stellen gemeldet.

PoE1-Begriffe sind für G1 nichts Besonderes: eine ID, die das Release nicht hat. Echte PoE1-Namen
stehen absichtlich nirgends (Regel „Kein Spielwissen aus dem Modellgedächtnis").

**Bekannte Grenze:** G1 prüft Referenzen, keinen Freitext. Ein Name, der als reiner Text statt als
Entitäts-Segment im Guide steht, fällt nicht unter G1; das deckt der Critic (G8) bzw. die Rubrik ab
(Thread „Guide-Critic-Agent", `evals/critic/`).

## Benchmark-Suite (`suite.json`)

- **Fälle:** 16 Skill-Gems × Klasse, jede Klasse zweimal, alle 17 konfigurierten Tag-Familien
  (Schadensarten, Angriff/Zauber/Nahkampf/Projektil, Minion, Totem, Channelling, Warcry, Hazard,
  Grenade, Companion, Shapeshift). Familien, die das Release nicht als Tag führt (Fallen, Stances,
  Schaden über Zeit), stehen in `coverage.uncovered` mit Grund. Das Auswahlskript bricht ab, sobald ein Release eine
  dieser Familien als Tag führt oder ein Tag/eine Gem-Art aus `selection` nicht mehr kennt. Ausgewählt hat
  `scripts/select-suite-cases.mjs` mechanisch nach der Regel in `selection` (Katalogdaten: Gem-Art,
  Tags, Level-Anzahl, Attribut-Tag passend zum höchsten Grundattribut der Klasse); die drei Skills mit
  aufgezeichneten Läufen sind gesetzt.
- **Profile:** League-Start Softcore Trade (Standard-Eingabe der App), Hardcore SSF, Endgame-Boss,
  Budget-Mapping. Die drei gesetzten Skills laufen unter allen vier, die übrigen unter je einem: 25 Läufe.
- **Toleranzen** (`tolerances`): erlaubter Rückgang von Gate-Quote und Qualitätsanteil, Faktor auf die
  Median-Laufzeit, Anstieg der Rücksprünge je Lauf.

### Kennzahlen je Lauf

| Kennzahl                                    | Quelle                                                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gates bestanden, Fehler/Warnungen je Gate   | `S10.report` des Laufs; ohne Bericht gilt der Lauf als nicht bestanden                                                                                                            |
| Halluzinationen im Ergebnis                 | Läufe mit G1-Fehlern                                                                                                                                                              |
| Qualitätsanteil                             | erfüllte Prüfstellen der Rubrik-Regeln (heute neu gemessen am Entwurf) plus erfüllte Urteile `S10.quality-*`, **je Rubrik-Version**; verschiedene Versionen werden nie verglichen |
| Laufzeit gesamt und je Stufe S0–S11         | Zeitstempel der Ergebnisse                                                                                                                                                        |
| Rücksprünge, Aufgaben, Antworten von Claude | `returns`, `taskCounter`, Ergebnisse `by: claude`                                                                                                                                 |

Ein Lauf wird einem Fall zugeordnet, wenn Haupt-Skill, Klasse und Profil (Modus, Budget, Vorlieben)
passen; sonst steht er unter `unlisted`. Ein Lauf, der vor dem Bericht abbrach (noch ohne Klasse), wird über
Skill und Profil zugeordnet und zählt als nicht bestanden. `compare` wertet jeden Baseline-Lauf, der im
neuen Bericht fehlt, als Verschlechterung; nur der Qualitätsanteil über verschiedene Rubrik-Versionen
hinweg ist „nicht vergleichbar" (wird angezeigt, lässt den Vergleich nicht scheitern). Mehrere Läufe je Fall: der zuletzt angelegte zählt.

### Ablauf

```bash
pnpm --filter @astrolabe/evals-guides build
B="node evals/guides/dist/cli.js"
# 1. Anfragen der Suite erzeugen (eine BuildRequest je <fall>@<profil>)
$B requests --suite evals/guides/suite.json --catalog evals/guides/fixtures/catalog.json \
  --stages config/agents/stages.json --out /tmp/requests
# 2. Läufe in der App mit Claude fahren, fertige Läufe exportieren: GET /api/runs/<id> > <id>.run.json
# 3. Messen
$B measure --suite evals/guides/suite.json --rubric config/agents/guide-rubric.json --out /tmp/report.json runs/*.run.json
# 4. Gegen die Baseline vergleichen (Exit-Code 1 bei Verschlechterung oder fehlendem Baseline-Lauf)
$B compare --suite evals/guides/suite.json evals/guides/baseline.json /tmp/report.json
```

`baseline.json` misst die vier aufgezeichneten echten Läufe (je Fall zählt der zuletzt angelegte) vom 26./27.11. (Boneshatter und Lightning
Arrow auf r15, Projektordner `recordings/`): 2 von 25 Fällen, beide bestehen alle Gates, keine
Rücksprünge, Median-Laufzeit rund zwei Stunden, Qualitätsanteil `guide-rubric-1` **0 %** (die Läufe sind
älter als die Detailtexte; die Referenz-Guides von heute erreichen 100 %, der Minion-Guide 0 %). Neue
Läufe ersetzen die Baseline, wenn sie besser sind und die Änderung gewollt ist.

## Neues Daten-Release

```bash
# Release-Asset laden und entpacken, dann:
node evals/guides/scripts/select-suite-cases.mjs <release-dir> evals/guides/suite.json   # Fälle prüfen
node evals/guides/scripts/make-catalog-fixture.mjs --catalog <release-dir> \
  --asset <catalog-….tar.gz> --sha256 <hash> --suite evals/guides/suite.json \
  --out evals/guides/fixtures/catalog.json evals/reference-builds/*.view.json
```

Die Referenz-Guides müssen dafür zum selben Release gehören (`tools/make-reference-builds.mjs`).

## Offen

- Läufe der Suite automatisch fahren (heute von Hand oder per Treiber über MCP); ein Lauf dauert mit
  echtem PoB bis zu zwei Stunden.
- Abgelehnte Abgaben je Aufgabe (G1 beim Submit) zählen: stehen nur in den Events, nicht im exportierten
  Lauf.
- Modellvergleich (gleiche Suite je Anbieter/Modell) nach BYOK/Gemini.
