# @astrolabe/optimizer

Deterministische Optimierer (F-09, WS3). Ohne KI lauffähig; die KI liefert nur
Zielfunktion, Constraints und Prioritäten. **Jede Zahl misst Path of Building**
(Leitprinzip 1): der Optimierer rechnet nie selbst, er wählt Knoten und lässt
sie über einen `TreeEvaluator` bewerten.

## Schnittstelle

```ts
const evaluator = createPobTreeEvaluator({ pool, handle, profile, baseAllocated });
const graph = TreeGraph.build(catalogPassiveNodes, classStartNodeId);

const result = await optimizeTree({
  graph,
  allocated,
  budget,
  evaluator,
  config,
  objective: { weights: { FullDPS: 1, TotalEHP: 0.4 }, floors: { FireResist: 75 } },
  requiredNodeIds,
  forbiddenNodeIds,
  lockedNodeIds,
  priorityNodeIds,
});

const plan = await optimizeProgression({
  graph,
  target: result.allocated,
  objective,
  evaluator,
  config,
  stages: [
    { key: "act1", budget: 12 },
    { key: "act3", budget: 40 } /* … */,
  ],
});
```

- `allocated` ist nur der Haupt-Tree, ohne Klassenstart (implizit) und ohne
  Ascendancy-Knoten. Der Graph enthält weder Ascendancy-Knoten noch fremde
  Klassenstarts (kein Pfad führt hindurch).
- `Objective`: `weights` = Gewicht des relativen Gewinns je PoB-Metrik,
  `floors` = harte Mindestwerte (Resistenzen, Attribute, Spirit …). Metrikname
  und Calc-Profil gibt der Aufrufer vor (PoB-Ausgabenamen, siehe `config/calc-profiles`).
  Ein verletzter Floor wird mit `floorPenalty` bestraft und steht im Ergebnis
  (`violations`, `feasible: false`); er wird nie versteckt.
  `floorsFromMetrics` (Metrik → Metrik) verlangt einen Wert mindestens in Höhe einer
  anderen, in derselben Auswertung gemessenen Metrik, z. B. `Int` gegen `ReqInt`;
  er wirkt wie ein Floor.
- `TreeGraph.build(..., availableNodeIds)`: Knoten mit `PassiveNode.unlockedBy` (PoB `unlockConstraint`, z. B. die Oracle-Knoten des normalen Baums) gehören nur dazu, wenn alle freischaltenden Knoten in `availableNodeIds` stehen (Standard: leer, also ausgeschlossen); sonst lehnt PoB die Allokation ab.
- `TreeGraph.buildAscendancy(nodes, ascendancyId, startNodeId, availableNodeIds)` (Start = `Ascendancy.startNodeId`; Knoten mit `unlockedBy` nur, wenn alle freischaltenden Knoten in `availableNodeIds` stehen): der Graph einer Ascendancy (nur deren Knoten, Suche ab ihrem Startknoten). Man optimiert ihn mit dem Hauptbaum als `baseAllocated` des Evaluators und dem Punktebudget der Ascendancy.
- Ergebnis: `allocated` (in Vergabereihenfolge), `added`, `removed`, `unspent`,
  Metriken des Start- und Endzustands samt `calcId`, `stoppedBy`, Zahl der
  PoB-Rechnungen und alle fehlgeschlagenen Zustände (`failedEvaluations`).
- Fehler (`OptimizerError`, mit `cause`): `invalid_input`, `base_failed`,
  `infeasible`, `evaluator_failed`, `aborted`. Ein nicht berechenbarer
  Kandidat wird übersprungen und gemeldet; ein fehlender Messwert ist ein
  Fehler, nie `0`.
- Die Suche rechnet mit `calc.evalBatch` (Basis + Delta). Die Zahlen im
  Ergebnis stammen aus einer vollen Bestätigungsrechnung (`confirm` des
  Evaluators, `confirmed: true`): Zustand anwenden, bei PoB-Patch-Warnungen
  abbrechen, `calc.stats`. Für `calcRef`s im Guide liefert
  `confirmResult(allocated)` das volle `CalcResult`.
