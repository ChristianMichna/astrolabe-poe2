# @astrolabe/release-sync

Holt neue Daten-Releases (F-01) von GitHub Releases in den Ordner `releasesDir` der App, aus dem
`guide_revalidate` (F-19) und der Katalog-Start lesen. Kein Electron; die Desktop-Hülle ruft es auf.

- `listRemoteReleases`: Releases des Repos (`data-poe2-<Version>-r<n>`, Asset `catalog-….tar.gz` + `.sha256`),
  neueste zuerst. Entwürfe, fremde Tags und Downloads von anderen Adressen als `github.com/<repo>/releases/download/`
  werden übersprungen. Schlägt die Anfrage fehl, ist das ein Fehler, nie eine leere Liste.
- `pickNewRelease`: das neueste Release, das neuer ist als alles Installierte; Pre-Releases nur mit `includePrereleases`.
- `installRelease`: Download mit Größengrenze, SHA-256 gegen die veröffentlichte Prüfsumme, Entpacken nur von
  Dateien und Ordnern (keine Links), Manifest gegen den Vertrag, Release-ID sowie Shard- und Index-Hashes (`indexes`, z. B. Mechanik-Index) prüfen, dann ein
  atomares `rename` nach `<releasesDir>/<Release-ID>`. Ein installiertes Release wird nie überschrieben;
  bei einem Fehler bleibt nichts zurück.
- `installedReleaseIds`, `removeLeftovers`: Bestand lesen und Reste unterbrochener Installationen entfernen.
- `fetchPatchNotice`: liest den Patch-Hinweis (`GamePatchNotice`, contracts 0.33.0), den der stündliche
  Patch-Watcher als Asset eines festen Pre-Releases veröffentlicht (Tag und Dateiname aus der Konfig). Nur ein
  fehlendes Release ergibt `none`; fehlendes Asset, fremde Adresse, Größe, JSON und Vertrag sind Fehler.
- `patchVerdictOf`: reiner Vergleich von Hinweis und Daten-Release der App: `current`, `behind` (Grund
  `awaiting-pob`, `awaiting-data-release`, `available` oder `restart`) oder `stale`, wenn der Hinweis älter als
  `maxAgeMs` ist (Watcher womöglich gestoppt). Spielversionen werden je Zahl verglichen.

Grenzen (`maxDownloadBytes`, `maxUnpackedBytes`), Repo und User-Agent kommen vom Aufrufer (Konfig), nicht aus dem Code (Ausnahme: der Standard für `maxPages`, siehe unten).
Der Netzzugriff wird als `fetch` übergeben, damit Tests ohne Netz laufen.

Sicherheit: Downloads nur von `https://github.com/<repo>/releases/download/…`, Weiterleitungen nur auf https und
Hosts aus der Konfiguration (`allowedRedirectHosts`). Die Prüfsumme kommt aus derselben Quelle wie das Archiv und
schützt deshalb vor beschädigten, nicht vor manipulierten Downloads; eine Signatur wäre ein eigenes Ticket.
Beim Entpacken zählen `maxUnpackedBytes`, `maxEntries` und `maxDecompressionRatio` schon vor dem Schreiben.
`removeLeftovers(dir, minAgeMs)` löscht nur Reste, die älter sind als `minAgeMs`. Die Release-Liste liest Seite für Seite
(je 100 Einträge) bis zu einer kurzen Seite, höchstens `maxPages` (Standard `MAX_RELEASE_PAGES` = 10). App- und
Daten-Releases teilen sich die Liste, und die Patch-Prüfung älterer Guides braucht auch ältere Daten-Releases (F-19).
Ein Release, das während des Blätterns auf zwei Seiten rutscht, steht nur einmal in der Liste; eine fehlgeschlagene
Seite ist ein Fehler mit Seitenangabe. Timeout (`signal`) und das Abruf-Budget von GitHub gelten für alle Seiten
zusammen. `maxPages` ist die einzige Grenze mit Standardwert im Code; die Desktop-App setzt sie aus
`config/desktop/desktop.json`.
`removeLeftovers` richtet sich nach dem Änderungszeitpunkt des Ordners; `minAgeMs` sollte deshalb deutlich länger sein
als die längste Installation (Stunden). `allowedRedirectHosts` wird für jede Antwort geprüft, `github.com` gehört also
in die Liste; das übergebene `fetch` muss `response.url` setzen (Node-`fetch` und Electron-`net.fetch` tun das).
