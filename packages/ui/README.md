# @astrolabe/ui

Design-System von Astrolabe im Stil **„Obsidian-Instrument"**: Die App ist
ein okkultes Messinstrument. Obsidianglas, feine gravierte Haarlinien in
Grünspan, Eckwinkel statt Rahmen, Messwerte in Mono-Schrift, Stufen als
Marken auf einem Astrolabium. Zinnoberrot ist Fehlern vorbehalten.
Christian hat diese Richtung am 24.11.2026 aus drei Entwürfen gewählt
(Glutschmiede, Kodex, Obsidian-Instrument). Vorgaben:
`docs/architecture.md` §3.4 und Skill `poe-ui-design`.

## Verwendung

```tsx
import "@astrolabe/ui/styles.css"; // einmal an der App-Wurzel
import { Panel, ItemTooltip, StatValue } from "@astrolabe/ui";
```

Das Paket ist ein Quellpaket: `exports` zeigt auf `src/`, gebündelt wird vom
Verbraucher (Vite in `apps/web`). `build` prüft nur die Typen.

Eine Galerie aller Bausteine läuft in der App unter `#/design`
(`apps/web/src/views/DesignSystem.tsx`) und ist zugleich Ziel der
Screenshot-Tests.

## Tokens

`src/theme/tokens.css` ist die einzige Stelle mit Farbwerten, Schriftstapeln
und Abständen (Präfix `--ef-`). Komponenten und App-CSS nutzen nur
`var(--ef-…)`.

| Gruppe | Tokens |
|---|---|
| Obsidian | `ground`, `surface-1…3`, `inset`, `line`, `line-strong`, `engraving` |
| Grünspan | `verdigris-deep/dim`, `verdigris`, `verdigris-bright`; `--ef-glow-verdigris` |
| Knochen (Text) | `text-strong`, `text`, `text-muted`, `text-faint` |
| Rückmeldung | `danger` (Zinnober), `warning`, `success`, `info` (+ `-ground`) |
| Seltenheit | `rarity-normal/magic/rare/unique`, `gem`, `currency` |
| Herkunft | `prov-pob/market/derived/gamedata/sample/uncalibrated` |
| Glas | `--ef-glass-sheen`, `--ef-ambient`, `--ef-gradient-hairline` |
| Schrift | `--ef-font-display` (Marcellus SC), `--ef-font-body`/`--ef-font-flavour` (Alegreya Sans), `--ef-font-mono` (IBM Plex Mono) |
| Abstände | `--ef-space-1…7` = 4/8/12/16/24/32/48 px bei Basisgröße, in `rem` |
| Skalierung | `--ef-root-size` (Wurzel-Schriftgröße auf `html`): 16 px bis 1920 px Fensterbreite, dann fließend bis 24 px bei 3840; alle Längen-Tokens sind `rem` und wachsen mit. Neue Längen in `rem`, nicht `px` (Ausnahme: Haarlinien, viewBox-Einheiten) |
| Lesebreite | `--ef-measure` (78ch): längste Zeile für Fließtext |
| Form | keine Rundungen, Haarlinien `--ef-hairline`, Eckwinkel `--ef-bracket`, Fasen `--ef-chamfer-sm/md`, Astrolabium `--ef-dial-size` |

## Bausteine