- Unvollständige Läufe sind gekennzeichnet: `stoppedBy`, `refineStoppedBy`,
  `exchangeStoppedBy`,
  `truncated` (Rechenbudget hat eine Runde abgeschnitten),
  `evaluation_failed`. Technische Fehler (`timeout`, `worker_crashed`) werden
  nicht gecacht.

## Verfahren

1. Pflichtknoten (samt Pfad) zuerst, Budget prüfen.
2. Vorbewertung: `calc.nodePower`, falls der Worker es kann (sonst
   `unknown_method` → Exploration; `priorSource` im Ergebnis sagt, was galt).
   Prioritätsknoten, die der Startbaum schon hat (Warmstart einer späteren Runde), fragt
   die Suche nicht ab, weil PoB Node Power für allokierte Knoten ablehnt; bleibt keiner
   übrig, entfällt die Vorbewertung wie bei einer leeren Liste.
3. Gieriges Wachstum: je Runde bis `candidatesPerRound` Ziele (Pfadlänge ≤
   `maxPathCost`) als ein `calc.evalBatch`, bester Gewinn je Punkt gewinnt.
   Nicht gemessene Ziele (Priorität zuerst) und gemessene Ziele mischen sich nach
   `explorationShare`.
4. Verfeinerung: Einzelknoten-Tausch (Blatt entfernen, Nachbar vergeben), nur
   zusammenhängende Zustände, solange der Score steigt.
5. Ast-Tausch (`exchange` in der Config, fehlt er, entfällt der Schritt): Ein
   Einzeltausch kann keinen Pfad aus mehreren Knoten an eine andere Stelle des
   Baums verlegen. Je Runde misst die Suche das Entfernen jedes entfernbaren
   Asts (ein Blatt und bis zu `maxPathCost - 1` Knoten davor, ohne gesperrte
   Knoten, Rest bleibt zusammenhängend). Gibt es mehr als `maxBranches`,
   misst sie die mit dem niedrigsten bekannten Wert je Punkt des Blatts. Die
   `regrowsPerRound` Äste mit dem kleinsten gemessenen Verlust je freiem Punkt
   werden nacheinander entfernt, und das gierige Wachstum vergibt die Punkte
   neu, mit den Knoten des Asts gesperrt. Der erste neu gewachsene Baum mit
   höherem Score bleibt (höchstens `maxRounds` Runden), danach folgt noch
   einmal der Einzeltausch. Mit `spendAllPoints` bleibt ein neuer Baum nur,
   wenn er alle Punkte vergibt. Ein verworfener Versuch lässt den Baum und die
   gesperrten Ziele unverändert; seine gemessenen Priors bleiben, weil sie nur
   die Reihenfolge späterer Kandidaten bestimmen (auf dem Endgame-Build: 5
   statt 0 behaltene Tausche). Alle Werte sind gemessen; das Ergebnis meldet
   `exchangeStoppedBy` (`"off"` ohne Config oder bei `maxRounds: 0`) und
   `exchanged`.

   Gemessen (echtes PoB 0.23.1, Calc-Profil `mapping`):
   - Lightning Arrow aus `evals/reference-builds`, Stufe Akt 3 (Level 44,
     55 Punkte), Ziel CombinedDPS 1 / TotalEHP 0.4: ohne Ast-Tausch
     CombinedDPS 71,7 / TotalEHP 505,2 in 112 s, mit Ast-Tausch 75,2 / 512,5
     in 143 s. Das ist derselbe Baum, den das Ziel „nur Damage" findet; vorher
     lag das Standardziel bei beiden Werten darunter.
   - Boneshatter-Endgame aus `evals/golden` (123 Punkte, 3 Worker): Score
     21,4 → 24,3, CombinedDPS 141,3 → 159,8, TotalEHP 1 269 → 1 208, Laufzeit
     216 → 283 s. Der Lauf endet am Rechenbudget (`maxEvaluations` 2000,
     `truncated`, `exchangeStoppedBy: "evaluation_budget"`).
