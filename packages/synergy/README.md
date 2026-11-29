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
const derivation = deriveCandidates(prepared, {
  build: { ascendancyId, present, satisfiedKeys }, // optional
  notes, // Recherche-Notizen des Release, optional
  filter: { refs, keys, relations, includeUncalibrated }, // optional, vor maxCandidates
});
selectCandidates(derivation.candidates, { limit });
```

Für den Server gibt es den Port `createSynergyCandidateSource(config)`:

- `candidates({ index, catalog, filter, build?, notes, rarityIds?, slotIds?, satisfiedKeys? })`
  liefert alle Treffer nach Rang; der Server schneidet auf `limit`/`offset`. Passen mehr als
  `maxCandidates`, wirft er `SynergyLimitError`, statt still abzuschneiden.
- `lookup(...)` liefert die ganze Ableitung mit allen Meldungen (unten).
- Die Vorbereitung wird je Index-Objekt, Katalog-Objekt und `rarityIds`/`slotIds` gecacht.
- Vom Katalog liest der Port nur Existenz, `ascendancyId` von Passives, `mods[].modId` von
  Uniques und `spawnWeights` von Mods; eine unlesbare Form ist ein `SynergyInputError`.

## Beziehungen

Grundlage sind die Facetten je Zeile. Facetten mit gleichem `modifier` stammen aus demselben
PoB-Modifier: Ein `requires` gehört zu dem Modifier, mit dem es den Wert teilt. Ein `effect`
gegen das übliche Vorzeichen des Schlüssels (`usualPolarity`) ist ein **Nachteil**; ohne
übliches Vorzeichen (und bei `mixed`, `flag`, `list`) heißt nichts Nachteil.

| Beziehung             | Provider (A)                                                           | Consumer (B)                                                  | Sicherheit     |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- | -------------- |
| `neutralizesDrawback` | Nachteil auf K                                                         | `overrides` K                                                 | hoch           |
| `exploitsDrawback`    | Nachteil auf K                                                         | `scalesWith` K / `mentions` K                                 | hoch / niedrig |
| `enables`             | `grants` K (Namensräume aus `enablesNamespaces`)                       | `requires` oder `scalesWith` K                                | hoch           |
| `scales`              | `effect` K im üblichen Vorzeichen, nur Arten aus `scalesProviderKinds` | `scalesWith` K                                                | hoch           |
| `itemCondition`       | –                                                                      | `requires itemCondition:R` + `requires slot:S`, gleicher Modifier | hoch           |
| `mentions`            | `effect`/`grants` K                                                    | `mentions` K                                                  | niedrig        |
| `noted`               | Notiz ohne Verknüpfung im Index: Mitglieder mit Rolle `member`         |                                                               | niedrig        |

- **Gleichnamige Schlüssel** in Namensräumen aus `equivalentNamespaces` (Standard
  `mod` ↔ `stat`) werden verknüpft, immer mit niedriger Sicherheit, und der Kandidat nennt beide
  Schlüssel. **Annahme (gegen den echten Index zu prüfen):** PoB nennt Modifier und Ausgabewert
  oft gleich.
- `itemCondition`: Der Name der Bedingung muss eine Seltenheits-ID des Release sein und der Slot
  eine Slot-ID des Release. Sonst entsteht kein Kandidat, und die Bedingung steht in `skipped`
  (`unknownItemCondition`, `unknownSlot`, `itemConditionWithoutSlot`). Ohne `rarities`/`itemSlots`
  im Release gibt es also keine `itemCondition`-Kandidaten.
- Mods, die nur auf Uniques stehen (Zeile eines Uniques, kein positives Spawn-Gewicht), vertritt
  das Unique; sie stehen in `representedByUnique` und sind nie selbst Mitglied. Rollbare Mods
  bleiben, auch wenn ein Unique sie trägt: Sie können auf einem anderen Gegenstand sitzen.
- Ein Paar (A, B) hat je Schlüsselmenge nur die stärkste Beziehung (`relationPriority` in der
  Config); mehrere Schlüssel derselben Beziehung werden zu einem Kandidaten zusammengefasst.
- `lines` nennt nur die Zeilen der Modifier, auf denen die Beziehung ruht; `pobSupport` ist die
  schwächste Unterstützung dieser Zeilen. Weil der Vertrag Zeilen mit `support: none` keine
  Facetten erlaubt, ist `none` aus dem Index nicht erreichbar; solche Zeilen werden zu Hinweisen
  erst über Recherche-Notizen oder eine spätere Stufe. `includeUncalibrated: false` blendet
  `none` aus, Recherche-Kandidaten ohne bekannten Support bleiben.

## Rang

`Gewicht(Beziehung) × Seltenheit × Gewicht(Sicherheit) × Gewicht(PoB-Support) × Bonus(im Build)`.
Seltenheit: je Rolle des Kandidaten `ln(1 + Entitäten / Entitäten in dieser Rolle auf dem
Schlüssel)`, gemittelt. Ein Schlüssel, den wenige Entitäten so liefern und wenige so brauchen,
ist eine Nische. Läuft ein Kandidat über mehrere Schlüssel, zählt je Rolle der kleinste Wert (die beiden Rollen können von verschiedenen Schlüsseln stammen). `noted` nimmt `keylessRarity`, unbekannter Support `supportWeights.unknown`.
Gleichstand nach ID. Der Wert ordnet nur und verlässt das Paket nicht.

## ID

`syn_` + die ersten 16 Hex-Zeichen von SHA-256 über `synergyCandidateKey` des Vertrags
(Beziehung, sortierte Schlüssel, sortierte Mitglieder mit Rolle, Slot-Anforderung). Zeilen und
Release gehen nicht ein: Dieselbe Kombination über dieselben Schlüssel behält ihre ID über
Releases. Ändert sich, über welche Schlüssel sie läuft (etwa weil ein Schlüssel in einem neuen
Release über `maxProvidersPerKey` steigt), ist es ein neuer Kandidat.

## Filter für den Build

Mit `build` fallen Kandidaten weg (gezählt in `filtered`), wenn

- alle Mitglieder schon im Build sind (`allPresent`; nicht für `itemCondition`, deren Hinweis
  gerade dann zählt),
- ein Passive zu einer anderen Ascendancy gehört (`otherAscendancy`),
- ein beteiligter Modifier einen Schlüssel aus `buildRestrictionNamespaces` (Standard
  `skillType`, `skill`) verlangt, den der Build nicht erfüllt (`restrictedToOtherBuild`, nur mit
  `satisfiedKeys`),
- ein `enables` nur Schlüssel bringt, die der Build schon erfüllt (`alreadyEnabled`).

Ohne `satisfiedKeys` wird nicht nach Schlüsseln gefiltert: unbekannt heißt nicht fehlend.
Kandidaten mit einem Mitglied, das der Build hat, bekommen `inBuildBonus`.
`buildContext(buildState)` liest Ascendancy, Passives, Uniques und Mods aus einem `BuildState`;
Skill-Typen trägt der `BuildState` nicht, die liefert der Aufrufer.

## Ehrlichkeit statt Ersatzwert

- Schlüssel mit mehr Providern oder Consumern als `maxProvidersPerKey` bzw.
  `maxConsumersPerKey` je Regel sind keine Nische: Sie stehen in `skipped` mit Consumer- und
  Provider-Schlüssel, Regel (`via`) und Anzahl, nicht still abgeschnitten.
- Index-Entitäten ohne Katalog-Eintrag (G1) kommen in keinen Kandidaten und stehen in
  `unknownEntities`.
- Mehr als `maxCandidates` Treffer (nach Filter) → `truncated: true`, im Port ein Fehler.
- Index und Katalog (oder eine Notiz) aus verschiedenen Releases → `SynergyInputError`.
- Innere Widersprüche (Zeile oder Entität fehlt im vorbereiteten Index) werfen, statt einen
  Ersatzwert zu nehmen. Jeder Kandidat wird vor der Rückgabe gegen `SynergyCandidate` geprüft.
- Die Config ist streng: unbekannte Felder sind ein Fehler.

## Recherche-Notizen

- Notizen mit einer Entität, die der Katalog nicht hat (G1), werden nicht benutzt und stehen in
  `invalidNotes`. Entitäten außerhalb des Index (z. B. Gems) sind erlaubt.
- Verknüpfungen werden nur zwischen den Entitäten der Notiz gesucht, dort ohne
  Häufigkeitsgrenze. Gibt es für dasselbe Paar und dieselbe Beziehung schon einen
  Index-Kandidaten, bekommt er die `noteIds`; sonst entsteht ein Kandidat mit
  `origin: "research"` und echter Beziehung, Rollen, Schlüsseln und Zeilen.
- Verknüpft der Index nicht alle Entitäten der Notiz (z. B. ein Gem), entsteht zusätzlich ein
  `noted`-Kandidat mit allen Entitäten (Rolle `member`, keine Schlüssel, kein `pobSupport`).
  Verknüpft er gar keine, steht die Notiz außerdem in `unlinkedNotes`.
- Notizen mit `status: "stale"` werden wie gültige genutzt; ihr Status steht an der Notiz, die
  `synergy.lookup` mitliefert, und die Messung entscheidet neu.
- `createSynergyCatalog` kennt Uniques, Passives, Mods, Gems und über `otherRefs` weitere
  Katalog-Entitäten, die Notizen nennen dürfen.
