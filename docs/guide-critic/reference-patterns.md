# Referenzmuster guter Build-Guides

Stil, Reiter und Längenbudgets des Maxroll-Referenzguides stehen ausführlich in
`maxroll-struktur-und-kuerze.md` (Detailanalyse, Vorher/Nachher).

Stand: 28.11.2026. Grundlage des Guide-Critics (`docs/guide-critic/README.md`)
und der Rubrik `config/agents/guide-rubric.json` (Version `guide-rubric-6`).

**Was hier steht:** Aufbau- und Schreibmuster starker Community-Guides, in
eigenen Worten zusammengefasst. **Was hier nicht steht:** kein kopierter Text,
keine Spielfakten, keine Zahlen. Spielwissen kommt weiterhin nur aus dem
Katalog (CLAUDE.md, „Kein Spielwissen aus dem Modellgedächtnis").

Gelesen am 28.11.2026:

| Quelle | Art | Rolle |
|---|---|---|
| maxroll.gg, PoE1-Guide (Liga-Starter, von Christian vorgegeben) | PoE1-Guide, Liga-Starter bis Aspirational | Hauptreferenz für Aufbau und Tiefe; Spielinhalte sind PoE1 und werden **nicht** übernommen |
| mobalytics.gg, „Hollowed One" League Start to Endgame | PoE2, Liga-Starter mit zwei Endgame-Varianten | gute Mechanik-Gliederung, Upgrade-Reihenfolge |
| mobalytics.gg, „Plantmage" | PoE2, Liga-Starter | Gear je Akt, Währungs-Priorität |
| vulkk.com, Warrior Leveling | PoE2, Leveling bis Endgame | „Warum" je Gem und Knoten |
| mobalytics.gg, „Mortar Cannon Totems (budget)" | PoE2 | Negativbeispiel |

## 1. Aufbau eines Guides auf Maxroll-Niveau

1. **Kopf:** Klasse/Ascendancy, Hauptskill, Patch, Datum der letzten
   Änderung, Sprungmarken zu Änderungsprotokoll und FAQ.
2. **Einleitung in mehreren Absätzen**, jeder mit eigener Aufgabe:
   Spielgefühl und für wen der Build ist; wie der Schaden entsteht
   (Kernmechanik); **Fahrplan mit benannten Wechselpunkten** (womit man die
   Kampagne spielt, wann man auf welches Setup wechselt und was dafür
   vorhanden sein muss); wie sich die Verteidigung je Phase ändert; welche
   Schlüssel-Items den Build tragen und ab wann.
3. **Varianten-Umschalter über allem:** Kampagne → frühes Mapping →
   Schlüssel-Unique → Endgame → Aspirational. Er schaltet Gear, Gems, Tree,
   Ascendancy und FAQ gemeinsam um.
4. **Gear je Variante** als Item-Raster mit Hover-Details; darunter knappe
   Notizen, die je Item sagen: was Pflicht ist, warum, was egal ist, welche
   Alternative reicht, und unter welcher Bedingung sich ein Wechsel lohnt.
5. **Gems je Variante** mit Notizen: Rolle jedes Setups, Prioritäten,
   Ersatz-Supports, Bedingungen („lohnt sich erst, wenn …"), Attribut-Fallen.
6. **Passive Tree je Variante** mit Juwelen-Notizen: welche Mods ein Juwel
   haben muss, wovor man sich hüten muss, was eine Variante ausmacht.
7. **Ascendancy-Reihenfolge**, jeder Knoten mit einem Satz zum Grund.
8. **FAQ**, die mehr ist als Fragen: Vertiefungen der Kernmechaniken,
   Crafting-Anleitungen der teuren Items, „brauche ich perfekte Rolls?",
   „warum nicht Item X?", zu meidende Map-Modifier.
9. **Zusammenfassung** in wenigen Sätzen: Stärken, Grenzen, was den Build
   vom guten Mapper zum Allrounder macht.
10. **Änderungsprotokoll mit Grund** je Änderung.

## 2. Schreibmuster, die Qualität ausmachen

- **Jede Empfehlung mit „weil".** Ein Item, ein Gem, ein Knoten ohne Grund
  ist eine Behauptung, keine Anleitung.
- **Bedingungen statt Dogmen:** „lohnt sich erst, wenn …", „reicht, bis …",
  „egal ist …". Das lehrt Urteilsvermögen.
- **Wechselpunkte mit Auslöser** (Level, Akt, Item, Währung), nicht nur
  „später".
- **Getrennt erklärt:** wie der Build tötet und wie er überlebt; jede
  Verteidigungsschicht mit dem, was sie **nicht** abdeckt.
- **Upgrade-Reihenfolge über alle Slots** mit Grund, wo das erste Geld
  hingeht.
- **Aspirational ist konkret:** benannte Chase-Items, was jedes für diesen
  Build bringt, in welcher Reihenfolge man sie holt, und ob ein
  Zwischenzustand schlechter ist als beide Enden.
- **Mapping und Bossing als eigene Abläufe** mit Reihenfolge der Tasten und
  den Signalen des Kampfs.
- **FAQ nach Symptomen** („ich sterbe an …", „zu langsam") mit Schritten.
- **Ehrliche Schwächen**, die an Inhalte oder Situationen gebunden sind.

## 2a. Zielgruppe: Veteranen (Christian, 29.11.2026)

Astrolabe schreibt für Spieler mit vielen Jahren PoE-Erfahrung. Sie wollen
wissen, wie man genau diesen Build spielt, nicht wie das Spiel funktioniert.

- **Keine Grundlagen:** Sätze wie „Knoten in der Reihenfolge der Tabelle
  nehmen", „Supports erst in der Stufe verlinken, die sie nennt" oder
  „Resistenzen cappen" gelten für jeden Build und sind für Veteranen wertlos.
- **Warum und Konkretes:** „Nutze <Skill> ab dem ersten Pack" ist erst
  vollständig mit den Supports, dem, was jeder davon an <Skill> ändert, dem
  Grund für den Zeitpunkt, der naheliegenden Alternative und dem gemessenen
  Effekt.
- **Nischenprobleme:** knappe Attribute in einer Stufe, Spirit oder Mana,
  Abwehrlücken, Konflikte zwischen Items oder Gems, Mechaniken, die PoB nicht
  zeigt, jeweils mit Zeitpunkt, Symptom und Abhilfe.

Spec-Einträge `audience`, `why-and-what`, `build-pitfalls` (`guide-spec-3`),
Rubrikfragen `stage-veteran`, `mechanics-gem-why`, `build-pitfalls`,
`playstyle-veteran` (`guide-rubric-6`).

## 3. Was schwache Guides falsch machen

- Widersprüche zwischen Einleitung, Abschnitten und Änderungsprotokoll.
- Versprochene Variante (z. B. „Budget") fehlt.
- Kerninhalt nur im Video, Tree nur als Punktzahl.
- Unerklärte Abzeichen und Stufennummern („Tree 1, Tree 2").
- Leere Endgame-/Atlas-Abschnitte.
- Zahlen ohne Herkunft, veraltete Preise ohne Datum.
- Werbeton, Superlative, „skill issue" statt Lösung.

## 4. Generische Sätze erkennen

Test: **Würde der Satz unverändert in einem Guide für einen anderen Build
stimmen?** Dann ist er generisch.

| Warnsignal | Schlecht (erfunden) | Gutes Muster |
|---|---|---|
| Lob für alle | „Für Anfänger und Profis gleichermaßen." | „Passt zu Spielern, die <Spielweise>; weniger, wenn <Gegenvorliebe>, weil <MainSkill> <Anforderung> braucht." |
| Leere Verteidigung | „Praktisch unkillbar." | „<Schicht A> deckt <Schadensart>, <Schicht B> deckt <andere>; die Lücke ist <Art>, dafür <Skill/Flask>." |
| Priorität ohne Grund | „Hol <KeyUnique> so früh wie möglich." | „<KeyUnique> ermöglicht <Mechanik>; ohne verliert <MainSkill> <Funktion>. Bis <Auslöser> reicht <AltItem>." |
| „Mehr Schaden stapeln" | „Danach einfach Schaden stapeln." | „Nächstes Upgrade: <Stat> auf <Slot>, weil <MainSkill> über <Mechanik> damit skaliert." |
| Spielgefühl statt Ablauf | „Spielt sich flüssig." | „Mapping: <Skill A> sammelt, <Skill B> zündet, <Movement> zum nächsten Pack." |
| Boss als Floskel | „Bosse schmelzen." | „Boss: <Setup> legen, im Fenster nach <Signal> <Buff>, <Defensiv-Skill> für <Angriffsart> aufheben." |
| Vage Warnung | „Vorsicht in hohen Stufen." | „Maps mit <ModKategorie> meiden, weil <Schicht> dagegen nicht wirkt." |
| Budget ohne Inhalt | „Geht mit jedem Budget." | „Budget: <ItemSet A>. Auf <Variante B> wechseln, sobald <Bedingung>; <Slot> bis dahin nicht stückweise tauschen." |
| Verweis statt Inhalt | „Details im Video." | Kernschritte im Text, Video nur als Ergänzung. |
| Optional ohne Kriterium | „Je nach Geschmack." | „<Gem>, wenn <Situation>; sonst <AltGem>, weil <Abwägung>." |
| Schuld statt Lösung | „Wenn du stirbst: skill issue." | „Häufige Ursache: <Fehler>; Abhilfe: <Handlung>; prüfen an: <Signal>." |
| Stufen ohne Namen | „Tree 1, Tree 2." | „<Stufenname>: nach <Auslöser>, Ziel <Funktion>, neue Knoten <Cluster>." |

Diese Muster stecken als Beispiele (`examples`) in den Rubrik-Fragen, damit
jeder Prüfer, Claude oder ein anderes Modell, dieselbe Messlatte hat.

## 5. Zahlen im Guide-Text (Christian, 30.11.2026)

Christian (30.11.): Die Texte enthielten viel zu viele konkrete Zahlen („tauscht man X ein,
errechnet sich Y Schaden und Z effektive Trefferpunkte“); ein Spieler im Spielfluss braucht
Statprioritäten und Entscheidungen, keine Messwerte. Gelesen wurde neben den bekannten Referenzen
der von Christian genannte Mobalytics-Guide „Martial Artist Monk“ (PoE2, Liga-Starter bis Endgame);
Maxroll sperrt Bots per robots.txt und wurde nicht abgerufen.

Befund dort: **keine** DPS- oder EHP-Werte im Text. Zahlen sind Schwellen mit Folge („mindestens
so viel Spirit am Amulett, sonst Herald weglassen“, „Bewegungstempo möglichst hoch“) oder Mod-Zahlen;
Slot-Notizen folgen immer derselben Reihenfolge: wichtigste Priorität, Zusatzmods mit Zweck,
günstige Alternative, Auslöser für das Upgrade; Budget-Optionen tragen einen Preishinweis.

Regeln daraus (Spec `readable`, Rubrik `guide-rubric-6`):

- Priorität in Worten (Statrang, Grund, Ersatz), Messwerte nur zum Entscheiden, das Ergebnis dann in
  Worten („deutlich stärker“, „spielt nur gegen Bosse eine Rolle“).
- Eine Zahl steht nur, wenn der Spieler wegen ihr anders handelt: Schwelle mit Folge, Anforderung,
  die knapp verfehlt wird, Kosten, die die Kaufreihenfolge bestimmen.
- Gemessene Obergrenzen je Textteil (Regeln `*-numbers`, Maß `calcs`); drei Prüffragen
  (`slot-priorities-in-words`, `tier-readable`, `stage-numbers-decisive`).

## 6. Kürze und Crafting (Christian, 30.11.2026, 22:53)

Christian: Die Guides sind noch viel zu ausführlich; Vorbild ist der Maxroll-Defiler-Guide (PoE1,
„pure perfection"): auf den Punkt, nur nützliche Informationen, kein Fluff, kein „Hardcore-Number-
Crunching". Crafting-Ratschläge bleiben vorerst ganz aus den Guides (die Plan-Texte nennen bisher
nur Exalted Orbs; Tuning folgt nach dem Release). Maxroll sperrt Bots per robots.txt, der Guide wurde
nicht abgerufen; die Muster stammen aus den gelesenen Mobalytics-/Vulkk-Guides und den früheren Notizen.

Regeln (Spec `concise`, `depth`, `why-and-what`, `craft`; Rubrik `guide-rubric-6`):

- Zuerst die Entscheidung oder Anweisung, der Grund in einem Nebensatz, dann Schluss.
- Notiz, Tipp, Begründung, Checklistenzeile: ein bis zwei Sätze; FAQ-Antwort höchstens drei.
- Kein Ankündigungssatz, keine Füllwörter, kein Hinweis darauf, was der Guide gemessen hat oder nicht.
- Kein Fakt zweimal, schon gar nicht dieselbe Empfehlung in Slot, Tier und FAQ.
- Gemessene Mindestwörter der Rubrik sind niedrig angesetzt; die Prüffragen `concise-summary` und
  `concise-gear` prüfen die Kürze.
- Crafting: ein kurzer Hinweis (fertiges Item, Kauf im Handel); keine Währungsfolgen, keine
  Erfolgschancen, keine Notbehelfe.
