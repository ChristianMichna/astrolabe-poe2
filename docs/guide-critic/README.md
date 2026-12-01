# Guide-Critic

Stand: 1.12.2026. Ein unabhängiger Prüfer für Astrolabe-Guides, der so
streng urteilt wie ein guter Community-Guide-Autor (Referenz: Maxroll).

## Warum

Bis jetzt hat im Forge-Lauf derselbe Claude den Guide geschrieben und in S10
selbst geprüft (`S10.critic` für G8, `S10.quality-*` für G7). Eine
Selbstprüfung bestätigt, was der Autor meinte, nicht was im Text steht; der
Auto-Modus hat ein „keine Mängel" deshalb als Umgehung der Kontrolle
blockiert. Christian will außerdem einen Critic, der wie ein eigenes, auf
Top-Guides getrimmtes Modell urteilt, auch über Schreibqualität und Layout.

Ein feinjustiertes eigenes Modell ist mit Abo-Nutzung nicht machbar. Der
Critic nähert es an durch:

1. **Unabhängigkeit:** eigener Agent ohne Schreibkontext; die S10-Aufgaben
   sagen jedem Client, sie an einen getrennten Prüfer zu geben
   (`INDEPENDENT_REVIEW` in `packages/agents/src/prompts.ts`).
2. **Referenzsammlung:** `reference-patterns.md` (Aufbau- und Schreibmuster von
   Maxroll und weiteren Guides in eigenen Worten, ohne Spielfakten) und
   `maxroll-struktur-und-kuerze.md` (Reiter, Längenbudgets, Stimme, Vorher/Nachher).
3. **Kalibrierte Rubrik:** `config/agents/guide-rubric.json` (`guide-rubric-6`)
   mit Gut/Schlecht-Beispielen je Frage; die Beispiele gehen mit jeder
   Prüfaufgabe an das Modell.
4. **Layout-Durchgang:** `layout-checklist.md` auf Screenshots bei 1920, 2560
   und 3840 (`tools/guide-screens.mjs`).
5. **Eval-Set:** `evals/critic/`, misst Übereinstimmung, durchgelassene
   schwache Texte, gefundene Problemarten und Fehlalarme gegen die Bars in
   `config/agents/critic-eval.json`.

## Was neu geprüft wird

| Prüfung | Wo |
|---|---|
| Widersprüche, Reihenfolge, Modus/Budget | `S10.critic`, Problemarten `contradiction`, `order`, `mode-or-budget` |
| Aussagen passen zum Katalog | `S10.critic` (`catalog-mismatch`), Frage `mechanics-catalog` |
| Mengen in Worten ohne PoB-Messung | `S10.critic` (`unbacked-quantity`); Ziffern fängt weiter der Zahlen-Linter |
| Generische Texte | `S10.critic` (`generic`), Fragen `summary-specific`, `stage-specific`, `playstyle-specific`, `atlas-build-specific` |
| Endgame- und Aspirational-Tiefe | Fragen `gear-upgrade-path`, `gear-aspirational`, `atlas-build-specific`; Spec-Eintrag `endgame-first` |
| Veteranen-Tiefe: keine Grundlagen, Warum und Konkretes, Nischenprobleme | Fragen `stage-veteran`, `mechanics-gem-why`, `build-pitfalls`, `playstyle-veteran`; Spec-Einträge `audience`, `why-and-what`, `build-pitfalls` |
| Stil und Kürze nach dem Referenz-Guide: Anweisung statt Beschreibung, Grund in einer Klausel, Notizen statt Absätze, Required/Optional je Slot, ein Satz Crafting | Fragen `stage-voice`, `slot-priority-card`, `skip-what-does-not-matter`, `craft-one-line`; Längenregeln (`*-max`, `*-length`); Spec-Einträge `voice`, `bullets`, `stat-priority`, `link-basics`; Stilführer `maxroll-struktur-und-kuerze.md` |
| Layout und Bedienung | `layout-checklist.md` (nur Entwicklung, nicht im Lauf) |

Die Problemart steht im G8-Befund vor der Meldung, z. B.
`mechanics (catalog-mismatch): …`. Befunde gehen wie bisher an die Aufgabe
zurück, die den Text schrieb (`Finding.returnTo`).

## Nutzung

- **Claude Code:** Agent `guide-critic` (`.claude/agents/guide-critic.md`),
  Methode in Skill `guide-critique`. Im Forge-Lauf: sobald `forge_next` eine
  `S10.critic`- oder `S10.quality-*`-Aufgabe liefert, den Agenten mit der
  `runId` starten; er holt und gibt die Aufgaben selbst ab.
- **Claude Desktop / andere Clients (später Gemini):** dieselben Aufgaben
  kommen über `forge.next` mit Rubrik, Beispielen und Prompt; ein Client ohne
  Unteragenten beantwortet sie in einem frischen Gespräch.
- **Offline:** `node tools/guide-critic.mjs measure|tasks|check|eval-tasks|score`
  (Hilfe: Kopf der Datei).

## Eval-Set

`evals/critic/cases/*.json`: erfundene Abschnittsausschnitte mit Platzhaltern
(`<MainSkill>`), keine Spielfakten. `quality`-Fälle erwarten je Frage
erfüllt/nicht erfüllt, `critic`-Fälle die Problemarten (leer = sauber).
Katalogfragen (`mechanics-catalog`, `catalog-mismatch`) sind nicht im Set, weil
sie einen Katalog brauchen; sie werden an echten Guides mit Daten-Release
geprüft. Offline bekommt der Critic statt `catalog_get` nur `entityNames` aus
der GuideView, das ist die einzige Abweichung vom Kontext im Lauf. Die Aufgabendateien
(`eval-tasks`) tragen neutrale IDs, `score` ordnet sie zurück. Läufe liegen in
`evals/critic/runs/`; Tests prüfen nur das Format, nie ein Modell.

Nach jeder Änderung an Rubrik, Beispielen oder S10-Prompts: Eval-Lauf mit
frischem Critic, Antwortdatei ablegen, `score` muss bestehen.
