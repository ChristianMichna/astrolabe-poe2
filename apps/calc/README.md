# @astrolabe/calc

Calc-Service (F-04, WS2): ein Pool dauerhaft laufender LuaJIT-Prozesse mit dem
unveränderten, gepinnten Path of Building (PoE2), gesteuert von einem
Node-Supervisor in TypeScript. Er erfüllt den Calc-RPC-Vertrag aus
`@astrolabe/contracts` (`CalcMethods`) und löst zur Laufzeit den
Python-Wrapper `pob_bridge` ab: Nutzer brauchen kein Python.

Jede Zahl kommt aus PoB. Der Supervisor rechnet keine Spielwerte, er
dekodiert nur Build-Codes, verteilt Anfragen und prüft Ein- und Ausgaben gegen
den Vertrag.

## Stand dieses Pakets

| Methode | Stand |
| --- | --- |
| `meta.version` | fertig (PoB-Version, Spielversion laut PoB, Daten-Release, Daten-Hash) |
| `build.load` | fertig (`xml` und `code`) |
| `build.export` | fertig (`xml` und `code`, optional mit Calc-Profil) |
| `build.release` | fertig |
| `calc.stats` | fertig, mit Calc-Profil und optional `mainSkill` |
| `build.applyPatch` | fertig (alle Ops aus `PatchOp`, siehe unten) |
| `calc.evalBatch` | fertig: Kandidaten (Patch-Ops) gegen einen Basis-Zustand, nur Deltas der gewünschten Metriken |
| `calc.nodePower` | fertig: Wert jedes erreichbaren Passives (Deltas, Pfadkosten); der Worker kennt dafür intern `tree.reachable` |
| `calc.validate` | fertig: Gate G2 für einen Zustand ohne Profil (lädt und rechnet er, PoB-Hinweise als `pob_warning`, eigene Hinweise des Workers wie nicht endliche Werte als `calc_notice`, nicht gerechnete Zeilen mit Quelle) |
| `calc.treePower` | fertig: PoBs Power-Report (Heatmap) für jeden Passive des Haupt-Trees und der eigenen Ascendancy, siehe unten |
| `build.describeTree` | fertig: Klasse, Ascendancy, Level und vergebene Passives eines geladenen Builds, wie PoB sie hält |
| `calc.itemPower` | fertig: Wert einer Mod-Zeile oder eines ganzen Items in einem Slot (Deltas, Fehler je Kandidat); der Worker kennt dafür intern `item.candidates` |

## Benutzung

```ts
import { startCalcPool } from "@astrolabe/calc";

const pool = await startCalcPool({ root: "." }); // config/ und .pob/ unter root
const { handle } = await pool.request("build.load", { format: "code", payload: code });
const result = await pool.request("calc.stats", { handle, profile: "as-saved" });
result.stats.CombinedDPS; // Zahl aus PoB, mit result.calcId, pobVersion, calcProfile
result.stats.MinionCombinedDPS; // nur bei Minion-Skills: PoB hält sie im Block output.Minion, hier mit Präfix "Minion"; fehlt der Schlüssel, gibt es keinen Minion (nicht 0)
await pool.request("build.release", { handle });
await pool.close();
```

`request()` ist nach `CalcMethods` typisiert und validiert Parameter und
Ergebnis mit den Zod-Schemas des Vertrags. Fehler sind `CalcServiceError` mit
`kind` aus `CalcErrorKind` (`invalid_params`, `unknown_handle`,
`build_load_failed`, `calc_failed`, `timeout`, `worker_crashed`,
`protocol_mismatch`, `unknown_method`).

Kommandozeile (aus dem Repo-Wurzelverzeichnis, nach `pnpm --filter @astrolabe/calc build`):

```bash
node apps/calc/dist/cli.js stats tests/fixtures/witch_spark_lvl60.xml
node apps/calc/dist/cli.js stats <build-code> --profile as-saved --json
node apps/calc/dist/cli.js golden            # evals/golden über den Pool
node apps/calc/dist/cli.js bench --workers 2  # Messungen
```

## Aufbau

```
CalcPool (Node)                         PobWorker × N (LuaJIT, cwd = PoB/src)
  request(method, params)                 lua/worker.lua
   ├ Zod-Prüfung (Vertrag)                  ├ HeadlessWrapper.lua (PoB, einmal geladen)
   ├ Build-Code ⇄ XML (zlib)   ──JSON-RPC──▶ ├ build.load / export / release
   ├ Handle-Register (XML je Handle)  stdin  ├ calc.stats (+ Profil, mainSkill)
   ├ Warteschlange, Worker-Wahl      ◀────── └ Antwortzeilen mit @@ASTROLABE_RPC@@
   └ Timeout, Neustart, Recycling     stdout   (PoB-Logs → stderr)
```

