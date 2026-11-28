# Layout-Checkliste des Guide-Critics

Für den Layout-Durchgang (`docs/guide-critic/README.md`, Modus „layout"):
Der Critic sieht Screenshots des Guide-Fensters bei **1920, 2560 und 3840**
Pixeln Breite (`node tools/guide-screens.mjs`) und beantwortet jede Frage
mit erfüllt / nicht erfüllt, Fundstelle (Abschnitt, Breite) und Begründung.
Herkunft: Muster der Referenz-Guides (`reference-patterns.md`) und Christians
Feedback (große Monitore, Abstände, Gear wie im Spiel, Tree-Vollbild, Stufe
jederzeit wählbar). Stil und Tokens prüft zusätzlich der Skill
`poe-ui-design`.

| ID | Frage |
|---|---|
| L1 above-the-fold | Zeigt der erste Bildschirm bei 1920 ohne Scrollen Build-Name, Ascendancy, Stufen-/Variantenwahl, Kurzfassung und den Einstieg in den Fahrplan? |
| L2 stage-switch | Gibt es eine sichtbare Stufen-/Variantenwahl, die Gear, Gems und Tree gemeinsam umschaltet, ist die aktive Stufe jederzeit erkennbar (auch beim Scrollen)? |
| L3 navigation | Gibt es eine Abschnittsnavigation, die bei 2560 und mehr als eigene Spalte sichtbar bleibt? |
| L4 line-length | Bleibt Fließtext auch bei 2560 und 3840 gut lesbar schmal, und nutzt die zusätzliche Breite Seitenspalten (Navigation, Item-Details, Tree) statt gestreckter Zeilen oder leerer Ränder? |
| L5 scaling | Skalieren Schrift, Icons und Tree bei 3840 mit, statt als kleines Layout in der Mitte zu stehen? |
| L6 gear-grid | Ist das Gear wie im Spiel angeordnet (Item-Karten am Charakter), mit Details beim Überfahren, und sind leere oder Platzhalter-Slots klar gekennzeichnet? |
| L7 gem-panels | Hat jede Gem-Gruppe eine Karte mit Rolle (Clear, Boss, Utility) und Supports in Reihenfolge, die auch zugeklappt erkennbar ist? |
| L8 tree | Zeigt der Tree je Stufe die neuen Knoten gegenüber der vorigen Stufe, hat er eine Legende und lässt er sich als Vollbild öffnen? |
| L9 priorities | Sind Prioritäten echte geordnete Listen oder Tabellen, und haben Abzeichen eine Legende oder einen Tooltip? |
| L10 callouts | Haben Warnung, Tipp und Wechselpunkt je einen eigenen, sparsam eingesetzten Stil? |
| L11 provenance | Trägt jede Zahl ihre Herkunft (PoB, market, derived, uncalibrated) mit Version/Profil im Tooltip, und Preise ihr Datum? |
| L12 status | Stehen Daten-Release, PoB-Version und letzte Prüfung sichtbar im Kopf, und sind veraltete Teile gekennzeichnet? |
| L13 no-duplicates | Erscheint jedes Element (z. B. der Tree) nur einmal je Stufe, und bleibt die Seite durch Klappen/Tabs überschaubar lang? |
| L14 spacing | Sind Abstände, Ausrichtung und Typografie gleichmäßig: keine gequetschten Karten, keine verwaisten Überschriften, keine abgeschnittenen Texte? |
| L15 keyboard | Öffnen Tooltips auch per Fokus, sind Umschalter per Tastatur bedienbar, reicht der Kontrast auf dem dunklen Thema? |

Ein Screenshot zeigt keine Hover- und Fokuszustände. Fragen, die sich am
Bild nicht entscheiden lassen (L6 Hover, L11 Tooltips, L15), beantwortet der
Critic als „nicht prüfbar", nie als erfüllt. Wenn eine Prüfung nötig ist,
öffnet er die Seite mit dem MCP `playwright` (`.mcp.json`).
