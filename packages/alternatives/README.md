# @astrolabe/alternatives

Alternativen-Katalog (F-27): zu einem Unique, einem Basis-Item oder einem Gem die
Katalog-Entitäten, die es ersetzen können, mit Belegen. Der Agent soll Ersatz nicht
selbst im Katalog suchen, sondern per MCP-Werkzeug `alternatives_lookup` abrufen
(Vertrag `@astrolabe/contracts/alternatives`, ADR-0010).

Das Paket ist eine reine, deterministische Funktion vom Katalog eines Daten-Release
(und, falls vorhanden, dessen Mechanik-Index) zu einer gerankten Liste. Es enthält
kein Spielwissen und keine Spielzahlen; Gewichte und Grenzen stehen in
`config/alternatives/similarity.json`.

```ts
const prepared = prepareAlternatives({ uniques, bases, mods, gems, mechanics }, config); // einmal je Release
lookupAlternatives(prepared, { refs, crossKind, otherBases, limit, offset });
```

- Ähnlichkeit je Merkmalsgruppe (`stat`, `tag`, `mechanic`, `property`, `base`, `kind`,
  `level`) ist das gewichtete Jaccard der Merkmalsmengen; ein Merkmal wiegt `ln(N / df)`
  innerhalb seines Pools (Item-Klasse bzw. alle Gems). Was jede Entität des Pools trägt,
  sagt nichts und taucht nie als Beleg auf.
- Ein Treffer braucht mindestens einen Beleg (gemeinsame Stats, Tags, Mechanik-Schlüssel,
  Eigenschaften oder dieselbe Basis). Items vergleichen nur innerhalb ihrer Item-Klasse,
  Gems nur innerhalb derselben Art, außer `crossKind`.
- Ohne Mechanik-Index meldet die Antwort `mechanics: "unavailable"`; die Treffer beruhen
  dann nur auf Stats, Tags und Eigenschaften.
- Ein unbekannter Eintrag ist ein Fehler (`AlternativesInputError`), nie eine leere Liste.
- Ein Treffer ist ein Kandidat, kein Urteil: ob er gleich gut ist, misst PoB.

Grenzen der ersten Fassung: Uniques, die vor allem über einen gewährten Skill oder eine zugeteilte Passive wirken, finden ohne Mechanik-Index kaum Treffer (diese Zeilen tragen keine Stats); Support-Gems kennen keine Kompatibilität mit dem Skill
(der Katalog bildet sie noch nicht ab); Passives und Affix-Mods haben keine Alternativen.