| Baustein | Zweck |
|---|---|
| `Panel` | Glasplatte mit Eckwinkeln (`plate`) oder eingelassene Schale (`recessed`), Titel, Mono-Kicker, Haarlinie, Aktionen |
| `Button` | `primary`, `secondary`, `ghost`, `danger`; `sm`/`md`; `busy` (z. B. „PoB rechnet") |
| `Tabs` | gesteuert, WAI-ARIA-Muster, Pfeiltasten/Home/End; `variant="dial"` zeigt Stufen als Marken auf einem Astrolabium, Bogen bis zur aktuellen Stufe leuchtet, `dialCenter` für die Leitzahl, `dialAside` für Inhalt unter dem Rad (z. B. die Zahlen der Stufe; Rad und Aside stehen gemeinsam in `.ef-tabs__side`) |
| `ItemTooltip` | Glastafel mit Eckwinkeln in Seltenheitsfarbe, Mono-Kicker (Seltenheit · Klasse), Eigenschaften, Anforderungen (nicht erfüllt auch als Text), Implizite, Mods mit Präfix/Suffix, Tier und Wertebereich (`showTiers`), Flavour, Bezug; optional Spielbild (`art`, fehlt es oder lädt es nicht, bleibt die Karte ohne Bild; `artCredit` steht dann in der Fußzeile, Spielgrafiken immer mit Credit nach ADR-0007), Überschrift über den Eigenschaften (`propertiesCaption`, z. B. „Base values") und leiser Hinweis (`note`); eine Mod-Zeile kann statt `text` React-Knoten zeigen (`content`, z. B. Unterkarten auf Begriffen) |
| `EntityTooltip` | Karte im Look der Item-Tafel für alles, was kein Item ist: Gem, Passive (`passive`/`notable`/`keystone`), Aszendenz, Modifikator, Währung; Kicker, Titel, Untertitel, Tags, Anforderungen, Beschreibung (Zeilenumbrüche im Text trennen Absätze), Effektzeilen (`lines`, wie `description` und die Zeilen von `lineGroups` Text oder React-Knoten, etwa ein `HoverCard` für eine Unterkarte auf einem Begriff) und benannte Zeilengruppen (`lineGroups`, z. B. die Stat-Sets einer Gem), Hinweis, Bild mit `artCredit`, Bezug. Klassen nutzen den Ton `plain`. Alle Texte kommen vom Aufrufer (Katalog). Welche Spielgrafiken gezeigt werden dürfen, entscheidet der Daten-Release (ADR-0007), nicht die Komponente |
| `HoverCard` | Name im Fließtext mit gepunkteter Grünspan-Unterstreichung, der seine Karte zeigt. **Zeigen**: Maus nach kurzer Verzögerung, Tastatur beim Fokus; die Karte nimmt keine Zeiger-Ereignisse an und schließt, sobald der Zeiger den Namen verlässt. **Anpinnen** (wie bei Maxroll): Klick, Tippen, Enter oder Leertaste (ohne Modifikator, ohne gehaltene Taste) pinnt die Karte (`role="dialog"`, durchgezogene Unterstreichung, Schließen-Knopf, über die Tastatur gepinnt bekommt der Knopf den Fokus); sie bleibt bis Schließen, Escape, Klick außerhalb oder erneuten Klick auf den Namen und wandert beim Scrollen mit. **Unterkarten**: Namen in einer gepinnten Karte (z. B. Knoten einer Aszendenz) öffnen ihre eigene Karte neben der ersten (`placeBeside`, sonst wie `placeCard`); ein Klick in eine Unterkarte hält alle offen, Escape schließt die innerste zuerst, und bewegt sich eine Karte, setzt sie ihre Unterkarten neu. Tab hinter dem letzten Namen einer gepinnten Karte (Shift+Tab vor ihrem Schließen-Knopf) führt zurück zum Namen, von dem sie kam; eine nur gezeigte Karte ist `inert`. Der Auslöser ist ein `span` mit `role="button"`, damit er mit der Zeile umbricht. Karte im Portal, unter oder über dem Namen, im Fenster gehalten (`placeCard`), wird bei Größenänderung neu gesetzt. Platz für eine feste App-Leiste oben gibt die App über `--ef-hovercard-inset-top` |
| `Tour` | Geführte Tour (Produkt-Tour): die App wird abgedunkelt, das Element des Schritts bleibt in einem Grünspan-Rahmen hell (Spotlight: Rahmen mit riesigem Schatten als Abdunklung, gleitet zwischen den Schritten), daneben eine Karte mit „Step X of Y“, Titel, Text, Fortschrittsleiste, Back/Next und Skip tour. Pfeiltasten blättern, Escape überspringt, Tab bleibt auf der Karte, der Fokus kehrt am Ende zurück; die App dahinter ist nicht bedienbar (`role="dialog"`, `aria-modal`). Schritt = `TourStepView` (`target`: CSS-Selektoren, der erste sichtbare gewinnt; ohne Treffer nach 2,5 s oder ohne Selektor steht die Karte mittig). Platzierung `placePopover` (bevorzugte Seite, sonst gegenüber, sonst seitlich, sonst mittig; Pfeil unter der Mitte des Elements). Der Aufrufer hält Schrittnummer und Bedeutung des Schließens (`finished`/`skipped`). Ebene `--ef-z-tour` liegt über den Hover-Karten |
| `StatValue`, `StatGrid` | Kennzahl mit Herkunft; Zustände `ready`, `loading`, `error`, `uncalibrated`, `stale`. `StatValue` rendert `dt`/`dd` und gehört immer in ein `StatGrid` |
| `ProvenanceBadge` | Herkunft einer Zahl; Form des Markers je Art, Farbe nie einziges Signal |
| `Callout`, `Badge` | Hinweise und Zustände, Ton immer auch als Text/Icon |
| `Ledger`, `GuideNotes` | Guide-Leser: Messwert-Tabelle mit Herkunft und Zuständen, nummerierte Notizen (01, 02, …) |
| `Sigil`, `OrnamentDivider`, `Diamond` | eigene Ornamente (Astrolabium-Siegel, gravierte Trennlinie) |

## Passive Tree

`PassiveTree` zeigt den Tree als Messinstrument: PixiJS (WebGL) zeichnet
Knoten, Verbindungen, die Orbit-Ringe jeder Gruppe als Gravur und einen
gradierten Lünettenring um den ganzen Tree. Mit dem Symbol-Atlas des Servers
(`TreeIconSheet`, Original-Grafiken freigegeben von Christian, 28.11.2026) tragen alle Knoten ihr Original-Symbol und ihren
Original-Rahmen wie in Path of Building: Größen nach PoB (`tree/tree-art.ts`),
nicht zugewiesene Symbole halb so hell, der Rahmen wechselt bei Zuweisung auf
seine „allocated“-Variante; neue Punkte einer Stufe bekommen zusätzlich einen
dünnen Ring in der Farbe „new“. Alle Symbole und Rahmen sind Sprites aus einer
Textur. Ohne Atlas zeichnet der Renderer eigene Formen: Punkt (klein), Raute
(Attribut), Doppelring (Notable), Stern im Ring (Keystone), Fadenkreuz
(Jewel-Sockel), Skalenring (Klassenstart); reine Bildknoten (`decoration`)
sind immer eine gravierte Rosette.

Mit dem Hintergrund des Servers (`backdrop`, `TreeBackdropArt`, ADR-0009) zeichnet der Renderer
den Baum wie Path of Building: Hintergrundkachel (eine Wiederholung je 100 Bildschirmpixel),
Klassenporträt in der Mitte mit Ring und leuchtendem Teil, der zum Start der Klasse zeigt,
Effekt-Grafiken unter Notables (zugewiesen voll, sonst 15 %) und die Verbindungen als Original-
Bilder je Aussehen und Zustand (`normal`, `intermediate` für neue und zurückgenommene Punkte,
`active` für behaltene). Gerade Verbindungen sind ein Rechteck, Bögen derselbe Streifen entlang
des Orbits gebogen (`tree/tree-backdrop.ts`, je ein Mesh pro Aussehen und Zustand). Mit Hintergrund
entfallen die gravierten Orbit-Ringe, Rosetten und einfachen Linien; die Lünette bleibt.

Der Renderer zeichnet auf Anforderung (ein Frame nach jeder Änderung von
Kamera, Hervorhebung oder Fokus), nicht in einer Dauerschleife: der Tree ist
groß, und ein laufender Ticker hielt Software-WebGL (CI, Rechner ohne GPU)
so beschäftigt, dass Screenshots nie stabil wurden.

| Teil | Datei | Aufgabe |
|---|---|---|
| Modell | `tree/tree-model.ts` | `buildTreeView(nodes, groups, { include })` aus `PassiveNode`/`PassiveGroup` des Katalogs: Punkte, Bögen, Kanten (einmal je Paar, keine über Aufstiegsklassen hinweg), Grenzen. Knoten ohne Punkt oder mit unbekannter Art stehen in `issues`, nie bei 0,0 |
| Zeitleiste | `tree/tree-timeline.ts` | `buildTimeline(stages)` aus `allocationOrder`/`respecs` je Stufe (Form von `ProgressionStage`); Respecs werden vor den neuen Punkten erstattet. `stateAt(cursor)` liefert belegt, neu (mit Punktnummer) und erstattet |
| Renderer | `tree/renderer.ts` | Kamera (Zoom am Mauszeiger, Ziehen, Tastatur), Treffertest über ein Raster, Hervorhebung. Farben aus `--ef-tree-*`, wird nur per `import()` geladen |
| Kanten | `tree/tree-edges.ts` | Teilt die Kanten in verteilt, neu in der Stufe und zurückgegeben. Klassenstart und Ascendancy-Start gelten als verteilt, ohne in der Liste zu stehen; der Build nennt den Ascendancy-Start nicht. `implicitStarts` füllt den Ascendancy-Start, sobald ein Nachbar verteilt ist. |
| Oberfläche | `tree/PassiveTree.tsx`, `TreeCanvas.tsx`, `TreeTimelineRule.tsx` | Anzeigen in den Ecken (Stufe, Zähler, Suche, Zoom, Legende, Herkunft), Knotenkarte bei Hover/Klick, Namen belegter Notables ab einer Zoomstufe, Punktnummern, Zeitleiste als gravierte Skala mit Abspielen, Aufstiegs-Einschub, Textliste der Stufe als zugängliche Alternative |

Ascendancy (seit 4.12.2026, im Hauptbaum seit dem Umbau am selben Tag): Die Ascendancy des Builds wird im Hauptbaum gezeichnet, in ihrem eigenen Teil des Baums wie in PoB (`mergeTreeViews` fügt Haupt- und Ascendancy-Ansicht zu einer Zeichenfläche zusammen; das Backdrop trägt dafür `ascendancyPortrait`). Ein eigenes Inset gibt es nicht mehr. Genommene Knoten leuchten wie im Hauptbaum, neue der Stufe tragen ihre Nummer (ab 1, getrennt vom Hauptbaum), Notables ihren Namen. Der Knopf „Show ascendancy“ im Kopf und ein Knopf in der Zoomleiste fahren die Kamera zur Ascendancy (sie liegt außerhalb des Baumrings und ist auf der Anfangsansicht nicht im Bild, wie in PoB). Die Seitenleiste führt die neuen Ascendancy-Knoten als eigene Liste „Ascendancy trial“ vor den Passivpunkten; ein Klick auf einen Eintrag fährt zum Knoten. Der Startknoten der Ascendancy ist kein Punkt und steht in keiner Liste. Punkte, die erst eine spätere Stufe nimmt, erscheinen in früheren Stufen als „geplant“ (Ring und Nummer auf der Zeichenfläche, Liste „planned for later stages“ mit dem Namen der Stufe). Das ist reine Anzeige aus der Timeline und deckt ältere Guides ab, die Ascendancy nur im Endgame tragen; Guides mit Trial-Plan zeigen die echte Verteilung je Stufe. Der Tree-Editor (`PassiveTreeEditor`) zeichnet die Ascendancy genauso im Hauptbaum (Klick auf einen Knoten setzt den Pfad ab dem Ascendancy-Start). Die Screenshot-Baselines des Passive Tree (`tree.spec.ts`) zeigen das Inset nicht mehr, dafür den Knopf „Show ascendancy“ im Kopf.

Tree-Editor (seit 4.12.2026, F-06): `PassiveTreeEditor` ist der freie Editor auf demselben Renderer. Ein Klick auf eine nicht verteilte Passive verteilt den kürzesten Pfad dorthin (bei gleich langen Pfaden der über die kleineren Ids, `tree/tree-edit.ts` `pathTo`), ein Klick auf eine verteilte nimmt sie und alles, was nur an ihr hängt, zurück (`refund`); Hover zeigt vorher, was der Klick ändert. Ob der Baum erlaubt ist, entscheidet PoB auf dem Server. Mit PoBs Power-Report färbt `tree/tree-power.ts` jede nehmbare Passive wie PoBs Heatmap (PassiveTreeView.lua, v0.23.1): je Kanal `sqrt(power / max * 1,5)`, Offensive rot, Defensive blau, der starke Teil beider grün dazu; die drei Farben sind Tokens (`--ef-tree-power-offence`, `-defence`, `-both`). Das Leuchten (`heatGlow`) wächst mit dem Quadrat der Stärke in Radius, Deckkraft und Ring, damit die wichtigsten Passives deutlich vor den schwachen hervorstehen (PoBs Wurzel allein lässt fast alle hell wirken). Wahlweise färbt ein einzelner Wert (PoBs „single stat“). Die Seitenleiste listet die besten Passives (Anteil an PoBs Maximum, optional je Punkt), Suche und Filter nach Art markieren Treffer. Der Editor rechnet nichts selbst: alle Werte kommen als Props.

Zustände: neu in der Stufe leuchtet (`--ef-tree-new`), früher belegt ist
gedämpft (`--ef-tree-allocated`), Respec ist bernsteinfarben und
durchgestrichen (`--ef-tree-respec`, auch in der Liste als Text). Schlägt
WebGL fehl, steht der Fehler im Rahmen, kein leerer Tree. Zählwerte im
Anzeigefeld sind Anzahlen von Knoten, keine Spielwerte.

## Zahlen

Komponenten erfinden keine Zahlen. `StatValue` bekommt einen `ValueState`;
es gibt keinen Ersatzwert: Laden, Fehler und „unkalibriert" sind sichtbare
Zustände, nie `0`. `formatNumber` formatiert nur (en-US, die App ist komplett englisch; `ratio` mit drei
signifikanten Stellen, damit ein kleines Verhältnis wie Gewinn pro Divine nie als 0 erscheint) und wirft bei
`NaN`/`Infinity`. `ProvenanceView` ist ein UI-Modell und wird aus dem
`Sourced<T>`-Vertrag in `packages/contracts` abgebildet, sobald dieser
vorliegt. Die Art `sample` kennzeichnet Fantasiewerte aus Fixtures
(`calc-fake`) und erscheint nie in echten Guides; die Abbildung aus
`Sourced<T>` darf `sample` nie erzeugen. Felder, die heute abweichen
(`calcProfile` statt `calcId`, `dataRelease` statt `gameVersion`+`table`,
fehlende `league`/`from`), werden mit dem Vertrag angeglichen.
`ItemTooltip` verlangt eine `provenance` für alle Zahlen der Karte.
`ModKind` folgt `ModSpec.kind` aus `docs/data-model.md`.

## Schriften und Rechtliches

Alle Schriften stehen unter der SIL Open Font License 1.1 und werden über
`@fontsource/*` mit der App ausgeliefert (kein CDN, offline). Siehe
[FONTS.md](FONTS.md). Keine Spielgrafiken, Spielschriften oder Logos.

## Offen

- Helles Thema (laut Plan zusätzlich)
- Passive Tree: Waffenset-Umschalter, Jewel-Radien (F-03), Hintergrundgrafiken der Gruppen und Verbindungstexturen wie in PoB
- Crafting-Flow (React Flow), Gem-Setup, Stat-Kurven
- Abbildung `Sourced<T>` → `ProvenanceView`, sobald `packages/contracts` da ist

Guide-Baum: Ascendancy-Passives, die spätere Stufen nehmen (`planned`), und die der aktuellen Stufe leuchten wie verteilte (gefüllt, aktive Verbindungen); ein Ring und eine blasse Nummer halten die geplanten auseinander.
