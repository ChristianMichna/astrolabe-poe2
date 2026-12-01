# Maxroll-Defiler-Guide: Struktur- und Kürze-Stilführer

Stand: 30.11.2026 (Auftrag Christian, 30.11. 22:53 UTC). Gelesen wurde der
Maxroll-Guide „Wretched Defiler Spectre Necromancer League Starter" (PoE1,
Maxroll, Autor Shayd) **im Browser, alle fünf Varianten** (Campaign, Early
Mapping, Doryani's Prototype, Endgame, Aspirational), dazu der Reiter „Stat
Priority" und die Widgets für Gear, Gems und Tree. Wortzahlen unten sind
gemessen (Zeilen mit mehr als 25 Zeichen, gerundet); der Text selbst ist
**nicht** kopiert, Beispiele sind umformuliert und ohne PoE1-Inhalte. Die
Antworten der eingeklappten FAQ-Einträge wurden am 1.12. nachgelesen (siehe
4a); nur die drei Crafting-Antworten blieben außen vor.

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

## 4a. Detailanalyse des Schreibstils (Stand 1.12.2026)

Grundlage: der gelesene Text aller fünf Varianten (Equipment-, Skills-, Tree-,
Ascendancy- und Wickerman-Notizen; Campaign, Early Mapping und Aspirational
vollständig, Doryani und Endgame in den Notizen zu Gear, Skills und Tree),
Einleitung, Summary, Changelog, alle Stat-Priority-Karten der Variante Early
Mapping und die aufgeklappten FAQ-Antworten (Raise Spectre, Doryani, Damage
Shifting, „Warum nicht X?", „Brauche ich perfekte Rolls?", Map-Modifier). Nur
überflogen: die drei Crafting-Antworten (außerhalb des Umfangs), die Länge ist
gemessen.

### FAQ: hier steht die Tiefe, nicht in den Notizen

Die FAQ ist die einzige Stelle mit längerem Text: zehn eingeklappte Fragen, je
etwa 80 bis 800 Wörter (Crafting- und Mechanik-Antworten am längsten). Die
Notizen bleiben kurz, **weil** die Tiefe ausgelagert ist und nur auf Klick
erscheint.

- **Eine Frage pro Zweifel des Lesers**, als Frage formuliert („Warum nutzt du
  X nicht?", „Brauche ich perfekte Rolls?", „Welche Map-Modifier meiden?").
- **Urteil im ersten Satz**: „Leider ja." / „Kurz: …" bei Warum-nicht-Fragen
  das Verdikt in einem Satz, dann der Grund, dann wann es doch passt. Die
  Warum-nicht-Antworten sind drei bis vier Sätze (80–110 Wörter).
- **Mechanik-Fallen erklärt mit Szenario**: „wenn du X verlierst, passiert Y;
  der sichere Weg ist Z"; nach Eintrittsort gegliedert, mit der Warnung, was
  teuer wird. Das ist die einzige Stelle mit Beispielrechnung (ein
  Rechenbeispiel zu Schaden-Umwandlung); sie dient dem Verständnis einer
  Mechanik, nicht der Ausweisung von Build-Werten.
- **Ehrliche Grenzen**: „außerhalb des Umfangs dieses Guides", „Details folgen,
  sobald mehr bekannt ist", mit Hinweis, wo es ein Setup in PoB gibt.
- **Map-Modifier als kurze Liste**, jeder Eintrag der Mod-Text ohne Kommentar.

### Zahlen: ein genauerer Befund

Neben den Schwellen (siehe 5) zitiert der Guide **Werte aus den Spieldaten von
Items und Knoten** („bringt bis zu X mehr Schnelligkeit", „gibt Y Prozent als
Z"), aber **nie Rechenergebnisse** (kein DPS, kein EHP, keine Gegenüberstellung
zweier Setups). Eine Zahl steht meist mit der Einschränkung, **wo sie nicht
gilt** („gilt beim Mapping, nicht bei Pinnacle-Bossen") oder einer Folge in
Worten („praktisch immun gegen Zauber unter einer Schwelle"). Für uns:
Item-/Knotenwerte gehören in die Hover-Karte (aus dem Katalog), im Text nur
die Folge; Rechenergebnisse bleiben ganz draußen.

### Aspirational und Voraussetzungen

Aspirational beschreibt jede Bedingung als **Tor** („ohne <Item> kein
Umstieg, weil <Mindestwert> sonst nicht erreichbar") und nennt **den Gewinn**
in einem Satz („der größte Nutzen: du kannst <Item> ersetzen"). Schwache
Teile werden zugegeben („nicht wichtig, aber es gibt nichts Besseres").
Empfehlungen sind nach **Bequemlichkeit** gestuft („am leichtesten
bekommst du das über …"). Das macht Aspirational zur kürzesten Variante.

### Prozeduren

Nummerierte Schritte stehen nur bei unüblichen Handgriffen (Besorgen einer
seltenen Zutat über einen Mitspieler), jeder Schritt ein Imperativ mit
Auslöser („wirke es, sobald du den Namen siehst"), dazu ein Satz, wo es
schiefgeht („Ausrufezeichen" nur bei teuren Fehlern).

### Stimme und Satzbau

- **Zweite Person, Imperativ als Normalfall.** Geschätzt etwa die Hälfte der
  Punkte beginnt mit einem Verb: *hol, nimm, tausche, sockle, achte darauf, lass X
  weg, behalte X, stufe X nur bis …*. Der Leser wird behandelt wie ein
  Kumpel am Nebenplatz, nicht wie ein Publikum.
- **Zweiter Normalfall: „Du brauchst …" / „<Item> braucht …".** Das ist die
  Pflichtansage. Sie steht allein oder mit einer Zählung („du brauchst von
  jedem dieser Mods einen, verteilt auf die Juwelen").
- **Dritter Fall: Item oder Knoten als Subjekt mit Wirkungsverb** („<X>
  gibt dir …", „<X> macht dich schneller", „<X> sorgt dafür, dass …"). Das ist
  der „Grund in einer Klausel": ein Verb, das sagt, was der Build davon hat.
- **Zwei Sätze sind die Obergrenze.** Der zweite beginnt fast immer mit
  „Das …" oder „Es …" und trägt die Zusatzwirkung oder die Einschränkung.
  Absätze gibt es nur in Einleitung und Summary.
- **Keine Einleitungssätze** („In diesem Abschnitt …", „Wichtig ist …").
  Der erste Satz ist schon der Inhalt. Hervorhebungen („einen", „genau")
  stehen sparsam und nur dort, wo man sonst etwas falsch macht.
- **Begriffe stehen ohne Erklärung.** Mechaniken, Items und Gems werden
  genannt, nie erklärt (die Karte oder ein Link übernimmt das). Erklärt wird
  nur, was an *diesem* Build ungewöhnlich ist.

### Wertung statt Zahl

Qualitative Wörter ersetzen Messwerte: *großartig, solide, riesige
Erleichterung, klar die beste Option, unverzichtbar, spürbar, billig*. Sie
stehen immer **mit** einem Grund im selben oder im Folgesatz und sind der
Ersatz für „+X % Schaden". Merke: Die Wertung ist kurz, der Grund konkret;
Superlativ ohne Grund wäre Werbeton und bleibt verboten.

### Wie Gründe, Rückfälle und Schwellen formuliert werden

| Muster | Form (umformuliert, ohne Spielinhalt) |
|---|---|
| Grund | „<X> macht <Y> möglich, ohne das fehlt <Funktion>." / „<X> gibt <Wirkung>, deshalb nehmen wir es so früh." |
| Zusatzwirkung | zweiter Satz: „Das hilft außerdem bei <Z>." |
| Fallback | „Ist X zu teuer, reicht Y, weil du es ohnehin bald tauschst." |
| Erlaubnis zum Weglassen | „Alle anderen Mods sind egal." / „Das musst du nicht perfekt würfeln." / „Kein Grund, dafür Währung zu verbrennen." |
| Schwelle mit Folge | „Du brauchst mindestens <Wert> <Attribut>, sonst lässt sich <Gem> nicht auf Stufe <n> spielen." Zahl und Folge im selben Satz. |
| Wechselauslöser | „Sobald du <Item> hast, tausche <A> gegen <B>." / „Bis <Ereignis> reicht <Alt>." |
| Verzicht benennen | „Du verlierst dabei <Nachteil>, das fängt <Mechanik> ab." |
| Beruhigung | „Eine schwächere Rolle bricht den Build nicht." |
| Bedingung am Spieler | „Hast du <Voraussetzung> nicht, lass <Gem> weg und bleibe bei <Wert>." |

Auffällig: **Nahezu jede Empfehlung hat ein Gegenstück „was egal ist".** Das
spart dem Leser Währung und Zeit und ist der größte Unterschied zu
unseren Texten, die nur sagen, was man tun soll.

### Wie Items, Gems und Mechaniken angesprochen werden

- Item/Gem/Knoten steht **am Satzanfang** (Entität, die Karte trägt die
  Details) oder direkt hinter dem Verb. Nie als Beschreibung („<X> ist ein
  Unique, das …").
- Pro Item **eine** Rolle im Build („trägt den Schaden", „liefert Mana",
  „fängt Stuns ab"), nicht mehrere.
- Teure Items bekommen **eine Herabstufungsliste**: „Das darfst du
  weglassen: …", jeweils mit Halbsatz, warum es den Build nicht bricht.
- Alternativen stehen als **kurze Liste**, jede mit einem Halbsatz Nutzen,
  die empfohlene mit Wertung („klar die beste", „sicher die gewählte").
- Skills nach **Auslöser** gegliedert (Akt, Quest, Boss, Level): „hol es vor
  dem <Boss>", „tausche sofort, wenn du <Gem> bekommst".
- **Nummerierte Schritte** nur für unübliche Handgriffe, mit der Warnung,
  wenn die Reihenfolge zählt.

### Wie sich die Varianten im Text unterscheiden

| Variante | Charakter des Textes |
|---|---|
| Campaign | Prioritätenliste für das Spiel selbst: was auf jedes Teil muss, wo die Ausnahme liegt, wo es knapp wird (Attribut, Mana), plus Gem-Reihenfolge je Akt und kleine Abkürzungen („wer einen Zweitchar hat, …"). |
| Early Mapping | Längste Variante, weil hier umgebaut wird: **Einkaufsliste** zuerst („das holst du sofort"), je Teil Grund und Preisklasse in Worten, dann der Wechsel auf das Hauptsetup mit den Breakpoints. |
| Schlüssel-Unique | Voraussetzungen und Kosten des Wechsels: „nicht zwingend zum Umstieg, aber auf Dauer nötig, sonst fehlt …". |
| Endgame | Ausrichtung („du achtest nicht mehr auf …", „so viel X wie möglich auf Y"), Pflichtanzahlen, danach die **Herabstufungsliste**. |
| Aspirational | Kürzeste Variante: nur Chase-Items, je mit Wirkung und Wertung, und was dann an anderer Stelle entfällt. |

Die Phasen **wiederholen sich nicht**: Was in Campaign gilt, steht in Early
nicht noch einmal; neue Variante = nur Delta und Auslöser.

### Was bewusst fehlt

- Rollwerte, DPS/EHP, Rechenwege, Messvergleiche („X rechnet sich zu …").
- Grundlagen (Resistenzen, Leech, Attribute) und Erklärungen von Mechaniken,
  die ein Veteran kennt; dafür Verweise auf andere Seiten.
- Crafting-Schritte (landen in der FAQ).
- Slots ohne Entscheidung (Flask-Stat-Essays, Standardteile).
- Der Pfad des Trees als Erzählung (das Widget zeigt ihn), nur Abweichungen.
- Wiederholungen derselben Aussage in Equipment, Skills und Tree.
- Rechtfertigungen und Hinweise, was der Guide „gemessen" hat.

### Gliederung der Einleitung und der Summary

- **Einleitung, fünf Absätze, je mit eigener Aufgabe:** (1) Spielgefühl und
  für wen, mit einer Frage oder einem Versprechen; (2) wie der Skill tötet und
  womit er skaliert; (3) **Fahrplan mit Auslösern** („du spielst X durch die
  Kampagne, wechselst auf Y beim Kartenstart, sobald Z da ist"); (4) wie sich
  die Verteidigung je Phase ändert; (5) Schlüssel-Items und Kraftsprünge.
  Je Absatz zwei bis vier kurze Sätze.
- **Summary, drei bis vier Sätze:** Stärke, Verteidigung, was das
  Schlüssel-Item ändert, was den Build vom Guten zum Allrounder macht;
  einziger Ort mit leichtem Understatement.
- **Changelog:** Datum, Änderung, **ein Satz Grund** (zum Beispiel „zu
  teuer geworden").

## 4b. Vorher/Nachher: unsere aktuellen Sätze gegen den Maxroll-Stil

„Vorher" sind Sätze aus den Beispielguides (`examples/guides/lightning-arrow.json`,
r19, sinngemäß gekürzt, Entitäten als `<…>`); „Nachher" folgt Abschnitt 4a und
enthält nur Platzhalter, damit kein Spielwissen aus dem Gedächtnis entsteht.
Zahlen aus dem Guide wären als Referenz eingebunden.

| # | Vorher (Ist) | Nachher (Soll) | Was sich ändert |
|---|---|---|---|
| 1 | Einleitung, Absatz 1: „<Skill> feuert einen Pfeil, der beim Treffer … Kettenblitze freigibt; der Katalogeintrag ergänzt, dass der Pfeil selbst nicht ketten kann, … die Variante ist ein Nahkampf-Deadeye: die Ascendancy-Notable <A> gibt … und <B> …" (zwei Sätze, ca. 90 Wörter, Katalog nacherzählt) | „<Skill> ist ein Nahkampf-Build: du rennst in die Packs und zündest den Pfeil aus nächster Nähe. <A> und <B> schieben ihn auf dieser Distanz; weiter weg verlierst du den Schaden." | Zweite Person, Spielgefühl, **ein** Grund; Katalogbeschreibung gestrichen. |
| 2 | Absatz 2: „Das Setup ist <1>, <2>, <3>, <4> und <5>. <1> gewinnt Schaden als zusätzlicher Blitz …, was dem Hauptskill nichts kostet, weil sein Schaden … umgewandelt wird, und nimmt nur einen Teil des Werts der Extrakälte … " | „Du spielst <1>–<5>. <1> ist Pflicht, weil <Grund>. <2> lässt du weg, solange <Bedingung>." | Aufzählung nur bei Auswahl; **eine Pflicht, ein Weglass**. |
| 3 | Absatz 3: „Die Verteidigung ist die schwache Seite des Builds. <C> gibt … und senkt Rüstung, Ausweichen und Energieschild, deshalb akzeptiert der Build eine schwächere Verteidigung für Schaden und setzt auf Ausweichen …" | „Verteidigung ist deine Schwäche: <C> kostet dich Rüstung, Ausweichen und Schild. Du lebst davon, aus markierten Treffern herauszulaufen." | Zwei Sätze, Konsequenz für das Spielen, nicht Beschreibung des Nodes. |
| 4 | Strengths: „Packclear ist die Stärke: das Endgame-Set errechnet sich zu [calc] auf dem Mapping-Profil, mit [calc] Projektilen pro Schuss in der Rechnung, und die Strahlen verteilen den Schaden über den Pack." | „Packclear: die Strahlen verteilen den Schaden auf den ganzen Pack. Dafür muss <Mechanik> greifen, sonst verpufft der Schuss." | **Kein DPS im Text**, eine Aussage, eine Folge. |
| 5 | Strengths: „Jeder Support des Hauptskills verdient seinen Platz in der Messung." | (streichen) | Aussage über den Guide, nicht über den Build. |
| 6 | Stage-Intro Akt 5: „Der fünfte Akt bringt die späten Tempo- und Krit-Linien: <A> macht Projektilgeschwindigkeit zu Schaden mit Bögen, <B> gibt Bewegungs- und Skillspeed, <C> gibt großen Kritschaden zum Preis von Verteidigung. Die letzte Kampagnenstufe nimmt …, spiele Bosse mit mehr Vorsicht, bis das Gear der Maps da ist." (vier Entitäten, eine Erzählung) | „Akt 5: hol <A> und <B>. <C> gibt viel Schaden, kostet aber Verteidigung; nimm es erst, wenn du die Bosse im Griff hast." | Befehl, Reihenfolge, Bedingung; Erzählung weg. |
| 7 | Tree-Notiz: „<A> gibt Erhöhungen und Verringerungen der Projektilgeschwindigkeit, die auch für Schaden mit Bögen gelten." | „<A>: Projektilgeschwindigkeit zählt hier auch als Schaden, deshalb zuerst." | Was der Knoten **für diesen Build** tut, nicht was er laut Katalog tut. |
| 8 | Tree-Notiz: „Die kleinen Knoten dieser Stufe sind überwiegend Bogentempo, Bogenschaden, Kritschaden; <A> ist der erste davon auf dem Weg." | (streichen; Pfad zeigt das Widget) | Pfaderzählung entfällt. |
| 9 | Checklist: „Auf dem Tree allein ist Geschicklichkeit [calc] gegen [calc] verlangt, was die Drucktabelle als knapp markiert." | „Dir fehlt Geschicklichkeit für <Gem>: hol sie über Handschuhe und Ringe, bevor du <Gem> verlinkst." | Schwelle mit Folge **und Abhilfe**, ohne Zahl im Text (der Wert steht in der Karte). |
| 10 | Tier-Beschreibung: „Das Start-Tier ist das Set für die ersten Maps: ein gehandelter Bogen, ein gedropptes Köcher und Ausweichrüstung … Das Set besteht aus Rares: Hauptwaffe <1>, Köcher <2>, Körper <3>, Helm <4> … " | „Start-Tier: kaufe nur Bogen und Köcher, den Rest nimmst du aus Drops. Gutes Gear kommt mit <Auslöser>." | Aufzählung entfällt (Puppe zeigt sie); Entscheidung bleibt. |
| 11 | Slot-Why: „Der Bogen ist der Motor des Builds." | „Bogen: <Mod 1> zuerst. Ohne das fehlt <Skill> der Breakpoint; Rest ist nachrangig." | Inhaltsleere Aussage → Priorität mit Grund. |
| 12 | Slot-Alternativen (Boilerplate): „Jeder Rare derselben Basis mit den ersten zwei Mods der Prioritätenliste funktioniert als Notlösung; das gemessene Set nutzt <X>, eine andere Basis verändert die Zahlen der Stufe." | „Als Übergang reicht ein Rare mit <Mod 1> und <Mod 2>." | Messhinweis gestrichen, Wiederholung je Slot vermeiden. |
| 13 | Closing: „Ein Nahkampf-Deadeye, der seine Währung für Bogen und Köcher ausgibt: nimm die Tempo- und Projektillinie, kaufe Bogen und Köcher und trage einen Manaflask." | „Nahkampf-Deadeye: Bogen und Köcher sind die Währungsfrage, der Rest ist billig. Die Verteidigung bleibt dünn, dafür räumst du Packs schnell." | Stärke, Preis, Schwäche in drei kurzen Sätzen. |

Ein einzelner **Wortbudget-Vergleich** für denselben Inhalt: Einleitung
aktuell ≈ 330 Wörter in vier langen Absätzen, Soll 4 Absätze mit je 2–3
Sätzen (≈ 150–200 Wörter); Slot-Notizen aktuell Fließtext ≈ 25–35 Wörter je
Slot, Soll Stat-Priority-Karte + eine Notizzeile ≤ 18 Wörter.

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

## 8. Umsetzung im Guide-Setup (1.12.2026)

Aus diesem Stilführer ist umgesetzt (PRs „F-08" vom 1.12.2026):

- **Vertrag (contracts 0.52.0):** `StatPriority.need` (`required` | `optional`,
  Standard `required`), `reason` optional. Die Web-Ansicht gruppiert die Karte
  nach „Required" und „Optional, best first".
- **Guide-Spec 7** (`config/agents/guide-spec.json`): neue Einträge `voice`
  (Anweisung, Grund in einer Klausel, Fallback/Schwelle/Auslöser, „was egal ist",
  Wertung nur mit Grund, Entitäten nennen statt beschreiben), `bullets` (nur
  Einleitung und Summary sind Prosa), `stat-priority` (Required/Optional je Slot),
  `link-basics` (Grundlagen verlinken); `summary`, `stage`, `tier`, `slot`,
  `concise` neu gefasst.
- **Rubrik 6** (`config/agents/guide-rubric.json`): `max` jetzt auch für
  `count` und `words`, neues Maß `wordsPerEntry` (Durchschnitt Wörter je
  Notiz); 26 neue Längenregeln (Einleitung ≤ 4 Absätze, Summary-Schluss ≤ 50
  Wörter, Stage-Notizen ≤ 18 Wörter je Punkt und ≤ 6 Punkte, Slot-Grund ≤ 25
  Wörter, Crafting-Überblick ≤ 30 Wörter usw.) und vier Fragen mit
  Kalibrierbeispielen (`stage-voice`, `slot-priority-card`,
  `skip-what-does-not-matter`, `craft-one-line`). Die neuen Regeln tragen
  `appliesToShipped: false`: sie binden neu geschriebene Guides und die
  Benchmark-Messung, nicht die ausgelieferten Beispiel-Guides, bis diese auf
  Christians Anweisung neu geschrieben werden.
- **Critic:** prüft über `S10.quality-*` die neuen Fragen; Stil und Länge
  stehen in Rubrik und Spec, das Eval-Set des Critics bleibt unverändert.

Gemessen an den vier Beispiel-Guides (r19) hätten die neuen Regeln vor allem
diese Längen verletzt: Stage-Intro (20 von 24 über 40 Wörter), Gear-Notizen je
Stufe (22 von 24 über 18 Wörter im Schnitt), Slot-Alternativen (155 von 174 über
18 Wörter, Boilerplate), Mechanik-Defences (4 von 4), Stage-Tree-Notizen
(7 von 24), Tier-Beschreibung (9 von 12). Zahl der Punkte (≤ 6 Tree-Notizen,
≤ 5 Checklistenpunkte, ≤ 7 Stats je Slot) halten sie bereits ein.

## 9. Was ein Umschreiben der Guide-Texte braucht

Nicht ausgeführt (Christian: Guides nicht ohne ausdrückliche Anweisung neu
planen oder neu erzeugen). Wenn die Anweisung kommt:

- **Nur Text-Aufgaben neu laufen lassen** (S6.notes, S9.* Notizen, Summary,
  Einleitung, Slot-Detail); Plan, Tree, Gems, Gear und Zahlen bleiben unangetastet.
- Pro Beispiel-Guide (Boneshatter, Lightning Arrow, Ice Nova, Storm Mage) ein
  Lauf mit Spec 7, danach `guide-critic` und die Messung gegen Rubrik 6;
  `appliesToShipped` der neuen Regeln dann entfernen.
- Die Stat-Priority-Karten brauchen `need` je Eintrag; die bestehenden
  Einträge gelten als `required`, die Zusatz-Mods müssen neu zugeordnet werden.
- Baseline des Benchmarks (`evals/guides/baseline.json`) neu messen, weil
  Rubrik 6 den Qualitätsanteil verändert.
- Kosten: nur Text-Stufen, kleine Aufgaben; Sonnet reicht.