- **Protokoll:** JSON-RPC 2.0, ein JSON-Objekt pro Zeile. Antworten tragen den
  Präfix `@@ASTROLABE_RPC@@`, weil PoB selbst auf stdout schreiben kann;
  `print()` leitet der Worker auf stderr um. Beim Start fragt der Supervisor
  `meta.version` ab und lehnt eine andere `CALC_PROTOCOL_VERSION` ab.
- **Ein Auftrag pro Worker:** PoB hat genau ein Build-Objekt. Der Supervisor
  schickt einem Worker erst dann die nächste Anfrage, wenn die vorige
  beantwortet ist; weitere Anfragen warten in einer Warteschlange.
- **Handles gelten im ganzen Pool.** Der Supervisor merkt sich das XML je
  Handle und lädt es bei Bedarf in den Worker, der die Anfrage bedient. Er
  bevorzugt einen freien Worker, der den Build schon hat. Nach einem Neustart
  wird der Build automatisch neu geladen. Zustände sind unveränderlich: ein
  Profil oder `mainSkill` wird bei jeder Rechnung auf den gespeicherten Build
  angewandt, nie in ihn hinein.
- **Build-Codes** dekodiert und kodiert der Supervisor (Base64url + zlib), weil
  PoBs Headless-Modus `Inflate/Deflate` nur als leere Platzhalter hat. Grenze:
  `MAX_BUILD_PAYLOAD_CHARS` aus dem Vertrag, auch nach dem Entpacken.
- **Prüfung vor dem Laden:** Der Worker prüft das XML mit PoBs eigenem
  XML-Parser (Wurzel `PathOfBuilding2` mit `<Build>`), weil PoB bei kaputtem
  XML stillschweigend einen leeren Build lädt. PoE1-Builds werden abgelehnt.
  Meldet PoB beim Laden einen Fehler (`launch.promptMsg`), wird daraus
  `build_load_failed`.
- **Timeout:** Antwortet ein Worker nicht innerhalb von `requestTimeoutMs`,
  wird er beendet (PoB hängt dann in einer Rechnung) und neu gestartet; die
  Anfrage endet mit `timeout`.
- **Absturz:** Die laufende Anfrage endet mit `worker_crashed` samt den letzten
  PoB-Ausgabezeilen; der Worker wird neu gestartet (mit Wartezeit). Nach
  `maxStartFailures` Fehlstarts in Folge gibt der Pool den Platz auf; sind alle
  Plätze aufgegeben, scheitern Anfragen sofort statt ewig zu warten. Der Pool
  wiederholt keine Anfrage selbst; das entscheidet der Aufrufer.
- **Recycling:** Nach `recycleAfterRequests` Anfragen wird ein Worker ersetzt.

## Ergebnis von `calc.stats`

- `stats`: alle Zahlen aus PoBs `build.calcsTab.mainOutput` (oberste Ebene),
  Namen 1:1 von PoB. Nicht endliche Werte (∞, NaN) stehen nicht in `stats`,
  sondern werden in `warnings` genannt.
- `warnings`: PoBs eigene Hinweise aus der Seitenleiste (z. B. nicht erfüllte
  Anforderungen, zu viele Punkte).
- `unsupportedMods`: Item-Zeilen, die PoB nicht oder nur teilweise versteht
  (`modLine.extra`, rot in PoB), und Zeilen verteilter Passives, für die PoB
  keine oder nur teilweise Mods hat (dieselbe Regel wie PoBs Tree-Tooltip).
- `unsupportedModSources`: dieselben Zeilen, je mit jeder Quelle (`item` mit
  PoB-Slot-Name oder `passive` mit Knoten-Id), sortiert; so kann der Guide sagen,
  welches Item oder welcher Knoten nicht mitgerechnet ist.
  Es zählt nur, was PoBs eigene Rechnung anwendet (Liste der angewendeten Items der
  Rechenumgebung, dazu aktive Flasks und Charms): nicht das Item des inaktiven
  Waffen-Sets, nicht `Ring 3` ohne Zusatzslot, nicht ein Jewel in einem Socket ohne
  vergebenen Passive oder ohne Elternsockel, und nicht ein Jewel über seinem Limit
  (`Limited to`). Ausnahme: Mit „Necromantic Talisman“ wirken die Mods des Amuletts auf die Minions und zählen weiter. Gesockelte Jewels heißen `Jewel <Knoten-Id>`
  (PoBs Slot-Name; die Id ist die PoB-Knoten-Id des vergebenen Sockets und damit
  die Katalog-Id des `PassiveNode`). Der Worker kennt keine Katalognamen: Den
  Socket benennt der Verbraucher über den Katalog (`calc_evaluate` in
  `apps/server`: „the jewel in socket <Name>“).
  Radius-Jewels: Eine Zeile „… Passive Skills in Radius also grant <Mod>“ markiert PoB nie
  rot, liest `<Mod>` aber erst beim Anwenden auf Passives im Radius und lässt ihn still weg,
  wenn sein Parser ihn nicht versteht. Der Worker führt PoBs eigene Jewel-Funktion der Zeile
  deshalb auf PoBs Stellvertreter-Passives aus (klein, Attribut, Notable wie in `CalcSetup.lua`)
  und meldet die Zeile, wenn sie dabei keinen Mod ergibt (auch in `calc.itemPower`); was PoB im
  Radius rechnet, bleibt ungemeldet. Test: `test/radius-jewel.pob.test.ts`, darin auch ein
  Abgleich aller solchen Zeilen aus PoBs Daten (`test/fixtures/radius-grant-lines.lua`).
  Grenze: Bei anderen Basen (z. B. Uniques) wendet PoB die Funktion auf die echten Knoten im
  Radius an, jeden Typ außer Mastery. Eine Zeile für einen Knotentyp ohne Stellvertreter
  (etwa Keystones) würde der Worker fälschlich melden. Die Daten der gepinnten Version haben
  keine solche Zeile; der Datenabgleich nutzt dieselben Stellvertreter und fände sie nicht.
