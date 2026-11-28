# Referenz-Builds

Drei fertige Guides verschiedener Archetypen (Bogen, Nahkampf, Minions) auf Daten-Release
`poe2-0.5.5.10+r15`, mit den **gespeicherten PoB-Ergebnissen**, auf die ihre Zahlen verweisen. Sie
dienen dazu, Text, Layout, Gear-Ansicht und Tree-Darstellung zu ändern und zu prüfen, ohne Server,
Path of Building oder einen neuen Lauf. Nichts wird hier gerechnet: die Zahlen sind PoB-Messungen
von damals, mit PoB-Version und Calc-Profil im Ergebnis.

| Name | Guide | Inhalt |
|---|---|---|
| `lightning-arrow` | Ranger, Lightning Arrow | Lauf mit Recherche (28.11.) |
| `boneshatter` | Warrior, Boneshatter | Beispiel-Guide |
| `skeletal-storm` | Witch, Skeletal Storm Mage | Minion-Build |

- `<name>.view.json`: die Antwort von `GET /api/guides/:id/view` (`GuideView`), also alles, was das
  Guide-Fenster braucht (Namen, Item-Karten, Ergebnisse).
- `tree.json`: der Passive Tree des Release (`GET /api/tree`).
- `manifest.json`: Name, Guide-ID, Release und PoB-Version je Build.

Quellen: `boneshatter` aus `examples/guides/boneshatter.json`; `lightning-arrow` und `skeletal-storm` aus den im Projektordner gesicherten Views (`guides/56d6ec42-lightning-arrow-research.view.json`, `recordings/minion-r15-4218bd6e.view.json`), die der lokale Server beantwortet hat. Zum Neuerzeugen eigener Guides: Guide-Datei über „Save as guide file“ exportieren.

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
