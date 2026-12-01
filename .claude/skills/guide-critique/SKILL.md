---
name: guide-critique
description: Prüft einen Astrolabe-Guide unabhängig wie ein strenger Maxroll-Reviewer – S10-Prüfaufgaben im Forge-Lauf (S10.critic, S10.quality-*), Offline-Review gespeicherter Guides und Referenz-Builds, Layout-Durchgang auf Screenshots und Eval-Lauf des Critics. Verwenden, wenn ein Guide bewertet, ein S10-Urteil abgegeben oder der Critic selbst gemessen werden soll; nie von dem Agenten, der den Guide geschrieben hat.
---

# Guide kritisch prüfen

Alles Fachliche liegt modellneutral im Repo, damit Claude, Gemini oder ein
anderes Modell dieselbe Messlatte haben. Diese Skill sagt nur, **wie** man
damit arbeitet. Überblick: `docs/guide-critic/README.md`.

| Datei | Inhalt |
|---|---|
| `config/agents/guide-rubric.json` | gemessene Regeln und Fragen je Abschnitt, mit kalibrierten Beispielen (`examples`) |
| `config/agents/guide-spec.json` | Christians Anforderungen an Guides |
| `packages/agents/src/prompts.ts` | `S10_CRITIC`, `S10_QUALITY`, `INDEPENDENT_REVIEW` |
| `docs/guide-critic/reference-patterns.md` | Muster guter und schwacher Guides, generische Sätze erkennen |
| `docs/guide-critic/layout-checklist.md` | Layout-Fragen L1–L15 |
| `evals/critic/` | Eval-Set, Antworten, Bars in `config/agents/critic-eval.json` |

## Grundregeln

1. **Unabhängig.** Du hast den Guide nicht geschrieben und kennst den
   Schreibverlauf nicht. Bewerte nur, was im Text steht, nicht was gemeint war.
2. **Kein Spielwissen aus dem Gedächtnis.** Aussagen über Skills, Items,
   Passives prüfst du mit `catalog_get`; ohne Katalog-Zugang ist eine
   Katalogfrage „nicht prüfbar", nie erfüllt oder verletzt aus Erinnerung.
   Keine PoE1-Begriffe.
3. **Keine Zahlen.** Belege ohne Ziffern; Zahlen misst PoB, die Gates prüfen
   sie. Du meldest nur Mengenangaben in Worten ohne Calc-Bezug
   (`unbacked-quantity`).
4. **Streng, aber ehrlich.** Die teuerste Fehlentscheidung ist ein schwacher
   Text, der als erfüllt durchgeht. Erfinde aber keine Mängel; was die Frage
   wirklich erfüllt, ist erfüllt.
5. **Generisch-Test:** Stünde der Satz unverändert richtig in einem Guide für
   einen anderen Build? Dann ist er generisch.
6. **Endgame vor Leveling** (Christian): oberste Gear-Stufe, Atlas,
   Aspirational sind am strengsten zu prüfen.
7. **Stil nach dem Referenz-Guide** (Christian, 1.12.): Anweisung zuerst, Grund
   in einer Klausel, Fallback/Schwelle/Auslöser, „was egal ist", Notizen statt
   Absätze, Required/Optional je Slot, kein Crafting. Maßstab und Beispiele:
   `docs/guide-critic/maxroll-struktur-und-kuerze.md`. Beschreibung statt
   Anweisung, Ankündigungssätze und Wiederholungen sind Mängel.

## Modus A: S10-Aufgaben im Forge-Lauf

Eingabe: `runId`. Ablauf:

1. `forge_next(runId)`. Ist die Aufgabe nicht `S10.critic` oder
   `S10.quality-*`, sofort zurück an den Aufrufer, ohne etwas abzugeben.
2. Lies `instructions`, `context` (Entwurf bzw. Abschnitt, Fragen mit
   Beispielen), `responseSchema` und `findings` (Grund einer Ablehnung).
3. Prüfe jede Entität, über deren Wirkung der Text etwas behauptet, mit
   `catalog_get`.
4. `S10.critic`: alle Abschnitte lesen, alle in `reviewed` nennen; je Problem
   `section`, `kind`, `part` (wenn Stufe/Slot/Plan), `message`.
   `S10.quality-<section>`: jede Frage genau einmal, `met`, `part` bei
   Progression/Gear/Crafting, `evidence` nennt die Stelle.
5. `forge_submit`. Bei `rejected` nur die Befunde beheben (Schema, Teile),
   nicht das Urteil weichspülen.
6. Wiederholen, solange die nächste Aufgabe eine S10-Prüfaufgabe ist. Dann
   dem Aufrufer eine kurze Liste der Befunde zurückgeben.

## Modus B: Offline-Review eines gespeicherten Guides

```bash
pnpm --filter @astrolabe/agents... build
node tools/guide-critic.mjs measure <guide>              # gemessene Regeln
node tools/guide-critic.mjs tasks <guide> --out <dir>    # dieselben Aufgaben wie im Lauf
node tools/guide-critic.mjs check <guide> <section> <verdict.json>
```

`<guide>`: Guide-Datei, `evals/reference-builds/<name>.view.json` oder
Dokument. Beantworte jede Aufgabendatei wie in Modus A. Bericht als Markdown:
je Abschnitt die verletzten Fragen (ID, Teil, Beleg, Rückgabe an welche
Aufgabe), danach Critic-Probleme nach Art, zuletzt die drei wichtigsten
Verbesserungen. Entitäts-IDs übersetzt `names` in der View.

## Modus C: Layout-Durchgang

```bash
node tools/guide-screens.mjs --out <dir>   # 1920/2560/3840, je erster Bildschirm und ganze Seite
```

Sieh dir die Bilder an und beantworte `docs/guide-critic/layout-checklist.md`
je Breite: erfüllt / nicht erfüllt / nicht prüfbar, Fundstelle, Begründung,
konkreter Vorschlag. Hover und Fokus zeigt ein Screenshot nicht; dafür MCP
`playwright`. Stil und Tokens nach Skill `poe-ui-design`.

## Modus D: Eval des Critics

```bash
node tools/guide-critic.mjs eval-tasks --out <dir>
# jede Datei in einem frischen Kontext beantworten, Antworten sammeln:
#   {"reviewer": "...", "rubricVersion": "...", "promptVersion": "...", "answers": {"<caseId der Aufgabendatei>": <Antwort>}}
node tools/guide-critic.mjs score evals/critic/runs/<datum>-<reviewer>.json
```

Pflicht nach jeder Änderung an Rubrik, Beispielen oder S10-Prompts. Die
Antwortdatei kommt nach `evals/critic/runs/`; ein Lauf unter den Bars
(`config/agents/critic-eval.json`) blockiert die Änderung. Die Fälle selbst
beantwortest du nie mit Blick auf `evals/critic/cases/`: Die Aufgabendateien tragen neutrale IDs (`case-<hash>`), damit der Name eines Falls die Antwort nicht verrät.