- `mainSkill`: das Label der Hauptgruppe, wie PoB es im Hauptskill-Menü zeigt
  (eigenes Label oder die aktiven Skills der Gruppe). Genau dieses Label nimmt
  `calc.stats` auch als Eingabe; mehrdeutige Labels sind `invalid_params`.
- `calcId`: `calc-` + SHA-256 über PoB-Version, Daten-Release, Daten-Hash,
  Profil (ID und Hash), `inputHash` und den gewählten Hauptskill. Gleiche Rechnung, gleiche
  ID; sie taugt damit als Cache-Schlüssel.
- `inputHash`: SHA-256 des geladenen Build-XML (nach Dekodierung des Codes).
- `dataReleaseId`: wird beim Start übergeben. Ohne veröffentlichtes
  Daten-Release (lokale Entwicklung) meldet der Worker
  `poe2-<Spielversion laut PoB>+r0`; Revision 0 vergibt die Daten-Pipeline nie.
- `meta.version.dataHash`: SHA-256 über alle `.lua`/`.json`-Dateien in PoBs
  `src/Data` und `src/TreeData` (Bilder ausgenommen), beim Pool-Start berechnet.

## `CalcPool.baseBuild(classId)`

Nicht Teil des Vertrags. PoB legt einen neuen Build der Klasse an (Level 1,
nur der Klassenstart vergeben, keine Items, keine Skills) und exportiert ihn als
XML: `{ format: "xml", payload }`. Das Ergebnis geht in `build.load` und ist der
Ausgangszustand für `diffBuildState` (`packages/calc-client`). Das Level ist fest auf 1 gesetzt (`characterLevelAutoMode="false"`), sonst
rechnet PoB es aus den vergebenen Punkten hoch. Der Klassenstart ist in der
Vorlage vergeben, steht aber nicht in `BuildState.tree`; `diffBuildState`
fasst ihn nie an. Eine Klasse, die es im Baum nicht gibt, ist
`invalid_params`. So liegt keine handgeschriebene
Vorlage im Repo, und die Vorlage passt immer zur geladenen PoB-Version.

## `calc.nodePower`

