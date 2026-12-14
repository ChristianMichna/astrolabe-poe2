# Beispiel-Guides

Guide-Dateien (`*.json`, Format `GuideFile` aus `packages/contracts`, siehe `guide/file`), die der
lokale Server beim Start einspielt, wenn sein Speicher sie noch nicht kennt. Der Installer bringt
diesen Ordner als `example-guides/` mit, damit die Guide-Seite ohne eigenen Lauf echte Guides zeigt.

- `lightning-arrow.json`: Lightning-Arrow-Build (Ranger, Deadeye) auf Daten-Release poe2-0.5.5.10+r19, neu mit dem
  vollen Katalog und dem aktuellen Pipeline-Stand erzeugt: Gear-Stufen Start, Mid und Endgame unterscheiden sich
  (eigene Plan-Stücke je Stufe, Endgame zusätzlich gegen das Calc-Profil `uber`), Crafting-Pläne je Stufe,
  Stufentexte mit Begründung und Rechenverweis, Qualitätsurteile des unabhängigen Critics (alle Zahlen aus PoB).
- `titan-sunder.json`: Sunder-Build (Warrior, Titan) für PoE2 1.0, erzeugt am 10.12.2026 auf Daten-Release poe2-0.5.5.10+r19 mit PoB 0.23.1,
  weil PoB 1.0 noch nicht unterstützt; die Zahlen werden mit PoB 1.0 neu gerechnet. Erster Guide mit vier Gear-Stufen (Leveling, Early mapping,
  Endgame, Aspirational; #465), Sunder als Haupt-Slam und Earthquake für Rares und Bosse, Mana-Pool in jeder Stufe gemessen über den
  Sunder-Kosten, alle Rares legal (Präfix-/Suffix-Zahl geprüft). Fünf unabhängige Critic-Runden (35, 21, 13, 14, 5 Befunde); die fünf Befunde der
  letzten Runde stehen als offene Punkte im PR. Keine Crafting-Ratschläge. PoB 0.23.1 rechnet keine Aftershocks, deshalb nennt der Guide dafür keine Zahlen.
- `infernalist-minions.json`: Minion-Build (Witch, Infernalist) für PoE2 1.0 mit Skeletal Storm Mages, Skeletal Warriors und dem Infernal Hound
  aus Loyal Hellhound (#469), erzeugt am 11.12.2026 auf Daten-Release poe2-0.5.5.10+r19 mit PoB 0.23.1; die Zahlen werden mit PoB 1.0 neu
  gerechnet. Vier Gear-Stufen (Leveling, Early mapping, Endgame, Aspirational mit Evergrasping Ring), Spirit je Stufe geprüft, alle Rares
  legal. PoB misst einen Minion je Gem und die Brennaura des Hounds nicht; der Guide nennt dafür keine Zahlen. Fünf unabhängige
  Critic-Runden (23, 13, 11, 14, 8 Befunde); offene Punkte im PR. Keine Crafting-Ratschläge.
- `pathfinder-poison.json`: Gift-Build (Ranger, Pathfinder) für PoE2 1.0 mit Poisonburst Arrow (Stat-Set Burst) und Gas Arrow (Stat-Set
  Giftwolke, #467), erzeugt am 10.12.2026 auf Daten-Release poe2-0.5.5.10+r19 mit PoB 0.23.1; die Zahlen werden mit PoB 1.0 neu gerechnet.
  Vier Gear-Stufen (Leveling, Early mapping, Endgame, Aspirational mit Ryslatha's Coil), Argumente mit Gift-Werten statt CombinedDPS (PoB
  meldet für Wolke und Burst einen Treffer, den es nicht gibt), Mana-Pool je Stufe über den Skill-Kosten, alle Rares legal. Fünf unabhängige
  Critic-Runden (21, 17, 13, 18, 13 Befunde); die Befunde der letzten Runde stehen als offene Punkte im PR. Keine Crafting-Ratschläge.
- `gemling-explosive-grenade.json`: Granaten-Build (Mercenary, Gemling Legionnaire) für PoE2 1.0 mit Explosive Grenade und Gas Grenade (Stat-Set Explosion) aus der Armbrust, erzeugt am 11.12.2026 auf Daten-Release poe2-0.5.5.10+r19 mit PoB 0.23.1; die Zahlen werden mit PoB 1.0 neu gerechnet (die Heat-Senkung der Granaten und die Gas-Grenade-Buffs sind in den Daten nicht sichtbar). Hauptskill erst nach einem verworfenen Lauf mit Cluster Grenade gewählt: PoB zählt von dessen Mini-Granaten nur eine, der Skill ist nicht messbar. Vier Gear-Stufen (Leveling, Early mapping, Endgame, Aspirational), Perfidy als Body Armour nach Messung (rund 10 % mehr Schaden, deutlich mehr EHP), Mana-Sustain im Gear, keine Crafting-Ratschläge. Fünf unabhängige Critic-Runden (37, 42, 38, 17, 31 Befunde); die offenen Punkte der letzten Runde stehen im PR.
- `permafrost-bolts-witchhunter.json`: Armbrust-Build (Mercenary, Witchhunter) mit Permafrost Bolts (einfrieren) und Fragmentation Rounds
  (gefrorene Ziele sprengen), erzeugt am 10.12.2026 auf Daten-Release poe2-0.5.5.10+r19 mit PoB 0.23.1. PoB und Daten kennen 1.0 noch nicht, deshalb ist
  nichts dafür gerechnet; der Mercenary gehört zu den von GGG als überarbeitet genannten Klassen, nach dem Daten-Update zuerst Witchhunter-Auswahl,
  Supports und Tree-Knoten prüfen. PoB bewertet weder Freeze-Aufbau noch die Explosion von Fragmentation Rounds auf gefrorene Ziele (der Tree ist
  deshalb reiner Angriff, Freeze- und Ice-Bite-Support bleiben von der Leiste). Gear-Stufen Start und Mid (Stand vor #465, keine Aspirational-Stufe),
  keine Crafting-Ratschläge, keine Waystone-Mods (Katalog hat keine). Sieben unabhängige Critic-Runden (20, 9, 21, 13, 6, 4, 12 Befunde); die zwölf
  Befunde der letzten Runde stehen als offene Punkte im PR.
- `master-at-arms.json`: Duelist-Build mit der neuen 1.0-Ascendancy Master at Arms, Perfect Strike (Zweihand-Streitkolben), erzeugt am 11.12.2026 auf Daten-Release poe2-1.0.0.2+r1 mit PoB 0.25.0. Vier Gear-Stufen (Leveling, Early mapping, Endgame, Aspirational), keine Crafting-Ratschläge, keine Preise (Katalog hat keine). Fünf unabhängige Critic-Runden (55, 32, 31, 16, 24 Befunde); danach elf Korrekturen per Kommentar-Lauf (falsche Int/Dex-Behauptungen, Tidebreaker, Titanrot, Brass Dome, Veilpiercer, FAQ, Atlas); offene Punkte im PR und in `guides-1-0/master-at-arms-critic-round5.md`. Bekannte Grenzen: `mainSkillId` im Kopf wurde von Hand von Supercharged Slam auf Perfect Strike gesetzt; der Plan-Zustand des Endgames enthält noch Avatar of Fire und den Hammer-of-the-Gods-Balken mit Brutality III, obwohl der Text beides abrät; Manifold Master und Weapon Mastery Ruin rechnet PoB nicht.
- `master-at-arms-sword.json`: Duelist-Build Master at Arms mit Zweihandschwert und Charged Slash (Stat-Set 3, Voltaic Mark, Rending Dash), erzeugt am 13./14.12.2026 auf Daten-Release poe2-1.0.0.3.3+r1 mit PoB-dev-Commit 868135a (1.0-Daten, Manifest 0.25.0). Skill nach Messung aller sieben Schwert-Skills gewählt (Charged Slash vorn, Worldcutter und Cyclone dahinter). Geplant OHNE die Master-at-Arms-Knoten, die PoB nicht rechnet (Manifold Master, Traditions of Combat, Lessons in War samt Warband-Skills, Molten Offering, Heat Mirage, Forged in Pain, From the Ashes, Weapon Mastery: Consideration, Defensive Styles, Karui Artefacts; Entscheidung Christian 13.12.). Vier Gear-Stufen (Leveling, Early mapping, Endgame, Aspirational), keine Crafting-Ratschläge, keine Waystone-Mods (Katalog hat keine). Mana ist in jeder Stufe der Engpass, der Guide sagt das offen. Fünf unabhängige Critic-Runden (50, 51, 39, 40, 20 Befunde); die Befunde der letzten Runde und die Plan-Punkte stehen als offene Punkte im PR. Ergänzt `master-at-arms.json` (Perfect Strike, Streitkolben), ersetzt es nicht.
- `boneshatter.json`: Boneshatter-Build (Warrior, Titan) auf derselben Daten-Release r19, neu mit der aktuellen Pipeline erzeugt (Stand 5.12.2026, prägnanter Stil
  wie Spark): Support-Stufen je Support gemessen (Brutality III, Rapid Attacks II, Close Combat II), Ascendancy-Punkte je Stufe, Gear-Stufen Start, Mid und Endgame,
  keine Crafting-Ratschläge (Vorgabe bis nach dem Release); der unabhängige Critic hat in der letzten Runde nichts Blockierendes mehr gefunden, alle Qualitätsurteile erfüllt.
- `spark-stormweaver.json`: Spark-Build (Sorceress, Stormweaver) auf Daten-Release poe2-0.5.5.10+r19, der erste Guide aus der
  neuen Pipeline (Stand 4.12.2026, prägnanter Stil: jede Aussage einmal): Inhaltsplan, Kürzungs- und Stimmrunden, Stil-Gates, Ascendancy-Punkte je Stufe (Trials in
  Akt 2, Akt 3 und Endgame). Der unabhängige Critic hat in seiner letzten Runde nichts mehr beanstandet, alle Qualitätsurteile erfüllt;
  Support-Alternativen sind mit PoB gemessen. Gear-Stufen Start und Mid, keine Crafting-Ratschläge (Vorgabe bis nach dem Release).
- `ice-nova.json` (Ice Nova, Sorceress) und `skeletal-storm-mage.json` (Skeletal Storm Mage, Witch):
  die tiefen Guides der Veteranen-Runde auf Daten-Release poe2-0.5.5.10+r15 (Stand 30.11.2026), mit gemessenen Support-Ersatzfällen,
  Unique-gegen-Rare-Vergleichen, Mana-Bilanz und Uber-Messung; Lauf, Critic und Qualitätsurteile komplett grün. Sie liegen noch auf r15:
  Der Installer bringt nur das neueste Release mit. Die App lädt die Releases r16 bis r18 beim ersten Daten-Sync nach (Netz nötig, einige
  Minuten) und prüft die Guides dann gegen r19. Gemessen (30.11.2026, Kette r15 bis r19): beide Urteile „unaffected“. Bis dahin oder offline
  stehen beide unter „Earlier versions and older game data“, danach in der Hauptliste mit Namen und Baum.
- Die Dateien `boneshatter.json` und `lightning-arrow.json` tragen die `guideId` der früheren Beispiel-Guides; die App ersetzt damit die alten Fassungen,
  statt einen zweiten Guide danebenzulegen.
- Jede Datei ist ein echter Guide mit den gespeicherten PoB-Ergebnissen, auf die seine Zahlen
  verweisen; nichts davon ist geschätzt oder von Hand gesetzt.
- Ein Guide zeigt Namen und Baum nur, wenn die Daten-Release der App die seines Laufs ist; sonst
  steht „Older game data“ dabei.
- Eine Datei, die sich nicht einspielen lässt, steht mit Grund im Log; der Server startet trotzdem.

## Textstand (30.11.2026)

Auf Christians Vorgabe vom 30.11. sind die Texte der vier damaligen Guides (alle außer `spark-stormweaver.json`) gekürzt (knapp, wenige Zahlen, nur Entscheidungen) und enthalten
keine Crafting-Ratschläge mehr in den Guide-Texten (bis nach dem Release; die gemessenen Crafting-Pläne unter `/crafting` mit Schritten und Rückfall sind S8-Plandaten und blieben unverändert, ihre Anzeige ist Sache der Oberfläche); Pläne, Bäume und Messungen blieben unverändert, nichts wurde neu geplant oder neu
berechnet. Die Kürzung war ein mechanischer Zwischenschritt (satzweise, mit handgeschriebenen Ersatzsätzen); die Regeln dafür stehen in
`config/agents/guide-spec.json` (`concise`) und `guide-rubric.json`. Neu erzeugte Guides folgen ihnen direkt.

## Datei erzeugen

Aus einem Guide und seinen gespeicherten PoB-Ergebnissen entsteht die Datei mit

```bash
node tools/make-guide-file.mjs <guide.json> <results.json> examples/guides/<name>.json
```

Das Skript prüft die Datei gegen `GuideFile` und bricht bei Fehlern ab; die Ausgabedatei muss ein neuer Pfad sein, nie eine der Eingaben.
- `apps/server/test/example-guides.test.ts` prüft jede Datei hier gegen die gemessenen Regeln von
  `config/agents/guide-rubric.json`; ein neuer Beispiel-Guide muss sie erfüllen.

## Anpassen mit der eigenen KI

Alle Beispiel-Guides lassen sich mit Kommentaren und „Send to Claude“ ändern: beim ersten Kommentar legt die App einen
eigenen Lauf (`guide-revise`) für den Guide an. Die Datei hier bleibt das Original; „Reload example guides“ setzt jeden
geänderten Guide auf diese Fassung zurück (die geänderte bleibt als Version). Siehe `apps/server/README.md`.
