# Maxroll-Defiler-Guide: Struktur- und Kürze-Stilführer

Stand: 30.11.2026 (Auftrag Christian, 30.11. 22:53 UTC). Gelesen wurde der
Maxroll-Guide „Wretched Defiler Spectre Necromancer League Starter" (PoE1,
Maxroll, Autor Shayd) **im Browser, alle fünf Varianten** (Campaign, Early
Mapping, Doryani's Prototype, Endgame, Aspirational), dazu der Reiter „Stat
Priority" und die Widgets für Gear, Gems und Tree. Wortzahlen unten sind
gemessen (Zeilen mit mehr als 25 Zeichen, gerundet); der Text selbst ist
**nicht** kopiert, Beispiele sind umformuliert und ohne PoE1-Inhalte. Die
Antworten der eingeklappten FAQ-Einträge wurden nicht geöffnet, von ihnen
sind nur Titel und Anzahl bekannt.

Ergänzt `reference-patterns.md` (inhaltliche Muster) um **Aufbau, Reiter,
Längenbudgets und Zahlenverwendung**. Spielinhalte werden nicht übernommen
(CLAUDE.md: kein Spielwissen aus dem Modellgedächtnis, keine PoE1-Begriffe).

## 1. Seitenaufbau

Kopf mit Klasse, Skill, Patch, Aktualisierungsdatum, Sprungmarken
(Changelog, FAQ). Autorenbox. Inhaltsverzeichnis links, elf Abschnitte in
fester Reihenfolge:

Introduction, Equipment, Wickerman (liga-eigene Mechanik, bei uns entfällt),
Skills, Passive Skill Tree, Ascendancy, Pantheon and Bandits (nur Verweis),
Path of Building („Open in PoB"), FAQ, Summary, Changelog.

**Ein globaler Varianten-Umschalter** (fünf Stück, Meilensteine statt
Levelzahlen) steuert Equipment, Skills, Tree, Ascendancy und FAQ zugleich;
er steht über jedem Abschnitt und links in der Seitenleiste. Der gewählte
Reiter bleibt beim Scrollen erhalten. Varianten sind **Spielphasen mit
Auslöser**, nicht Ränge: Kampagne → frühes Mapping → Schlüssel-Unique →
Endgame → Aspirational.

Innerhalb einer Variante gibt es **Schritte** („Set 3/3", z. B. Start-Setup →
Zwischen-Setup → Wechsel auf das Hauptsetup). Jeder Schritt hat einen eigenen
Namen, ein eigenes Widget und darunter eine eigene kurze Notizliste.

Verweise statt Erklärungen: Grundlagen (Atlas, Labyrinth, Handel, Bosse,
Einsteiger) stehen auf anderen Seiten und werden in einem kurzen Hinweiskasten
oder Link abgehandelt. Der Guide erklärt sie nicht.

## 2. Pro Abschnitt: Widget zuerst, dann Stichpunkte

| Abschnitt | Widget (nicht Text) | Text darunter |
|---|---|---|
| Equipment | Puppe mit Item-Icons und Hover-Karten; **zweiter Reiter „Stat Priority"** | Notizliste je Schritt |
| Skills | Gem-Raster: Hauptskill mit Supports in Reihenfolge, je Schritt | Notizliste je Schritt, bei Ablauf-Tricks nummerierte Schritte |
| Tree | Leveling-Pfad als geordnete Knotenliste mit Punktestand, Tree je Schritt | Notizen zu Knoten, Mastery, Juwelen |
| Ascendancy | geordnete Knotenliste | pro Knoten ein bis drei Sätze |

Die Notizlisten sind **Aufzählungen aus Ein-Satz-Punkten**, nie Absätze
(Ausnahme Einleitung, Summary). Entitäten (Items, Gems, Knoten) sind im Text
hervorgehoben und tragen Hover-Karten; der Satz selbst muss ohne die Karte
lesbar sein.

### 2.1 Stat Priority (der wichtigste Reiter für uns)

Je Slot eine Karte: Slotname, Item oder Basistyp als Marke, dann zwei
nummerierte Listen:

- **Required** (1–3 Einträge): was das Item können muss, nach Rang geordnet.
- **Optional** („worth having, best first", 1–4 Einträge): Zusatzmods in
  Reihenfolge des Nutzens.

Weitere Eigenheiten, die wir übernehmen:

- Mods als **Muster mit Platzhalter** („# to Level of all …", „#% increased
  …"), **keine konkreten Rollwerte**; eine Zahl steht nur als Schwelle mit `≥`
  und nur bei wenigen Schlüssel-Mods (im Beispiel an drei Stellen).
- Sammelzeile „Pseudo +#% total Resistance" statt einzelner Resistenzen.
- Marke „Local" bei lokalen Mods, damit klar ist, wo die Mod hingehört.
- Slots **ohne** Pflichtmod haben nur eine geordnete Liste (Gloves, Ring 2).
- Flasks und Tree-Juwelen haben dieselbe Karte, Juwelen mit Kurznamen
  („Life Damage Res").
- Button „Trade" je Slot, Schalter „Compact", Legende oben.
- Pro Slot **kein Fließtext**. Der Grund steht in der Notizliste des Schritts.

## 3. Längenbudgets (gemessen am Guide)

Wörter je Variante, nur Notizlisten (Equipment + Wickerman + Skills + Tree +
Ascendancy): Campaign ≈ 1250, Early Mapping ≈ 1980, Doryani ≈ 1320,
Endgame ≈ 1460, Aspirational ≈ 960. Das Maximum ist die Phase mit den
meisten Wechseln; die Spitzenvariante ist die kürzeste.

| Teil | Punkte | Wörter je Punkt (Schnitt) | Gesamt je Variante |
|---|---|---|---|
| Equipment-Notizen | 10–39 | 18–21 | 200–700 |
| Skills-Notizen | 13–28 | 16–22 | 230–610 |
| Tree-Notizen | 13–23 | 17–25 | 240–490 |
| Ascendancy | 8–11 | 14 | 100–150 |
| Wickerman/Liga-Mechanik | 0–12 | 10–16 | 50–180 |
| Einleitung | 5 Absätze | – | ≈ 330 |
| Summary | 4 Sätze | – | ≈ 85 |

Richtwerte für uns, **strenger als das Vorbild**, weil Christian schon das
Vorbild als Obergrenze sieht und wir keine Wickerman-/Crafting-/Handelsteile
haben: Notizpunkt höchstens zwei Sätze, im Schnitt ≤ 18 Wörter; Equipment
≤ 12 Punkte, Skills ≤ 12, Tree ≤ 12, Ascendancy ≤ 2 Sätze je Knoten; Einleitung ≤ 4 Absätze; Summary ≤ 3 Sätze.

## 4. Was in einen Punkt gehört

Muster je Punkt (eine Zeile, selten zwei):

1. **Entscheidung oder Anweisung zuerst** („Hol X zuerst", „Nimm Y bevor …").
2. **Ein Grund in einer Klausel** (was es für genau diesen Build tut).
3. Optional: **Fallback** („ist X zu teuer, reicht Y"), **Schwelle**
   („mindestens …, sonst …") oder **Wechselauslöser** („sobald du Z hast").

Weitere Muster:

- **Herabstufen erlaubt**: bei teuren Endgame-Items eine kurze Liste, welche
  Mods man weglassen darf und warum das den Build nicht bricht.
- **Welche Rolls egal sind** wird ausdrücklich gesagt („Rest ist egal").
- **Alternativen als Liste** mit einem Halbsatz je Alternative und seinem
  Nutzen, wenn es mehrere gleichwertige Wege gibt (kurze Liste, keine Tabelle).
- **Ablauf nur bei Besonderheiten**: nummerierte Schritte nur für Tricks, die
  man nicht erraten würde (Reihenfolge, Verlinkung), nie für Standardhandlungen.
- **Gems**: Reihenfolge der Supports nach Priorität, Ersatz für teure
  Supports, Attributfalle mit Folge; Gem-Namen als Entität, nicht erklärt.
- **Tree**: Besonderheiten benannter Knoten/Masterys (was fehlt, wann
  umskillen), Juwel-Pflichtmods als Liste, nicht den Pfad nacherzählen.
- **Ascendancy**: Knotenname, dann ein bis drei kurze Sätze („wofür", „Rolle
  im Build").
- Mildes Understatement im Ton ist erlaubt, aber nur in der Summary.

## 5. Zahlen: sehr selten, immer mit Folge

In allen fünf Varianten gibt es **keine DPS-, EHP- oder Trefferwerte** im
Text. Gefunden wurden nur:

- Schwellen mit Folge: Mindest-Attribut für ein Gem-Level, Mindestwert einer
  Mod, Level-Breakpoint eines Skills, „mindestens so viel Blockchance über
  dem Cap, weil eine Mod ihn senkt", Mindestwert eines Boosts.
- Zählungen: „von den Juwelen brauchst du je zwei von …", „vier Teile mit X".
- **Ein einziger grober Effekt in Prozent** je Schlüssel-Item oder
  Schlüssel-Skill („bringt rund ein Drittel mehr Schaden"), nie als
  Rechenergebnis, nie mit Nachkommastellen.
- Die Einleitung nennt ein bis zwei Eckwerte (z. B. Größenordnung der
  Verteidigung im Endgame), mehr nicht.

Test, den der Guide besteht: Würde der Spieler wegen der Zahl etwas anderes
tun? Wenn nein, steht sie nicht da. Für Astrolabe heißt das:
`calcRef`-Zahlen erscheinen in den Karten/Widgets (dort mit Herkunft),
nicht im Fließtext.

## 6. Crafting

Der Guide enthält **keine Crafting-Schritte** in den Notizen. Eine Zeile
verweist auf die FAQ („detailliertes Crafting steht in der FAQ"), die
Crafting-Antworten sind dort eingeklappt, dazu ein Link zu einem externen
Simulator. Das deckt sich mit der Vorgabe (Crafting raus bis nach dem
Release): Fertige Items beschreiben (Stat Priority), Kauf über Handel,
keine Währungsschritte.

## 7. Do / Don't (umformuliert, ohne Spielinhalte)

| Schlecht (zu lang/zu messwertlastig) | Gut (Maxroll-Stil) |
|---|---|
| „Tauscht man den Helm gegen X, errechnet sich ein Plus von Y Schaden und Z effektiven Trefferpunkten; in der Summe ergibt das …" | „Helm: Skill-Level-Mod zuerst. Ohne sie fehlt der Breakpoint des Hauptskills." |
| „Dieses Item ist sehr stark und wird von vielen Spielern gespielt, weil …" (drei Sätze) | „<Unique> trägt den Build, weil <Mechanik>; bis du es hast, reicht <AltItem>." |
| Absatz über Resistenzen, Spirit und Leben | Notizpunkt je Slot: Priorität, Grund, Fallback, Upgrade-Auslöser |
| „Hier die Reihenfolge der Knoten …" | Pfad im Widget, Text nur zu den **Abweichungen** und Pflicht-Juwelenmods |
| Crafting-Plan mit Währungen und Erfolgschancen | Eine Zeile „kaufen, achte auf <Mods>" |

## 8. Auswirkungen auf Guide-Spec 6 / Rubrik 5 (nur Vorschlag, keine Änderung)

Bereits abgedeckt: `readable`, `concise`, Crafting raus. Fehlt noch bzw. wäre
schärfer zu fassen:

1. **Stat-Priority-Datenform**: je Slot Required (1–3) und Optional (1–4),
   Mod-Muster mit Platzhalter, Pseudo-Sammelzeile, Schwelle nur als `≥`,
   Local-Marke; kein Fließtext je Slot. Prüfen, ob `slot-stats` /
   `StageGear` das schon so trägt, sonst Vertrags-PR.
2. **Notizliste statt Absatz**: Spec-Eintrag „bullets-not-paragraphs" und
   Rubrik-Zähler für Punktzahl je Abschnitt (≤ 12) und Wörter je Punkt
   (≤ 18 im Schnitt), Summary ≤ 3 Sätze, Einleitung ≤ 4 Absätze.
3. **Schritte als Gliederung** („Set n/m", benannt nach dem Wechsel) statt
   eines langen Textes; die Notizen hängen am Schritt, nicht am Guide.
4. **Zahlen-Obergrenze im Fließtext** weiter senken: nur Schwellen mit
   Folge, Zählungen und höchstens ein grober Effekt in Worten.
5. **Critic-Fragen**: „Würde der Spieler wegen dieser Zahl anders handeln?",
   „Steht der Grund in einer Klausel?", „Steckt Crafting in den Notizen?".

## 9. Was ein Umschreiben der Guide-Texte braucht

Nicht in diesem PR umgesetzt (Christian: Guides nicht ohne ausdrückliche
Anweisung neu planen). Vorbereitung für den Fall der Anweisung:

- **Nur Text-Aufgaben** neu laufen lassen (S6.notes, S9.* Notizen, Summary,
  Einleitung); Plan, Tree, Gems, Gear und alle Zahlen bleiben unangetastet.
- Spec-Änderung (Abschnitt 8) und Rubrik-Zähler vorher festlegen, dann je
  Beispiel-Guide einmal erzeugen (Boneshatter, Lightning Arrow) und mit
  `guide-critic` prüfen.
- Stat-Priority-Ansicht in der Web-Oberfläche prüfen (Reiter oder Schalter
  in der Gear-Ansicht, Karten mit Required/Optional, „Compact").
- Kosten: nur Text-Stufen, also kleine Aufgaben; Sonnet reicht.
