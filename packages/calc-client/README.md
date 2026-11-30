# @astrolabe/calc-client

Brücke zwischen den Entscheidungen im `BuildState` (`packages/contracts`) und dem
Calc-Service (`apps/calc`). Enthält keine Zahlen und kein Spielwissen; alles
Rechnen macht Path of Building (Leitprinzip 1).

## `diffBuildState(from, to, options?)`

Liefert die `PatchOp[]`, die den Zustand `from` (den der Calc-Service geladen
hat) in `to` überführen. Der Aufrufer schickt sie mit `build.applyPatch` an den
Pool und rechnet mit dem neuen Handle.

```ts
const ops = diffBuildState(loadedState, wantedState, { renderItem });
const { handle } = await pool.request("build.applyPatch", { handle: base, ops });
```

- Reihenfolge der Ops: Klasse, Ascendancy, Level, Passive (erst abwählen, dann
  vergeben, Waffensatz 0 zuerst), Skills, Items, Config.
- Nach einem Klassenwechsel wird die Ascendancy erneut gesetzt (PoB verwirft sie).
  Bei Klassen- oder Ascendancy-Wechsel und sobald Knoten abgewählt werden, wird
  der ganze Zielbaum erneut vergeben, weil PoB dabei abhängige Knoten entfernt;
  bereits vergebene Knoten bleiben unverändert. PoB vergibt beim Vergeben den
  kürzesten Pfad, dabei können Zwischenknoten entstehen, die nicht in `to`
  stehen. Wer den Baum exakt prüfen will, exportiert den neuen Zustand
  (`build.export`) und gleicht ihn mit `to` ab.
- Attribut-Wahl (`AllocatedNode.attribute`, contracts 0.45.0): nach den
  Passive-Ops folgt je Knoten mit geänderter Wahl eine `setAttribute`-Op. Ohne
  Wahl gilt PoBs Standard (`str`); nach einer Neu-Vergabe werden alle Wahlen
  abseits des Standards erneut gesetzt. Zustände ohne das Feld erzeugen keine Op.
- `SkillSetup.role` und `weaponSet` für Skills: `role` trägt keine Op (ändert
  sich nur sie, entsteht keine Op); `weaponSet` an Skills kennt PoB nicht und
  scheitert mit `PatchPlanError`.
- Skills werden über `SkillSetup.key` als `groupKey` verfolgt; Items über den Slot.
- Gleiche Zustände ergeben eine leere Liste.
- `renderItem(item, slot)` erzeugt den PoB-Itemtext aus einer `ItemSpec`. Das
  braucht Katalogdaten und wird deshalb vom Aufrufer geliefert; ohne Renderer
  scheitert ein geänderter Slot mit `PatchPlanError`.
- Was keine Op ausdrücken kann (Ascendancy entfernen, Config-Override
  zurücknehmen, doppelte Knoten, Skill-Keys oder Slots), wirft `PatchPlanError`
  statt still ignoriert zu werden.

## `measureItemPower(calc, request)` und `rankItemPower(report, metric)`

Gear-Prioritäten aus `calc.itemPower` (Vertrag seit contracts 0.36.0; genutzt vom
`ItemPowerService` in apps/server für die S7-Liste „was als Nächstes verbessern“):
`measureItemPower` schickt die Kandidaten (Mod-Zeilen oder ganze Items für einen
Slot) an den Calc-Service und gibt je Kandidat das Ergebnis samt Kandidat zurück.
Fehlgeschlagene Kandidaten bleiben als Fehler im Bericht. Passt die Antwort nicht
zu den Kandidaten (Anzahl, Reihenfolge, Schlüssel, fehlende Metrik in einem
Erfolg), wirft sie `ItemPowerError` statt zu flicken.

```ts
const report = await measureItemPower(pool, {
  handle, profile, slot, metrics: ["CombinedDPS"],
  candidates: [{ key: "line-1", kind: "mod", modLine }],
});
const { ranked, failed } = rankItemPower(report, "CombinedDPS");
```

`rankItemPower` ordnet die Erfolge nach dem Delta einer Metrik (größtes zuerst,
gleiche Deltas in Anfrage-Reihenfolge); Fehler stehen getrennt in `failed` und
werden nie als 0 mitsortiert. Es vergleicht nur Zahlen aus dem Bericht.
`calc` ist jeder `CalcRequester` (`CalcPool` aus `apps/calc` passt).

`ItemPowerFake` ist calc-fake für `calc.itemPower`: deterministische
Fantasiewerte (`fake.alpha`, `fake.beta`) je Slot und Kandidat, PoB-Version
`v0.0.0-calc-fake`, `failWhen` für Fehlerpfade. Nur für Logiktests. Wie der echte
Pool prüft er die Parameter gegen den Vertrag und lehnt doppelte Schlüssel ab;
andere Methoden und unbekannte Metriken lehnt er ebenfalls ab.

## Offen

- Der erste Zustand: `diffBuildState` setzt einen geladenen Ausgangs-Build voraus
  (`build.load`). Wie dieser für einen neuen `BuildState` entsteht, ist eine
  Entscheidung für den Server (Vorlage-XML je Klasse oder Import).
- `renderItem` aus dem Katalog (Unique, Basis plus Mods) folgt mit dem Katalog-SDK.
- "Gewinn pro Divine": Deltas aus `measureItemPower` geteilt durch Preise mit
  Herkunft `market` (fehlt ein Preis, „unkalibriert"); kommt mit dem Gear-Schritt
  der Pipeline.
