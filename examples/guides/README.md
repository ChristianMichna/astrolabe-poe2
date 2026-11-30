# Beispiel-Guides

Guide-Dateien (`*.json`, Format `GuideFile` aus `packages/contracts`, siehe `guide/file`), die der
lokale Server beim Start einspielt, wenn sein Speicher sie noch nicht kennt. Der Installer bringt
diesen Ordner als `example-guides/` mit, damit die Guide-Seite ohne eigenen Lauf echte Guides zeigt.

- `lightning-arrow.json`: Lightning-Arrow-Build (Ranger, Deadeye) auf Daten-Release poe2-0.5.5.10+r19, neu mit dem
  vollen Katalog und dem aktuellen Pipeline-Stand erzeugt: Gear-Stufen Start, Mid und Endgame unterscheiden sich
  (eigene Plan-Stücke je Stufe, Endgame zusätzlich gegen das Calc-Profil `uber`), Crafting-Pläne je Stufe,
  Stufentexte mit Begründung und Rechenverweis, Qualitätsurteile des unabhängigen Critics (alle Zahlen aus PoB).
- `boneshatter.json`: Boneshatter-Build (Warrior, Titan) auf derselben Daten-Release r19, ebenso erzeugt.
- `ice-nova.json` (Ice Nova, Sorceress) und `skeletal-storm-mage.json` (Skeletal Storm Mage, Witch):
  die tiefen Guides der Veteranen-Runde auf Daten-Release poe2-0.5.5.10+r15 (Stand 30.11.2026), mit gemessenen Support-Ersatzfällen,
  Unique-gegen-Rare-Vergleichen, Mana-Bilanz und Uber-Messung; Lauf, Critic und Qualitätsurteile komplett grün. Sie liegen noch auf r15
  und werden von der App nach der Patch-Prüfung mit dem laufenden Katalog gezeigt (siehe Hinweis „Older game data“ unten).
- Die Dateien `boneshatter.json` und `lightning-arrow.json` tragen die `guideId` der früheren Beispiel-Guides; die App ersetzt damit die alten Fassungen,
  statt einen zweiten Guide danebenzulegen.
- Jede Datei ist ein echter Guide mit den gespeicherten PoB-Ergebnissen, auf die seine Zahlen
  verweisen; nichts davon ist geschätzt oder von Hand gesetzt.
- Ein Guide zeigt Namen und Baum nur, wenn die Daten-Release der App die seines Laufs ist; sonst
  steht „Older game data“ dabei.
- Eine Datei, die sich nicht einspielen lässt, steht mit Grund im Log; der Server startet trotzdem.

## Datei erzeugen

Aus einem Guide und seinen gespeicherten PoB-Ergebnissen entsteht die Datei mit

```bash
node tools/make-guide-file.mjs <guide.json> <results.json> examples/guides/<name>.json
```

Das Skript prüft die Datei gegen `GuideFile` und bricht bei Fehlern ab; die Ausgabedatei muss ein neuer Pfad sein, nie eine der Eingaben.
- `apps/server/test/example-guides.test.ts` prüft jede Datei hier gegen die gemessenen Regeln von
  `config/agents/guide-rubric.json`; ein neuer Beispiel-Guide muss sie erfüllen.
