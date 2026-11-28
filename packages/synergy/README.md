# @astrolabe/synergy

Synergie-Kandidaten (F-26, ADR-0008): eine reine, deterministische Funktion vom
Mechanik-Index eines Daten-Release (`MechanicsIndex`) und dem Katalog zu einer
gerankten Liste `SynergyCandidate` (Vertrag `packages/contracts/src/synergy`).
Ein Kandidat ist eine Frage an PoB, keine Aussage: Erst die Messung (Basis, +A,
+B, +A+B) entscheidet, ob etwas in den Guide darf. Das Paket enthält kein
Spielwissen und keine Spielzahlen; alle Schlüssel, Vorzeichen und Entitäten
kommen aus dem Index, Gewichte und Grenzen aus `config/synergy/candidates.json`.

```ts
const prepared = prepareSynergyIndex(index, createSynergyCatalog({ ... }), config); // einmal je Release
const { candidates, skipped, unknownEntities, filtered } = deriveCandidates(prepared, {
  build: { ascendancyId, present, satisfiedKeys }, // optional
  notes, // Recherche-Notizen des Release, optional
});
selectCandidates(candidates, { refs, keys, relations, includeUncalibrated, limit });
```

Für den Server gibt es den Port `createSynergyCandidateSource(config)` mit
`candidates({ index, catalog, filter, build?, notes, rarityIds?, slotIds?, satisfiedKeys? })`:
alle Treffer nach Rang, der Server schneidet auf `limit`. Die Vorbereitung wird
je Index- und Katalog-Objekt gecacht.

## Beziehungen

Grundlage sind die Facetten je Zeile. Ein `effect` gegen das übliche Vorzeichen
des Schlüssels (`usualPolarity`) ist ein **Nachteil**; ohne übliches Vorzeichen
heißt nichts Nachteil.

| Beziehung             | Provider (A)                           | Consumer (B)                         | Sicherheit |
| --------------------- | -------------------------------------- | ------------------------------------ | ---------- |
| `neutralizesDrawback` | Nachteil auf K                         | `overrides` K                        | hoch       |
| `exploitsDrawback`    | Nachteil auf K                         | `scalesWith` K / `mentions` K        | hoch / niedrig |
| `enables`             | `grants` K (Namensräume aus Config)    | `requires` oder `scalesWith` K       | hoch       |
| `scales`              | `effect` K im üblichen Vorzeichen, nur Arten aus `scalesProviderKinds` | `scalesWith` K | hoch |
| `itemCondition`       | –                                      | `requires itemCondition:R` + `requires slot:S` in derselben Zeile | hoch |
| `mentions`            | `effect`/`grants` K                    | `mentions` K                         | niedrig    |

- **Gleichnamige Schlüssel** in Namensräumen aus `equivalentNamespaces` (Standard
  `mod` ↔ `stat`) werden verknüpft, immer mit niedriger Sicherheit, und der
  Kandidat nennt beide Schlüssel. **Annahme (gegen den echten Index zu prüfen):**
  PoB nennt Modifier und Ausgabewert oft gleich.
- `itemCondition`: Die Seltenheit ist der Name der Bedingung, wenn das Release
  eine Seltenheit mit dieser ID hat; sonst nennt die Anforderung nur den Slot.
  Ohne `slot`-Facette oder mit unbekanntem Slot entsteht kein Kandidat, der
  Schlüssel steht in `skipped`.
- Ein Paar (A, B) hat je Schlüsselmenge nur die stärkste Beziehung
  (Reihenfolge wie in der Tabelle); mehrere Schlüssel derselben Beziehung werden
  zu einem Kandidaten zusammengefasst.
- `lines` nennt nur die Zeilen, auf denen die Beziehung ruht; `pobSupport` ist
  die schwächste Unterstützung dieser Zeilen.

## Rang

`Gewicht(Beziehung) × Seltenheit × Gewicht(Sicherheit) × Gewicht(PoB-Support) × Bonus(im Build)`,
Seltenheit = Mittel über die Schlüssel von `ln(1 + Entitäten / Entitäten mit dem Schlüssel)`.
Seltene Schlüssel sind die Nischen. Gleichstand nach ID. Der Wert ordnet nur und
verlässt das Paket nicht.

## ID

`syn_` + die ersten 16 Hex-Zeichen von SHA-256 über Beziehung, sortierte Schlüssel
und sortierte Mitglieder (Art, ID, Rolle). Zeilen und Release gehen nicht ein:
Dieselbe Kombination behält ihre ID über Releases, Messungen und Notizen finden
sie wieder.

## Filter für den Build

Mit `build` fallen Kandidaten weg (gezählt in `filtered`), wenn

- alle Mitglieder schon im Build sind (`allPresent`),
- ein Passive zu einer anderen Ascendancy gehört (`otherAscendancy`),
- eine beteiligte Zeile einen Schlüssel aus `buildRestrictionNamespaces`
  (Standard `skillType`, `skill`) verlangt, den der Build nicht erfüllt
  (`restrictedToOtherBuild`, nur mit `satisfiedKeys`),
- ein `enables` nur Schlüssel bringt, die der Build schon erfüllt (`alreadyEnabled`).

Ohne `satisfiedKeys` wird nicht nach Schlüsseln gefiltert: unbekannt heißt nicht
fehlend. Kandidaten mit einem Mitglied, das der Build hat, bekommen `inBuildBonus`.
`buildContext(buildState)` liest Ascendancy, Passives, Uniques und Mods aus einem
`BuildState`; Skill-Typen trägt der `BuildState` nicht, die liefert der Aufrufer.

## Ehrlichkeit statt Ersatzwert

- Schlüssel mit mehr Providern oder Consumern als `maxProvidersPerKey` bzw.
  `maxConsumersPerKey` je Beziehung sind keine Nische: Sie werden in `skipped`
  mit Anzahl gemeldet, nicht still abgeschnitten.
- Index-Entitäten ohne Katalog-Eintrag (G1) kommen in keinen Kandidaten und
  stehen in `unknownEntities`.
- Mehr als `maxCandidates` Kandidaten → `truncated: true`.
- Index und Katalog (oder eine Notiz) aus verschiedenen Releases →
  `SynergyInputError`. Ein Passive mit unlesbarer `ascendancyId` im Port ebenso.
- Jeder Kandidat wird vor der Rückgabe gegen `SynergyCandidate` geprüft.

## Recherche-Notizen

Passt eine Notiz (gleiches Release) zu einem Mechanik-Kandidaten, bekommt er ihre
`noteIds`. Zusätzlich werden Verknüpfungen nur zwischen den Entitäten der Notiz
gesucht, dort ohne Häufigkeitsgrenze; neue Kandidaten haben `origin: "research"`.
Notizen ganz ohne Verknüpfung über den Index stehen in `unlinkedNotes`.