6. Progression: `optimizeProgression` ordnet einen Ziel-Tree in verschachtelte
   Stufen (jede Stufe ⊇ vorherige, damit ohne Respec; ein Respec nur mit `respec`-Regel), je Stufe mit eigener
   Zielfunktion möglich; die Stufe nutzt ihre Punkte immer voll aus.

## Tempo: Kandidaten als kleine Änderung des Suchbaums

PoB berechnet nach jedem vergebenen Knoten alle Pfade des Baums neu. Rechnet
man jeden Kandidaten als Patch des leeren Baums, kostet ein Kandidat mit 100
Knoten 100 solcher Neuberechnungen (mehrere Sekunden), das eigentliche Rechnen
nur rund 40 ms. Deshalb sagt die Suche dem Evaluator bei jeder Auswertung, von
welchem Baum die Kandidaten abgeleitet sind (`EvaluateOptions.base`, ihr
aktueller Baum). `createPobTreeEvaluator` legt diesen Baum per
`build.applyPatch` als eigenen Build an (aus dem vorigen, also nur die neuen
Knoten) und rechnet die Kandidaten als Patch weniger Knoten davon. Ein Patch
vergibt immer zuerst und entfernt danach: PoBs `DeallocNode` entfernt auch, was
nur am entfernten Knoten hängt, gemessen am Baum in diesem Moment; mit den neuen
Knoten schon im Baum trifft das keinen Knoten, den der Zustand behält. Ab welcher
Abweichung sich ein eigener Build lohnt, steht in `rebaseMinNodes`
(`config/optimizer/tree.json`; Patch, Export und ein Laden je Worker kosten
etwa eine Sekunde). Der Zwischenbuild wird beim nächsten Wechsel und am Ende
der Suche freigegeben (`TreeEvaluator.close`, ruft `optimizeTree` und
`optimizeProgression` selbst auf). Scheitert die Anfrage für den Zwischenbuild,
meldet der Evaluator das (`onRebaseFailed`, der Server loggt es) und rechnet für
den Rest der Suche wie vorher vom geladenen Build aus: langsamer, gleiche
Zahlen. Baut PoB einen anderen Baum als bestellt (Patch-Warnung, siehe
`apps/calc`), scheitert `evaluate` mit `TreePatchDivergedError`: darauf darf
nichts gemessen werden. `rebaseMinNodes: "off"` schaltet die Zwischenbuilds ab.

Die Werte hängen davon nicht ab: dieselben Zustände geben mit und ohne
Zwischenbuild bitgenau dieselben Zahlen (gemessen 29.11.2026 an 95 Zuständen
des Boneshatter-Endgame-Builds), und das Ergebnis wird wie immer mit einer
vollen Rechnung vom geladenen Build aus bestätigt.

Messung (29.11.2026, Container mit 4 Kernen, 3 Worker, Haupt-Tree-Suche des
Boneshatter-Endgame-Builds aus `evals/golden`, 123 Punkte, Profil `mapping`):
vorher 1 975 s (33 min) bei 1 614 Auswertungen, davon 96 % der Worker-Zeit im
Neuberechnen der Pfade; nachher 187 s bei 1 566 Auswertungen, gleicher Baum mit
und ohne `rebaseMinNodes` 1 oder 3. Der alte Lauf hatte durch die falsche
Reihenfolge 3 Passives mehr vergeben als sein Budget (siehe `apps/calc`,
`allocateNodes`).

Alle Suchparameter stehen in `config/optimizer/tree.json`. Gleiche Eingaben
liefern gleiche Ergebnisse; Zustände werden je Lauf nur einmal berechnet
(Cache), `maxEvaluations` begrenzt die PoB-Last.

## Grenzen (bewusst, Folgearbeiten)

- Keine Weapon-Set-Ebene und keine Jewel-Socket-Profile; Ascendancy getrennt.
- Einzeltausch und Ast-Tausch, keine Beam Search. Das Ergebnis ist ein lokales
  Optimum, kein Beweis des Optimums. Die Progression (`optimizeProgression`)
  nutzt weder Einzel- noch Ast-Tausch.
