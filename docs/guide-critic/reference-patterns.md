# Referenzmuster guter Build-Guides

Stand: 28.11.2026. Grundlage des Guide-Critics (`docs/guide-critic/README.md`)
und der Rubrik `config/agents/guide-rubric.json` (Version `guide-rubric-2`).

**Was hier steht:** Aufbau- und Schreibmuster starker Community-Guides, in
eigenen Worten zusammengefasst. **Was hier nicht steht:** kein kopierter Text,
keine Spielfakten, keine Zahlen. Spielwissen kommt weiterhin nur aus dem
Katalog (CLAUDE.md, „Kein Spielwissen aus dem Modellgedächtnis").

Gelesen am 28.11.2026:

| Quelle | Art | Rolle |
|---|---|---|
| maxroll.gg, Wretched Defiler Spectre Necromancer League Starter (von Christian vorgegeben) | PoE1-Guide, Liga-Starter bis Aspirational | Hauptreferenz für Aufbau und Tiefe; Spielinhalte sind PoE1 und werden **nicht** übernommen |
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
