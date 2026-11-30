# ADR-0009: Original-Grafiken des Passive Trees aus den Baumdaten von Path of Building

- Status: **angenommen** (Christian, 2026-11-28: Original-Grafiken auch für die Tree-Knoten, die
  GGG-Devs hätten nichts dagegen; 2026-11-30: „ich hätte übrigens auch gerne die icons für die
  kleinen passives etc auf dem passive skill tree drauf genau wie in path of building auch.")
- Datum: 2026-11-30 (hält die Entscheidungen vom 28.11. und 30.11. fest)
- Ergänzt: ADR-0007 (dort ausdrücklich ausgenommen: Tree-Icons), ADR-0004 (lokal, Installer)
- Feature: F-12

## Kontext

Der Passive Tree zeichnete zuerst eigene Formen. Christian wollte zur Orientierung die
Original-Symbole (28.11., umgesetzt in #206/#208 für Notables, Keystones, Ascendancy- und
Klassenstarts), am 30.11. dann alle Knoten wie in Path of Building: auch kleine Passives und
Attribute, mit den Rahmen je Zustand.

Path of Building (MIT) liefert die Baumdaten mit: `src/TreeData/<Version>/tree.json` und die
Textur-Sheets (`skills_*_BC1.dds.zst` für Symbole, `group-background_*.dds.zst` für Rahmen, BC7).
Die Grafiken darin sind Spielgrafiken von GGG.

## Entscheidung

- Der lokale Server baut beim ersten Aufruf einen Atlas (ein PNG und ein Index nach
  `TreeIconAtlas`, contracts 0.47.0) aus den Sheets des mitgelieferten PoB, nur im Speicher. Im
  Repository und im Daten-Release liegen keine Tree-Grafiken.
- Welcher Knoten welches Symbol und welchen Rahmen bekommt und wie groß beides ist, folgt den
  Zeichenregeln von PoB (gepinnte Version, Quelle in den Code-Kommentaren); nicht zugewiesene
  Symbole sind wie in PoB halb so hell.
- Der Installer packt nur diese Sheets aus dem PoB-Ordner (zusammen ca. 22 MB über alle
  Baumversionen); der Installer-Job prüft das.
- Credit einmal, nicht je Symbol: auf der Credits-Seite (Symbole und Rahmen) und als „Game graphics
  © Grinding Gear Games" in der Fußzeile jeder Seite. (Ursprünglich auch „Node icons © Grinding
  Gear Games" unter dem Baum; am 30.11.2026 auf Vorgabe aus dem Projekt-Chat auf die Credits-Seite
  gelegt, siehe Erweiterung unten.) Keine Logos, kein Anschein offizieller Herkunft.
- Fehlt ein Sheet oder ein Rahmen, zeigt das Fenster einen Hinweis bzw. der Server loggt eine
  Warnung; kein Ersatzbild.

## Verworfene Alternativen

- Eigene Symbole: von Christian abgelehnt (zu wenig Orientierung).
- Extraktion aus den Spieldateien in CI (wie ADR-0007): unnötig, PoB liefert die Sheets schon
  aus; ein zweiter Weg wäre doppelte Pflege.
- Vorgefertigter Atlas im Repository: wäre an eine Baumversion gebunden (nicht patch-agnostisch)
  und brächte Spielgrafik ins Repository.

## Folgen

- Ein PoB-Update mit neuen Baumdaten bringt neue Symbole und Rahmen ohne Code-Änderung.
- ~~Verbindungstexturen, Gruppen- und Meisterschafts-Hintergründe von PoB sind nicht Teil davon;
  die Kanten bleiben eigene Linien.~~ Erweitert am 30.11.2026, siehe unten.
- Die Freigabe durch GGG ist wie bei ADR-0007 mündlich über Christian.

## Erweiterung (30.11.2026): Verbindungen und Hintergründe

Christian möchte den Baum „genau wie in Path of Building" (30.11.2026, Auftrag mit den Symbolen
der kleinen Knoten; die Koordination hat Verbindungen und Hintergründe ausdrücklich als Teil davon
bestätigt). Die Freigabe der Originalgrafiken vom 28.11.2026 gilt für alle Grafiken des Baums.

- Gleicher Weg wie oben: Der Server baut zur Laufzeit aus `TreeData/<Version>` einen zweiten Index
  mit Bild (`TreeBackdrop`, contracts 0.48.0, `GET /api/tree/backdrop.json|png`): Hintergrundkachel,
  Ring der Mitte mit leuchtendem Teil, Effekt-Grafiken unter Notables und Gruppenmitten
  (PoE2-Baumdaten haben keine eigenen Gruppenhintergründe). Aus den Sheets wird die Mip-Stufe
  gelesen, die passt; es wird nichts hochskaliert.
- Verbindungen: Die geraden Verbindungsbilder (`<Aussehen>_orbit_<Zustand>0.png`) liefert der
  Server unverändert aus. Bögen biegt das Fenster aus demselben Streifen, statt PoBs eigene
  Bogenbilder je Orbit (`<Aussehen>Orbit1..9<Zustand>`, bis etwa 1333 px im Quadrat) zu laden. Das
  ist eine Annäherung: Linienbild und Zustandsfarben stimmen, die Zeichnung der Bogenbilder kann im
  Detail abweichen. Dafür bleiben es neun kleine Bilder statt etwa 165 MB Grafikspeicher.
- Ascendancy-Porträts liegen in einem 42-MB-Sheet; der Server liest daraus nur die Scheibe der
  gefragten Ascendancy (gestreamt) und hält das Ergebnis im Speicher.
- Der Installer packt die zusätzlichen Sheets und Verbindungsbilder mit, aber nur noch für die
  neueste Baumversion: Der Server liest nur `TreeData/<neueste Version>`, ein afterPack-Schritt
  (`apps/desktop/scripts/prune-tree-art.mjs`) entfernt die Grafiken der älteren Versionen wieder.
  Zusammen mit Symbolen und Rahmen sind das etwa 62 MB (bei PoB v0.23.1); über alle Versionen wären
  es etwa 245 MB. Der Installer-Job prüft beides.
- Credit: Die Credits-Seite nennt die Tree-Grafiken („passive tree art": Symbole, Rahmen,
  Verbindungen, Hintergründe) als Graphics © Grinding Gear Games, dazu der Hinweis „Game graphics
  © Grinding Gear Games" in der Fußzeile jeder Seite; nicht unter jedem Baum.