Der Worker liefert intern (`tree.reachable`, nicht Teil des Vertrags) die
Passives, die PoB mit dem Baum verbinden kann, mit ihren Pfadkosten (Zahl der
noch nicht vergebenen Knoten auf PoBs kürzestem Pfad, der Knoten selbst
eingeschlossen). `tree.reachable` nennt dazu den Pfad selbst (die noch nicht vergebenen Knoten,
der nächste am Baum zuerst, das Passive zuletzt). Jedes Passive wird wie ein
`calc.evalBatch`-Kandidat mit `allocateNodes` über genau diesen Pfad
(gemeinsamer Baum) gerechnet; ein einzelner Knoten würde PoB den Pfad selbst
ergänzen lassen, und die Baumprüfung des Patches (#312) lehnt Passives ab, die
der Patch nicht nennt, `pathCost` und `calcId` kommen aus
PoB. Ohne `candidates` sind es alle erreichbaren Passives; eine Liste mit
einem vergebenen, unbekannten oder nicht erreichbaren Knoten ist
`invalid_params`. Scheitert PoB bei einem Passive, scheitert die ganze Anfrage
(kein Ersatzeintrag).

Hinweise für den Optimierer: PoB vergibt über den kürzesten Pfad; beginnt er an
einem Knoten eines Waffensatzes, macht die Vergabe diese Wurzelkette zu
gemeinsamen Knoten (die Deltas enthalten das), bei Wahlknoten werden andere
Optionen abgewählt. Knoten im Radius eines Juwels mit unverbundener Vergabe
kosten 1. Haupt- und Aufstiegspunkte werden nicht begrenzt: bei vollem Budget
liefert `nodePower` trotzdem Deltas. Ein Passive, an dem PoB scheitert, fällt
erst nach dem ganzen Durchlauf auf.

Kosten (Golden `pr2-synthetic-fixture`, 2 Worker): 3883 Passives sind
erreichbar, `tree.reachable` braucht ~30 ms, 12 Kandidaten ~5 s, also ~0,43 s je
Passive. Ein Vollsweep ohne `candidates` dauert damit bei 2 Workern etwa 28
Minuten, bei 4 etwa die Hälfte. Der Aufrufer sollte `candidates` auf eine
Vorauswahl begrenzen oder den Sweep als Hintergrundauftrag einplanen.

## `calc.treePower` (Tree-Editor)

PoBs eigener Power-Report (`CalcsTab:PowerBuilder`), den PoB als Heatmap über den
Tree legt: Jeder Passive des Haupt-Trees und der eigenen Ascendancy wird allein
in PoBs Rechner (`GetMiscCalculator`) hinzugenommen (`allocate`) bzw., wenn er
vergeben ist, herausgenommen (`remove`). `offence`/`defence` liefert PoBs
`CalculateCombinedOffDefStat` (Offence = relative Änderung der kombinierten DPS
inkl. Minions, Defence = PoBs gewichtete Summe aus Leben, Rüstung, ES, Ausweichen
und Regeneration), `max` ist PoBs `powerMax` (nur erreichbare, nicht vergebene
Passives des Haupt-Trees), `distance` PoBs `pathDist`. Dazu die Änderung jeder
angefragten Metrik (nur Metriken, die sich ändern). Passives mit gleichen Stats
(PoBs `modKey`) teilen sich eine Rechnung, wie in PoB. Weggelassen werden wie in
PoB Starts, Passives ohne Stats, gewährte Passives, von einer nicht vergebenen
Ascendancy gesperrte Passives und die Passives fremder Ascendancies. Eine Metrik,
die die Basis nicht kennt, lässt die Anfrage scheitern; eine nicht endliche Zahl
ebenso, nie 0. Gemessen (Boneshatter Endgame, 1 Worker): ~3400 Passives in ~5,6 s.
Die Deltas stimmen mit einem echten Patch plus `calc.stats` überein
(`test/tree-power.pob.test.ts`).

## `calc.itemPower`

Was eine Mod-Zeile oder ein ganzes Item in einem Slot wert ist (Grundlage für
Gear-Prioritäten und "Gewinn pro Divine"; Preise kommen getrennt). Zwei Schritte:

1. Der Worker (intern `item.candidates`, nicht Teil des Vertrags) macht aus jedem
   Kandidaten das Item, das in den Slot kommt. `mod`: PoB schreibt das Item des
   Slots neu (`Item:BuildRaw`), hängt die Zeile hinter die expliziten Mods und liest
   das Ergebnis mit seinem eigenen Item-Parser. Die Zeile muss genau ein weiterer
   expliziter Mod werden, den PoB rechnet; sonst scheitert der Kandidat (leerer Slot
   oder keine Mod-Zeile: `invalid_params`, Zeile, die PoB nicht rechnet:
   `calc_failed`). `item`: PoBs Item-Parser liest den Text, der Slot muss ihn nehmen
   (dieselbe Prüfung wie `setItem`); Zeilen, die PoB nicht rechnet, stehen im
   Ergebnis unter `unsupportedLines`.
2. Jedes Item geht als `setItem`-Kandidat durch `calc.evalBatch` (eigener temporärer
   Zustand, voller Pfad). Deltas, `calcId` und Fehler kommen von dort.

Ein unbekannter Slot oder eine Metrik, die in der Basis fehlt, lässt die ganze
Anfrage scheitern (`invalid_params`); alles andere scheitert je Kandidat, nie mit
Delta 0. Das gilt auch, wenn kein Kandidat bis zur Rechnung kommt: dann gibt es
trotzdem `base`. Ein Item im inaktiven Waffen-Set rechnet PoB nicht mit; sein Delta
ist dann PoBs Ergebnis, kein Fehler.

Kosten wie `calc.evalBatch` auf dem vollen Pfad (je Kandidat Patch plus Neuladen,
~0,8 s, verteilt auf die Worker). Ein schneller Pfad wie bei Baum-Kandidaten
(Item live tauschen und zurücksetzen) fehlt noch. Test: `test/item-power.pob.test.ts`
(Slots, Items und Mod-Zeilen aus dem Golden Build; erwartete Deltas sind PoB-Ergebnisse
getrennter Zustände mit und ohne Zeile bzw. Item).

## `build.applyPatch`

Ein Patch wendet eine Liste von Ops auf eine Kopie des Builds an und liefert
einen **neuen Handle**; der alte Zustand bleibt unverändert. Die Ops nutzen
PoBs eigene Funktionen (bei `setSkill`/`removeSkill` mit denselben Regeln wie
die Skill-Liste: Gruppen aus ausgerüsteten Items sind geschützt, die
Hauptgruppe wandert mit). Die Zahlen eines Patch-Zustands gehören immer zum
gespeicherten XML: der nächste Rechenlauf lädt es frisch (+~0,5 s), statt auf
dem im Speicher veränderten Build zu rechnen. Scheitert eine
Op, scheitert der ganze Patch (`invalid_params` mit `op <n> (<name>)` im
Detail), und es entsteht kein halber Zustand.

| Op | Umsetzung in PoB | ID-Form (aus dem Katalog) |
| --- | --- | --- |
| `setLevel` | Charakterstufe, schaltet die automatische Stufe ab | – |
| `setClass` | `PassiveSpec:SelectClass`; nicht verbundene Passives verwirft PoB, das steht dann in `warnings` | Klassenname (`characterClass.id`) |
| `setAscendancy` | `PassiveSpec:SelectAscendClass` | `internalId` der Ascendancy (`ascendancy.id`) |
| `allocateNodes` | `PassiveSpec:AllocNode` mit PoBs Pfadsuche; optional `weaponSet` (PoBs `allocMode`, 0 = gemeinsam, 1 oder 2). Nicht erreichbar = Fehler; schon vergebene Knoten bleiben unverändert (Warnung bei anderem Set) | Knoten-ID (`passiveNode.id`) |
| `deallocateNodes` | `PassiveSpec:DeallocNode`, inklusive abhängiger Knoten | Knoten-ID |
| `setAttribute` | wählt bei einem vergebenen Attribut-Passive („+5 to any Attribute“) `str`, `dex` oder `int`: `PassiveSpec:SwitchAttributeNode` mit dem Index der Option, der über ihren Namen (`Strength`, `Dexterity`, `Intelligence` in den Baumdaten) gefunden wird, danach baut der Worker den Baum neu auf. Ein Knoten ohne diese Op behält PoBs Standard (Stärke); die Wahl geht beim Abwählen des Knotens verloren (PoB) und steht im gespeicherten XML (`AttributeOverride`). Kein Attribut-Passive oder nicht vergeben = `invalid_params` | Knoten-ID |
| `setSkill` | ersetzt oder ergänzt die Skill-Gruppe mit dem Label `groupKey` (mehrdeutiges Label = `invalid_params`, Gruppen ohne Label heißen nach ihrem Skill-Namen, den PoB als `displayLabel` setzt); aktive Gem plus Supports, geprüft gegen PoBs Gem-Daten. `weaponSet` kennt PoB für Gruppen nicht, er wird abgelehnt. `statSet` (1-basiert, seit contracts 0.72.0) wählt den Stat-Set der aktiven Gem, den PoB rechnet (`statSet`/`statSetCalcs` je Granted Effect, Export und Reload behalten ihn); ein Index über der Zahl der Sets ist `invalid_params`, ohne Feld rechnet PoB den ersten | Gem-Metadata-ID (`gem.id`) |
| `removeSkill` | entfernt die Gruppe mit dem Label `groupKey` | – |
| `setItem` | liest den Item-Text mit PoBs Item-Parser, prüft den Slot, rüstet aus | PoB-Slotname |
| `removeItem` | leert den Slot | PoB-Slotname |
| `setConfig` | setzt eine Option im Config-Tab des Builds (gleiche Prüfung wie Profile) | PoB-Optionsname |

Der neue Zustand ist PoBs gespeichertes XML nach dem Patch. Die Zahlen im
Speicher, nach Export und Neuladen und auf jedem Worker sind gleich (Test in
`test/patch.pob.test.ts`). Kosten: ca. 270 ms für Patch und Speichern auf
geladenem Build; liegt im Worker gerade ein anderer Zustand, kommt ein
Neuladen dazu. Für viele Kandidaten ist `calc.evalBatch` gedacht.

## `allocateNodes`: Reihenfolge und Pfade

PoBs `AllocNode` vergibt zu einem Knoten immer seinen kürzesten Pfad und
berechnet danach alle Pfade des Baums neu (gut 30 ms bei einem Endgame-Baum,
je Aufruf). Der Worker nutzt das so:

- **Reihenfolge** (geteilter Baum, kein Waffenset): Die Knoten einer Op werden
  in einer Reihenfolge vergeben, in der jeder schon am Baum liegt (PoBs Pfad zu
  ihm ist er selbst): immer der erste der Liste, der das erfüllt. Eine schon
  gültige Reihenfolge bleibt unverändert. Vorher nahm der Worker die Liste
  stur der Reihe nach; stand ein Knoten zu früh, vergab PoB einen eigenen Pfad
  zu ihm, also Passives, die niemand bestellt hatte (gemessen 29.11.2026: das
  Ergebnis einer Baumsuche mit 123 Punkten bekam so 3 Punkte zu viel). Hängt ein
  Knoten gar nicht über die Knoten der Op am Baum, vergibt PoB weiter seinen
  Pfad.
- **Prüfung des Ergebnisses:** Nach jedem Patch vergleicht der Worker PoBs Baum
  mit dem bestellten: Kein Passive darf dazukommen, das keine Op nennt, und
  jedes Passive, das eine `allocateNodes`-Op nennt (und keine spätere
  `deallocateNodes`-Op), muss vergeben sein. Dass `deallocateNodes` auch
  abhängige Knoten entfernt, bleibt erlaubt (siehe Tabelle), solange keiner davon
  bestellt ist. Patches mit `setClass` oder `setAscendancy` prüft er nicht (PoB
  entfernt dann gewollt Knoten). Eine Abweichung ist eine Warnung von
  `build.applyPatch` (`PobCalc` und der Optimizer brechen dann ab). In
  `calc.evalBatch` scheitert ein Baum-Kandidat mit Warnung (`calc_failed`, auf
  dem schnellen und dem vollen Pfad gleich): seine Zahlen gehörten zu einem
  anderen Baum.
- **Ein Pfad auf einmal:** Sind die Knoten einer Op genau PoBs eigener Pfad zum
  letzten von ihnen (geteilter Baum, keine Multiple-Choice- oder
  Intuitive-Leap-artigen Knoten, Pfad beginnt nicht in einem Waffenset), ruft
  der Worker `AllocNode` einmal für den letzten auf statt einmal je Knoten.
  `AllocNode` markiert die Pfadknoten genauso wie einzeln vergebene Knoten;
  der Zustand ist derselbe, nur mit einer Neuberechnung der Pfade statt einer je
  Knoten (Test `patch.pob.test.ts`, gleiche gespeicherte Knoten, alle Stats
  exakt gleich). `calc.evalTree` zählt solche Patches (`timing.pathsAtOnce`,
  im Event `batch-timed`).

## `calc.evalBatch`

Jeder Kandidat wird per `build.applyPatch` in einen eigenen, temporären Zustand
gelegt und wie jeder Build mit `calc.stats` gerechnet (seine `calcId` ist also
eine echte `calcId`). Die Kandidaten laufen parallel auf allen Workern; der
Temp-Zustand wird danach freigegeben. Zurück kommen `base` (volles Ergebnis)
und je Kandidat die Deltas (`Kandidat − Basis`) der angefragten Metriken oder
ein Fehler `{kind, detail}`; ein fehlgeschlagener Kandidat lässt den Rest
unberührt. Eine Metrik, die in der Basis fehlt, ist `invalid_params`; fehlt sie
nur beim Kandidaten, scheitert dieser (kein Ersatzwert). Kosten auf dem vollen Pfad: je Kandidat
Patch (~0,3 s) plus Neuladen (~0,5 s), verteilt auf die Worker.

**Schneller Pfad für Baum-Kandidaten** (`fastTreeEval`, Standard an): Kandidaten,
deren Ops nur `allocateNodes`/`deallocateNodes` sind, werden nicht in einen
eigenen Zustand gespeichert und neu geladen. Der Worker (internes `calc.evalTree`,
nicht Teil des Vertrags) wendet sie auf den geladenen Build an, liest die Stats
und setzt den Passive-Tree zurück. Das Zurücksetzen nutzt PoBs eigenes
`PassiveSpec:ImportFromNodeList` mit dem Zustand, wie ihn `PassiveSpec:Save`
schreibt (ohne freie Granted-Knoten, mit Waffensets und Sekundär-Ascendancy;
PoBs `CreateUndoState` tut das nicht und liefert nach dem Zurücksetzen andere
Zahlen, z. B. `sharedManaEffectiveLife`). Nach einem Chunk (`fastTreeChunk`
Kandidaten je Worker-Anfrage) wird der Baum wieder zurückgesetzt und **alle**
Stats werden mit der Basis verglichen. Zusätzlich vergleicht der Worker nach jedem Zurücksetzen billig die Struktur des
Baums (Knoten, Waffensets, Klasse, Mastery). Weicht etwas ab (`tree-drift`-Event),
wird nichts aus dem Chunk verwendet: der Worker lädt den Build neu und die
Kandidaten laufen über den vollen Pfad. Scheitert ein Chunk als Ganzes (Worker-Fehler,
unlesbare Antwort, `tree-fallback`-Event), läuft er ebenfalls über den vollen Pfad;
der Batch scheitert dadurch nicht. Ein verworfener Chunk kostet den schnellen Versuch zusätzlich zum vollen Lauf; deshalb bleibt ein Build nach `fastTreeMaxFailures` verworfenen Chunks dauerhaft auf dem vollen Pfad (Event `tree-fast-disabled`), danach ist der Worst Case der alte Pfad (bis dahin werden höchstens so viele Chunks doppelt gerechnet). Nach einem schnellen Chunk lädt der Worker den
Build vor `build.applyPatch` und `tree.reachable` neu (gleiche Zahlen, aber PoBs
Objekt hat nicht die gespeicherte Form), damit gespeicherte Zustände und `inputHash`
nicht von der Vorgeschichte des Workers abhängen. Die `calcId` eines schnellen Kandidaten
wird aus der Basis-`calcId` und seinen Ops abgeleitet; sie identifiziert nur den
Kandidaten (siehe Vertragshinweis), die Zahlen sind gleich denen des vollen
Pfades (Test `patch.pob.test.ts`, alle Stats des Builds, exakt gleich).
Gemessen (Golden `pr2-synthetic-fixture`, 96 Kandidaten, warm): 1 Worker
752 → 140 ms je Kandidat, 4 Worker 222 → 45 ms.

`build.export` liefert genau das XML, aus dem `inputHash` berechnet wurde. Mit
`profile` (dazu optional `overrides` und `mainSkill`) lädt der Worker den Zustand wie
`calc.stats`, schreibt Profil, Overrides und Hauptskill in den Config-Tab und speichert
den Build neu; PoB zeigt beim Öffnen dann dieselben Zahlen wie das Ergebnis mit diesem
Profil (`test/export-profile.pob.test.ts` prüft das mit den Profilen aus
`config/calc-profiles` und den Kennzahlen aus `config/web/guide-stats.json`).

## Konfiguration

- `config/calc/pool.json`: Größe (`"auto"` = min(`maxWorkers`, CPU-Kerne − 1,
  freier Speicher / 2 / `workerMemoryMb`), mindestens 1), Timeouts, Recycling,
  Neustart-Regeln, LuaJIT-Speicherbereinigung (`luaGc`), schneller Baum-Pfad
  (`fastTreeEval`, `fastTreeChunk`, `fastTreeMaxFailures`).
- `config/calc-profiles/<id>.json`: Calc-Profile. Ein Profil setzt Optionen aus
  PoBs Config-Tab, mit PoBs eigenen Optionsnamen (`Modules/ConfigOptions.lua`).
  Der Worker lehnt unbekannte Optionen und Werte ab, die nicht zum Typ der
  Option passen (`check` = boolean, Zahlen, `list` = einer der Listenwerte).
  Leeres `config` = genau die im Build gespeicherte Konfiguration.
  Standardprofile: `as-saved` (Build wie gespeichert), `mapping` (normaler
  Gegner), `pinnacle` (Pinnacle-Boss) und `uber` (Uber-Pinnacle-Boss). Die
  Gegnerwahl ist PoBs Option `enemyIsBoss` mit ihren Listenwerten `None`,
  `Pinnacle` und `Uber` (`Modules/ConfigOptions.lua` im gepinnten PoB v0.23.1,
  Liste in Zeile 1964, Wirkung von `Uber` ab Zeile 2079); wir legen keine
  eigenen Gegnerwerte fest. `test/boss-profiles.pob.test.ts` prüft `uber` mit
  echtem PoB an einem Golden Build. Welche Profile eine Stufe verwendet, legt
  der Server fest (`config/agents/stages.json`).
- Overrides: `calc.stats`, `calc.evalBatch`, `calc.nodePower` und
  `calc.itemPower` nehmen
  optional `overrides` (PoB-Optionsname → Wert) an. Freitext-Optionen (z. B.
  `customMods`) sind als Override gesperrt, weil sie beliebige Mod-Zeilen ohne
  Katalog-ID einschleusen würden. Das Ergebnis nennt die verwendeten Overrides
  im Feld `overrides`.
  Sie gelten nach dem Profil und gewinnen gegen dieses; so passt der Spieler
  Gegner, Bedingungen und Buffs an. Dieselbe Prüfung wie bei Profilen, und sie
  gehen in die `calcId` ein (ohne Overrides bleibt die `calcId` wie vorher).

## Messungen (Phase 0)

PoB v0.23.1, Linux-Container mit 4 Kernen, Build `pobb-ljOBlCON5WGB`
(Stufe 95, 11 Skill-Gruppen), Stand 24.11.2026. Werte für Windows schreibt
der Workflow `calc.yml` in sein Log.

| Messung | Wert |
| --- | --- |
| Kaltstart eines Workers (PoB laden, inkl. Daten-Hash) | ca. 1,4 s |
| `build.load` (Build in PoB laden und rechnen) | 450–650 ms |
| `calc.stats` auf schon geladenem Build | 3–8 ms |
| Wechsel des Profils (mit Überschreibungen) oder des Builds im selben Worker | wie `build.load` |
| Speicher je Worker mit `luaGc` 150/200 | ca. 380–460 MB, stabil über 40 Ladevorgänge |
| Speicher je Worker mit LuaJIT-Standard (pause 200) | wächst auf ca. 900 MB, Laden ca. 400 ms |
| Durchsatz Laden + Rechnen, 2 Worker | ca. 1,8 Builds/s |

Zum Vergleich: der Python-Wrapper brauchte 2,4–3 s pro Build, weil er PoB für
jeden Aufruf neu startete.

Folgerungen: Teuer ist das Laden eines Builds, nicht das Rechnen. Optimierer
(`calc.evalBatch`, `calc.nodePower`) müssen deshalb Änderungen auf den schon
geladenen Build anwenden, statt für jeden Kandidaten neu zu laden; das ist die
Aufgabe der nächsten PRs. `workerMemoryMb` steht auf 500.

## Tests

```bash
pnpm --filter @astrolabe/calc test
```

- `test/pool.test.ts`: Supervisor gegen einen Fake-Worker
  (`test/fixtures/fake-worker.mjs`, deterministische Fantasiewerte): Laden,
  Codes, Export, Fehlerarten, Warteschlange über mehrere Worker, Absturz mit
  Neustart, Timeout, Protokollfehler, Recycling, Fehlstart, Versionskonflikt.
  Läuft überall ohne PoB.
- `test/attribute.pob.test.ts`: `setAttribute` gegen das echte PoB (Int steigt, Str sinkt, Wahl übersteht Export und Neuladen); die Knoten stammen aus dem `AttributeOverride` eines Golden Builds.
- `test/patch.pob.test.ts`: `build.applyPatch` gegen das echte PoB; alle IDs,
  Slots und Item-Texte stammen aus den Golden-Build-Dateien.
- `test/item-power.pob.test.ts`: `calc.itemPower` gegen das echte PoB, ebenso
  nur mit Daten aus den Golden-Build-Dateien.
- `test/tree-power.pob.test.ts`: `build.describeTree` und `calc.treePower` gegen das
  echte PoB; die erwarteten Änderungen sind PoB-Rechnungen echter Patches.
- `test/pob.test.ts`: gegen das echte PoB: alle Golden Builds, gleiche Zahlen
  für XML, Code und re-exportiertes XML, Profil ohne Seiteneffekt, `mainSkill`,
  fehlerhafte Builds und Profile, abgeschossener Worker. Ohne `.pob/`
  übersprungen; mit `ASTROLABE_REQUIRE_POB=1` (CI) ist fehlendes PoB ein
  Fehler.
- CI: `.github/workflows/calc.yml` unter Linux und Windows (nativ, MSVC-
  `luajit.exe` neben PoBs `lua51.dll`), dazu Golden Builds über den Pool und
  ein PoB-Pfad mit Umlauten und Leerzeichen.

## Offen

- Vertrags-PR: Antwort-Marker `@@ASTROLABE_RPC@@` im Kommentar von
  `calc/rpc.ts` festhalten und das Profil-Dateiformat (`CalcProfileFile`) nach
  `packages/contracts` verschieben.
- Echtes Daten-Release durchreichen, sobald die App Daten-Releases lädt; bis
  dahin meldet der Worker `+r0` (lokal).
- Windows-Benutzerpfade außerhalb der ANSI-Codepage (LuaJIT öffnet Dateien
  über ANSI-APIs): mit dem Installer-Ticket prüfen.

- Weitere RPC-Methoden (siehe oben), Ergebnis-Cache (`calcId` ist der Schlüssel).
- PoB als Submodul `vendor/PathOfBuilding-PoE2` und `luajit.exe` als
  Release-Artefakt für den Installer; bis dahin `.pob/` aus `tools/setup_pob.sh`.
- Pools je PoB-Version (Schattenbetrieb bei PoB-Updates).
- Die Python-Werkzeuge (`tools/golden_builds.py record`, `real-builds.yml`)
  nutzen noch `pob_bridge`; sie laufen nur in CI und beim Entwickeln, nicht beim
  Nutzer.

## Gebündelt in CommonJS (Desktop-App)

Im CJS-Bundle der Desktop-App gibt es kein `import.meta.url`: `WORKER_LUA` ist dort `undefined`, und
`PobInstall.workerLua` muss gesetzt sein (`workerLuaOf` wirft sonst `worker_crashed`).