- Respecs zwischen Stufen: Standard ist keiner, jede Stufe baut auf der
  vorigen auf. Mit der Regel `respec` (`RespecRule`, Config `s6.respec`) wählt
  eine dafür freigegebene Stufe ihren Baum neu (nur aus Knoten des Ziel-Trees),
  wenn die Metrik um mindestens `respecMinGainRatio` der Stufe und der Zielwert insgesamt besser ist, keine Floor-Verletzung dazukommt, höchstens
  `maxRefund` Punkte zurückgegeben werden und weniger als `maxRespecs` Respecs
  vorher fielen (Vorgabe Christian 27.11.2026: selten, in der Kampagne nur bei
  großem Gewinn). Die Standardconfig erlaubt `maxRespecs` 2 (Vorgabe Christian 30.11.2026:
  Respec-Kosten sind egal, der Spielfluss zählt; Gate G6 verlangt keine Kosten mehr). Die
  freie Neuwahl ist eine zweite Suche je Stufe und zählt gegen dasselbe
  `maxEvaluations`-Budget wie die verschachtelte Suche. Kann sie nicht
  berechnet werden (Fehler oder Budget erschöpft), bleibt die Stufe
  verschachtelt und steht mit Grund in `respecSkipped` des Ergebnisses, statt
  stillschweigend ohne Prüfung durchzugehen. Ist die Neuwahl gemessen, gibt
  sie mindestens einen Punkt zurück und lehnt die Regel sie ab, steht sie in
  `respecDeclined` (`RespecDecline`): `stageKey`, `reasons` (jeder verfehlte
  Teil der Regel als `RespecDeclineReason` aus `@astrolabe/contracts`, in
  dessen Reihenfolge: `gain_below_threshold`, `score_not_better`,
  `adds_floor_violation`, `refund_too_large`), `metric` (`rule.metric`),
  `refunds` (Knoten der Vorstufe, die die Stufe behält) und `allocated` (der
  Baum der Neuwahl). Zahlen stehen darin nicht, auch nicht der Gewinn: Der
  Server misst `allocated` in seinen Profilen und bildet den Gewinn als
  `derived`. Der Eintrag kostet keine zusätzliche Bewertung und ändert keinen
  Baum; ein angenommener Respec, eine Neuwahl ohne zurückgegebenen Punkt, eine
  übersprungene Prüfung und eine abgeschaltete oder ausgeschöpfte Regel
  (`maxRespecs`) erzeugen keinen. „Keine Floor-Verletzung dazu"
  heißt: jede Floor-Metrik, die die Neuwahl verfehlt, verfehlt auch der
  verschachtelte Baum. Leveling-
  Knoten außerhalb des Ziel-Trees gibt es weiter nicht.
- Gemessene Werte (Priors) werden nicht nach jeder Vergabe erneuert; nach
  Synergie-Änderungen kann die Reihenfolge der Kandidaten veraltet sein. Die
  Verfeinerung und das Wachstum messen aber immer den echten Zustand.
- `calc.nodePower` ist teuer (Vollsweep aller erreichbaren Knoten ca. 28 min
  mit 2 Workern): immer mit `priorityNodeIds` als Kandidatenliste aufrufen.
  `optimizeTree` filtert die Liste vorher (keine bereits vergebenen, doppelten,
  verbotenen oder nicht mehr erreichbaren Knoten), weil der Pool solche
  Kandidaten ablehnt; bleibt nichts übrig, wird nichts vorab gemessen (nie ein
  Vollsweep).
- `allocateNodes` vergibt in PoB den kürzesten Pfad; der Evaluator prüft das
  nur in `confirm`. Die Suche arbeitet mit vollständigen Pfaden in einer
  Reihenfolge, die PoB Knoten für Knoten vergeben kann (`TreeGraph.allocationOrder`,
  auch nach einem Tausch in der Verfeinerung, der einen Knoten aus der Mitte
  nimmt).
- Tests nutzen eine synthetische Engine (Fantasiewerte, erfundene IDs). Ein
  Test gegen echtes PoB und Golden Builds folgt, sobald der Adapter im Server
  verdrahtet ist.

## Tests

```bash
pnpm --filter @astrolabe/optimizer test
```
