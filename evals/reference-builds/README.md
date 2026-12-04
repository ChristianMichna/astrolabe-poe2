# Referenz-Builds

Vier fertige Guides verschiedener Archetypen (Bogen, Nahkampf, Minions, Zauber) auf Daten-Release
`poe2-0.5.5.10+r15`, mit den **gespeicherten PoB-Ergebnissen**, auf die ihre Zahlen verweisen. Sie
dienen dazu, Text, Layout, Gear-Ansicht und Tree-Darstellung zu ändern und zu prüfen, ohne Server,
Path of Building oder einen neuen Lauf. Nichts wird hier gerechnet: die Zahlen sind PoB-Messungen
von damals, mit PoB-Version und Calc-Profil im Ergebnis.

| Name | Guide | Inhalt |
|---|---|---|
| `lightning-arrow` | Ranger, Lightning Arrow | Lauf mit Recherche (28.11.) |
| `boneshatter` | Warrior, Boneshatter | Beispiel-Guide |
| `skeletal-storm` | Lich, Skeletal Storm Mage | Minion-Build, Lauf mit Critic und Qualitätsprüfung (30.11.) |
| `ice-nova` | Stormweaver, Ice Nova | Zauber-Build, Lauf mit Critic und Qualitätsprüfung (30.11.) |

- `<name>.view.json`: die Antwort von `GET /api/guides/:id/view` (`GuideView`), also alles, was das
  Guide-Fenster braucht (Namen, Item-Karten, Ergebnisse).
- `tree.json`: der Passive Tree des Release (`GET /api/tree`).
- `manifest.json`: Name, Guide-ID, Release und PoB-Version je Build.

Quellen: `boneshatter` aus `examples/guides/boneshatter.json`; `lightning-arrow` aus der im Projektordner gesicherten View (`guides/56d6ec42-lightning-arrow-research.view.json`); `skeletal-storm` und `ice-nova` aus den Guide-Dateien der Läufe vom 30.11. (`guides/r15-final/`). Der erste, dünne Skeletal-Storm-Guide liegt als `evals/guides/fixtures/thin-guide.view.json` beim Benchmark, der an ihm prüft, dass ein dünner Guide schlecht abschneidet. Zum Neuerzeugen eigener Guides: Guide-Datei über „Save as guide file“ exportieren.

## Nutzen

```bash
pnpm --filter @astrolabe/web dev:reference         # Guide-Fenster mit Hot Reload auf diesen Daten
REFERENCE_SHOTS=/tmp/shots pnpm --filter @astrolabe/web e2e reference-builds   # Screenshots je Build
pnpm --filter @astrolabe/web test                  # prüft die Dateien (Vertrag, Ergebnisse vollständig)
```

Der Playwright-Test hat bewusst keine Pixel-Baseline; er schlägt nur fehl, wenn eine Seite kaputt geht.

## Neu erzeugen (Daten-Release oder PoB-Version geändert)

Die Dateien gelten nur für ihr Release. Nach einem neuen Release (oder wenn sich Guide-Format oder
Katalogtexte ändern) die Guides neu erzeugen lassen (Lauf oder `guide.revalidate`), dann:

```bash
pnpm build
node tools/make-reference-builds.mjs --catalog <entpackter Katalog des Release> \
  --out evals/reference-builds name=<guide-datei-oder-view.json> …
```

Eingabe ist eine Guide-Datei (`GuideFile`) oder eine `GuideView`; die gespeicherten Ergebnisse werden
unverändert übernommen, nur Namen, Item-Karten und Tree kommen aus dem Katalog. Item- und
Tree-Bilder gehören nicht dazu (das Fenster zeigt dann seine eigenen Symbole).

Die Referenzen sind vor `guide-spec-10` (4.12.2026) entstanden und enthalten noch
`source`-Segmente im Text. Seitdem zitiert der Guide-Text die Recherche nicht mehr; die Seiten stehen
unter „Further reading“. Zitate in diesen Referenzen sind kein Vorbild für neue Guides.
