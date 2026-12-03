# ADR-0010: Alternativen-Katalog aus Katalog und Mechanik-Index

- Status: **angenommen** (Christian, 2026-12-03, Projekt-Chat: Katalog der Alternativen zu Items und Skills, damit der Agent sie nicht selbst suchen muss; „erst anfassen, dann nachjustieren")
- Datum: 2026-12-03
- Feature: F-27

## Kontext

Wer einen Skill spielen will, weiß oft nicht, wie ein Build dazu aussieht. Der Agent sucht Ersatz
für Uniques, Basen und Gems heute einzeln über `catalog_search` und verbraucht dafür viele Schritte.
Die Suche nach Namen oder Teilstrings findet keine funktionalen Ersatzkandidaten.

## Entscheidung

Ein Werkzeug `alternatives.lookup` (MCP `alternatives_lookup`, Vertrag `contracts/alternatives`) liefert
zu Uniques, Basis-Items und Gems gerankte Ersatzkandidaten mit Belegen. Die Ableitung ist rein und
deterministisch (`packages/alternatives`), nutzt nur Daten des geladenen Daten-Release (Stats, Tags,
Eigenschaften, Item-Klasse, Anforderungen, Mechanik-Schlüssel des Index aus ADR-0008) und wird beim
ersten Aufruf je Release berechnet. Neue Patches brauchen keinen Code: das Ergebnis folgt dem Katalog.
Gewichte liegen in `config/alternatives/similarity.json`.

- Seltene gemeinsame Merkmale zählen mehr (`ln(N/df)` im Pool); universelle Merkmale sind kein Beleg.
- Jeder Treffer nennt seine Belege (`AlternativeReason`); keine Spielzahlen, keine Behauptung der
  Gleichwertigkeit: ein Treffer ist ein Kandidat für die PoB-Messung (Leitprinzip 1).
- Fehlt der Mechanik-Index, sagt die Antwort das (`mechanics: "unavailable"`).

## Verworfene Alternativen

- **Handgepflegte Ersatzlisten**: Spielwissen aus dem Gedächtnis, je Patch veraltet.
- **Vorberechneter Index im Daten-Release (CI)**: spart die Rechenzeit der ersten Anfrage, koppelt aber
  jede Gewichtsänderung an einen Daten-Release. Kann später ergänzt werden, falls die Vorbereitung
  (Sekundenbereich) stört.
- **LLM-Ähnlichkeit**: nicht reproduzierbar und gegen Leitprinzip 2.

## Folgen

- Passives, Affix-Mods und Support-Kompatibilität sind nicht abgedeckt (der Katalog bildet die
  Skill-Support-Regeln noch nicht ab); eigene Erweiterung, sobald dafür Daten vorliegen.
- Die Abdeckung der echten Daten (Anteil der Uniques/Gems mit mindestens einer Alternative) wird am
  ersten echten Release gemessen und in `config/` nachjustiert.
