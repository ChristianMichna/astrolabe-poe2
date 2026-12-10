# @astrolabe/agents

Die Planungsstufen von Astrolabe als kleine, einzeln geprüfte Aufgaben
(keine Single-Shot-Prompts). Jede Stufe liefert eine `TaskSpec`: Anweisung,
Kontext, Antwortschema, erlaubte Werkzeuge und Prüfungen. Die Schleife
(`forge_attach/next/submit`) läuft in `apps/server`.

## Stand

| Stufe | Inhalt | Status |
|---|---|---|
| S0 | Hauptskill aus der Idee bestimmen (nur ohne `mainSkillId`) | fertig |
| S1 | Skill-Profil: `profileBase` rechnet der Server aus dem Katalog, `profileTask` ergänzt die KI | fertig |
| S2 | Archetyp-Kandidaten, eine Aufgabe je Kandidat | fertig |
| S3 | Skelett-Build je Kandidat, Baum per Optimierer, Messung mit PoB; läuft als Hintergrund-Job (`PlanStep` `job`) über den `SkeletonPort`; ohne PoB-Engine endet der Lauf mit `skeleton_unavailable` | fertig, im Server mit `--calc pob` verdrahtet |
| S4 | Der Spieler wählt einen Kandidaten in der App (`chooseVariant`); bis dahin `wait_user`, nie automatisch; die Wahl wird als `S4.selection` festgehalten | fertig |
| S5.research | Plan-Recherche (`s5-research.ts`, seit 5.12.2026 nach dem Maxroll-Vergleich des Boneshatter-Guides): nach der Variantenwahl und vor den Gems liest Claude mit eigenen Web-Werkzeugen, wie Spieler diese Variante aufbauen (Skills und ihre Rollen, Supports je Skill, bewusst niedrige Gems, nötige oder verbotene Passives, Leveling-Skills, Gear-Mods), und macht daraus `PlanRequirement`s (`useSkill`, `linkSupport`, `avoidGem`, `keepGemLow`, `requireNode`, `avoidNode`, `levelingSkill`, `gearMod`), jede auf Findings derselben Antwort gestützt. Geprüft: Anzahl Findings (`s5.research.findings`), erlaubte Hosts (aus `research.json`), Mindestzahl Anforderungen (`s5.research.minRequirements`), Form je Art (Support auf Skill, Knoten nur im Hauptbaum), keine Anforderung auf Ausgeschlossenes. Nur wenn die Recherche in `research.json` an ist und `s5.research` gesetzt ist. Die Findings stehen danach mit im Guide (Further reading) und im Kontext der Abschnitte ihrer Sektion. | gebaut |
| S5 | Zielbuild: Gem-Setup (Claude, mit PoB geprüft), Endgame-Tree (PoB-Optimierer als Job), `TargetBuild`. Level und Passivpunkte kommen aus dem Daten-Release (`maxCharacterLevel`, `passivePoints`; Hauptbaum plus Waffensatz-Punkte), fehlen sie, endet der Lauf mit `release_facts_missing`. Calc-Profile und Ziel stehen im Block `s5` von `config/agents/stages.json`; fehlt er, endet der Lauf mit `s5_not_configured`. Ascendancy-Punkte fehlen noch. Mit `s5.supportCheck` misst der Check jeden Support einmal ohne ihn (`support-contribution.ts`); ändert ein Support eines Skills mit einer Rolle aus `roles` keine der konfigurierten PoB-Stats (`metrics`) um mehr als `minRelativeChange` in irgendeinem Profil, geht das Setup mit `support_no_effect` zurück. Supports gibt es in Stufen (eigene Katalog-Einträge, Namen enden auf eine römische Ziffer); mit `s5.supportCheck.tiers` (`namePattern`, `minRelativeChange`) wird das Setup zusätzlich je Support mit jeder anderen Stufe gemessen (`betterTierFindings`), und eine Stufe, die in jedem Profil eine Stat um mehr als `tiers.minRelativeChange` anhebt und keine um so viel senkt, schickt das Setup mit `support_tier_better` zurück (Auslöser: Boneshatter 4.12., Stufe I statt III, Wahl ohne Messung). Eine schlechtere Stufe zählt nicht; eine Stufe, die schon im Setup steckt oder die der Charakter nicht tragen kann, wird nicht geprüft; schlägt die Messung einer Stufe fehl, steht die Warnung `support_tier_unmeasured` mit Grund da. Ohne `tiers` keine Stufenprüfung. Attribute und Mana der Stufe misst der Check nicht (leerer Baum, kein Gear). Ein gescheiterter Vergleich oder ein Profil, in dem PoB keine der Stats liefert, zählt nie als „keine Änderung“, sondern ergibt die Warnung `support_unmeasured` mit Grund. Gemessen wird wie das Setup selbst auf leerem Baum ohne Gear (bewusst: billig und früh); ein Support, der nur mit Baum oder Gear wirkt, kann hier fälschlich zurückkommen, dann zeigt S9.supports die Messung mit Gear. Seit 5.12.2026: Setups mit einer Rolle aus `supportCheck.measureAsMain` (Standard `secondary`) werden mit `mainSkill` = ihrem Schlüssel gemessen, also an ihrem eigenen Schaden (vorher wirkten Supports eines Boss-Skills am Hauptskill „tot“ und flogen raus). Ein `secondary`-Setup muss als Hauptskill in einem Profil Schaden zeigen (`s5.roles.damageMetrics`), sonst `secondary_no_damage`. `s5.roles.required` nennt die Rollen, die die Leiste mit eigenem Setup abdeckt; eine fehlende steht in `roleGaps` mit gemessenem Grund (calc-Segment), sonst `role_missing`/`role_gap_unmeasured`. Jede Anforderung der Plan-Recherche für S5 wird in `requirements` beantwortet: `met` prüft der Check (`useSkill`, `linkSupport` auch mit anderer Stufe des Supports, `avoidGem`, `keepGemLow`: Gem unter seinem höchsten nutzbaren Level, das Level-Gate lässt es dann zu), `requireNode`/`avoidNode` gehen als Vorgaben in die Baumsuche; `declined` braucht ein calc-Segment (`requirement_decline_unmeasured`), Unbeantwortetes geht mit `requirement_unanswered` zurück. | gebaut |
| S6 | Progression: verschachtelte Tree-Stufen aus dem Ziel-Tree (PoB-Optimierer als Job), Texte je Stufe (Claude), `ProgressionPlan`. Die Stufentabelle (Akt-Bänder, Passivpunkte) wird aus dem Daten-Release abgeleitet (Annahme: Charakter-Level ≈ Gebietslevel am Aktende, siehe `s6-table.ts`); eine Liste `stages` im Block `s6` überschreibt sie. Calc-Profile und Ziel stehen im Block `s6` von `config/agents/stages.json`; fehlt er, endet der Lauf mit `s6_not_configured`, fehlen Release-Werte mit `release_facts_missing`. Respecs: nur mit `s6.respec` (Gewinnschwelle je Stufenart, Kampagne strenger, plus Obergrenzen; Standardconfig `maxRespecs: 2`, höchstens einer je Stufengrenze, Vorgabe Christian 30.11.2026: ein Respec nur bei großem, von PoB gemessenem Gewinn, nie für Kleinigkeiten). G6 verlangt keine Kosten mehr. Konnte PoB die Respec-Prüfung einer Stufe nicht berechnen, trägt die Stufe den Grund in `respecSkipped` (gespeichertes `S6.stages`-Ergebnis und `ProgressionPlan`), damit Guide und Export es zeigen. Ein gemessener, von der Regel abgelehnter Respec (`respecDeclined`, contracts 0.40.0: Gründe, Metrik, zurückgegebene Knoten, PoB-Messung der Neuwahl, Gewinn als `derived`) wird ebenso bis in den `ProgressionPlan` durchgereicht; beide Felder stehen auch im Kontext von `S6.notes` und `S9.stage-…`, damit Claude erklären kann, warum die Stufe verschachtelt bleibt. Der Optimierer erzeugt `respecDeclined` noch nicht. Ascendancy-Punkte je Stufe (Entscheidung Christian 4.12.2026, Trials): Das Release kennt nur die Gesamtzahl (`passivePoints.ascendancy`), nicht, wann Punkte freigeschaltet werden. `s6.ascendancyUnlocks` (Config, Produktverantwortlicher, nicht aus Spieldaten; Quellen und Vorbehalt im Kommentar von `config/agents/stages.json`) nennt je Stufe die kumulierten Punkte am Stufenende (Standard: Akt 2 → 2, Akt 3 → 4, der Rest in der Endgame-Stufe). `optimizeProgression` ordnet die Ascendancy-Knoten des Zielbuilds so, dass PoB sie einzeln vergeben kann (`TreeGraph.allocationOrder`), gibt jeder Stufe die ersten Knoten bis zu ihren Punkten (jede Stufe erweitert die vorige) und misst die Stufe mit ihnen; die Stufe auf Zielniveau trägt alle. Ohne Liste gehören alle Knoten nur der Zielniveau-Stufe. `S6.notes` und `S9.stage-*` bekommen `newAscendancyNodes` (Knoten, die die Stufe zur Vorstufe hinzufügt), die Guide-Spec `ascendancy-trials` verlangt, dass der Text den Trial der Stufe mit Knoten und Reihenfolge nennt. Leveling-Skills und Gem-Wechsel je Stufe plant `S6.gems` (siehe dort) | gebaut |
| S6.gems | Skill-Leiste je Kampagnenstufe (`s6-gems.ts`, seit 5.12.2026 nach dem Maxroll-Vergleich): vor `S6.stages` plant Claude für jede Kampagnenstufe die Gems am Stufenende (Leveling-Skills, Supports wachsen je Akt); die Endgame-Stufen spielen die S5-Leiste. Claude nennt nur Gems, die Stufe setzt die Level (Ziel-Gems mit dem Ziel-Level als Obergrenze, andere mit `maxGemLevel`, dann skaliert `optimizeProgression` auf das Charakter-Level). Geprüft: Stufen in Tabellenreihenfolge, genau ein Hauptskill (das Ziel-Hauptgem, sobald nutzbar), Gems am Stufenende nutzbar, Supports je Skill höchstens `s6.gems.maxSupports[Stufe]` (Planungswert des Produktverantwortlichen, Quelle im Kommentar von `config/agents/stages.json`), Skill/Support nicht vertauscht, ein Ziel-Key behält sein Gem, ein Setup der Ziel-Leiste bleibt ab seinem ersten Auftreten mit mindestens seinen Supports (G6), `levelingSkill`-Anforderungen der Plan-Recherche beantwortet und erfüllt, Gem-Tiers erst ab ihrem Level (seit 6.12.2026, Boneshatter-Plan hatte Brutality III in Akt 1; Config `s6.gems.tiers`): ein Support mit `gemTier` N gilt erst ab dem Drop-Level der N-ten Basis von `supportBaseItemClass`, nach Drop-Level sortiert (die Level stehen im Katalog, die Config nennt nur die Klasse; Befund `support_tier_unavailable`, ohne Basis für das Tier `support_tier_unknown`; hat ein Support des Katalogs ein Tier und nennt die Klasse keine Basis, fehlt einer das Drop-Level, teilen sich zwei Basen ein Drop-Level oder gibt es weniger Basen als das höchste Support-Tier, blockiert der Lauf mit `stage_gems_invalid`, statt die Tiers still zu verschieben; ohne Tiers im Katalog wird nichts geprüft; das Drop-Level ist ein Gebietslevel, die Stufentabelle setzt es dem Charakterlevel gleich; der Aufgabenkontext zeigt `supportTierLevels`). Mit `skillGemsFromTierLevel` gilt ein Skill-Gem mit `gemTier` N erst, wenn die Anforderung seiner Gem-Stufe N passt (Befund `skill_tier_unavailable`, auch wenn die Gem-Stufe N im Katalog fehlt; dieselbe Schranke gilt für „Ziel-Hauptskill, sobald nutzbar“, damit kein unlösbarer Widerspruch entsteht; Annahme aus den Daten: die Uncut Skill/Spirit Gems heißen nach ihrer Stufe, welche Gems aus welchen Uncuts kommen, sagt der Katalog nicht, deshalb die Anforderung der Gem-Stufe statt eines Drop-Levels, die je nach Stufe eins darunter liegen kann). Ein Skill nur für die Kampagne darf die Leiste wieder verlassen; G6 in S10 erlaubt das ebenfalls und schickt Kontinuitätsbefunde mit `S6.gems` an diese Aufgabe. Bekannt: Die Baumsuche der Stufen rechnet noch mit der Ziel-Leiste, gemessen wird jede Stufe mit ihrer eigenen. Ohne `s6.gems` spielt jede Stufe die Ziel-Leiste. | gebaut |
| S7 | Gear je Budget-Stufe: Item-Wahl je Slot (Claude, Katalog-ID und PoB geprüft; `gearMod`-Anforderungen der Plan-Recherche (etwa Block oder Leech) sieht jede Stufe, die letzte Stufe des Laufs beantwortet sie (`GearChoice.requirements`): erfüllt heißt, ein Ziel-Item trägt den Mod oder einen derselben Mod-Gruppe (gecraftet oder Unique-Zeile mit Mod-Id), sonst Ablehnung mit Messung; die Seltenheit eines gecrafteten Items muss eine Id aus `DataRelease.rarities` sein, sonst `unknown_rarity` (G1) mit den gültigen Ids; ohne `DataRelease.rarities` bleibt die Prüfung offen und meldet die Warnung `rarity_unchecked`). Eine Stufe, die jeden Slot der vorigen Stufe unverändert wiederholt, wird mit `tier_unchanged` zurückgegeben (eine höhere Budget-Stufe muss mindestens einen Slot verbessern). Danach ein Job `S7.plan`: Preise der Uniques aus der Economy (ohne Quote oder Dienst `unkalibriert`, bei Abruffehler `failed`, gecraftete Rares erst in S8), Upgrade-Reihenfolge nach PoB-Gewinn je Preis (Gewicht je Stat im Block `s7.objective`). Dazu je Stufe „was als Nächstes verbessern“ (`GearPlan.tiers[].nextUpgrades`, contracts 0.37.0, `s7-next-upgrades.ts`): Kandidaten sind die Items der nächsthöheren Stufe, die sich vom Slot dieser Stufe unterscheiden (keine erfundenen Mods). Ein Slot und die Slots, die laut Release von ihm abhängen (`dependsOnSlot`, etwa Waffe und Off-Hand), sind ein Kandidat (`candidate.with`, ohne Item = Slot bleibt leer); leert die nächste Stufe den Hauptslot, steht der Kandidat ohne eigenes Item und mit allen geänderten abhängigen Slots in `with` als `uncalibrated` mit Grund da (auch wenn kein abhängiger Slot ein Item bekommt), nie still weggelassen. `ItemPowerPort` (`calc.itemPower`) sortiert Kandidaten mit einem Slot vor; Kandidaten mit abhängigen Slots kann `calc.itemPower` nicht rechnen, sie werden immer voll gemessen und belegen Plätze von `s7.nextUpgrades.maxEntries`, den Rest füllt die Vorsortierung. Die Vollrechnung macht `CalcPort.calculate` (nur diese calcIds haben ein gespeichertes Ergebnis und stehen in den Quellen); vorsortierte, aber nicht gemessene Kandidaten zählt `notMeasured`. Scheitert die Vorsortierung eines Kandidaten (Fehler von PoB oder des Ports), wird er nicht voll gemessen, sondern steht als `failed` (`item_power_failed` bzw. der Fehler von PoB) in der Liste. Deltas und gewichteter Gewinn sind `derived` aus beiden PoB-Rechnungen, die Gewichte je Stufe kommen aus `s7.nextUpgrades.tiers`; der Preis mehrerer Items ist ihre Summe (`gear.upgrade-price-sum`, nur bei gleicher Währung, sonst `uncalibrated`). Gewinn pro Preis nur bei positivem gemessenem Gewinn und positivem Preis, der `minPriceAmount` (Betrag in der Währung des Preises) und `minConfidence` (Marktquellen) erfüllt, sonst `uncalibrated` mit Grund. Dieselben Grenzen gelten für `upgradeOrder` (`priceObjection`): Ein Preis unter `minPriceAmount` oder mit Marktquelle unter `minConfidence` gibt dort keinen Gewinn pro Preis, sondern `uncalibrated` mit Grund, und der Slot rückt hinter die Einträge mit Gewinn pro Preis (der Preis im Slot bleibt gemessen stehen); ohne Block `s7.nextUpgrades` gilt dort nur „positiver Preis“. Reihenfolge: Upgrades mit Gewinn pro Preis, dann Upgrades ohne nutzbaren Preis, dann Kandidaten mit Gewinn ≤ 0 (`notAnUpgrade`), dann nicht messbare und gescheiterte. Ohne nächsthöhere Stufe, Konfiguration, Gewichte, Port oder Kandidaten ist die Liste `unavailable` mit Grund. Slots, ihre erlaubten Item-Klassen und die Pflicht-Slots kommen aus `DataRelease.itemSlots` (ohne sie: `release_facts_missing`, eine Config-Liste `slots` wählt Slots des Release aus; ohne Release-Slots gilt sie ohne Klassenprüfung, unbekannte Ids sind ein Fehler). Der Block `s7` in `config/agents/stages.json` hält Budget-Stufen und Calc-Profile; ohne ihn endet der Lauf mit `s7_not_configured` `s7.extraCalcProfiles.endgame` (F-08, Christian 29.11.2026: `["uber"]`) misst nur die letzte Gear-Stufe des Laufs, also den Endgame-Build mit Gear, zusätzlich mit diesen Profilen und legt sie in `GearPlan.tiers[].calcs` ab; die übrigen Stufen und die Upgrade-Rangfolge bleiben bei `objective.calcProfile`. Die Werte sind nur zur Information: Eine fehlgeschlagene, fehlende oder abgestürzte Rechnung wird als `failed` mit Code (`pob_error` usw., `calc_missing`, `calc_error`) gespeichert und lässt `S7.plan` nicht scheitern. Fortschrittsstufen (S6) und Zielbuild (S5) rechnen kein `uber`, weil sie ohne Gear gemessen werden. | teilweise |
| S8 | Crafting: je gecraftetem Rare jeder Gear-Stufe eine Strategie (Task `S8.craft-<Stufe>-<Slot>`, `CraftingPlan.tier`) (Claude, vom Simulator sofort geprüft; `startRarity` muss eine Id aus `DataRelease.rarities` sein, sonst `unknown_rarity`, sonst käme der Simulator nur zu „unkalibriert“; ohne Release-Seltenheiten die Warnung `rarity_unchecked`). Danach ein Job `S8.plan`: erneute Simulation mit Preisen; Startpreis nur für eine Basis ohne Mods, Versuche je Schritt `unkalibriert` (der Simulator liefert sie nur für die ganze Strategie); Erfolgschance und erwartete Versuche der ganzen Strategie stehen seit contracts 0.30.0 als `successChance`/`expectedAttempts` im `CraftingPlan`, unverändert aus dem Simulator (auch `unkalibriert`/`failed`) | teilweise |
| S9 | Autorenschaft: je Abschnitt (summary, mechanics, playstyle, atlas, variants, faq) eine Aufgabe; Zahlen nur als `calc`-Segmente auf Messungen des Ziel-Builds, Entitäten als Katalog-Referenzen. Mit dem Block `s9` in `config/agents/stages.json` folgt der Detail-Durchgang (`stages/s9-detail.ts`): je Progressionsstufe, Gear-Tier, Gear-Slot und Crafting-Plan eine eigene Aufgabe (`S9.stage-*`, `S9.tier-*`, `S9.slot-*`, `S9.craft-*`) mit eigenem Schema; Mindestmengen je Abschnitt kommen aus `s9.depth`, Gem-Wechsel einer Stufe müssen Gems der Pläne nennen. Eine Stufenaufgabe darf `tasks`, `dangers` und `rationale` der Stufe berichtigt zurückgeben (seit contracts 0.35.0, `rationale` seit 0.63.0); sie ersetzen dann die aus S6, damit Gate-Befunde zu diesen Texten über eine Rückgabe an `S9.stage-*` behebbar sind. Das `GuideDocument` wird erst nach der Validierung zusammengesetzt | teilweise |
| S10 | Validierung: setzt aus den gespeicherten Plänen und Abschnitten den Guide-Entwurf zusammen (Vertrag `GuideDocument` ohne Metadaten) und prüft G1 (alle Katalog-IDs aus Builds, Plänen, Preisen, Anfrage und Text), G2 (Rechnung je Stufe vorhanden und erfolgreich), G6 (Skill-Kontinuität zwischen Stufen; Respec-Kosten werden nicht verlangt) und G7 (Crafting-Plan je Rare jeder Gear-Stufe). Ein Gate gilt nur als bestanden, wenn alles Geprüfte geprüft wurde: Mit dem Block `s10` in `config/agents/stages.json` kommen G3 (freier Spirit und Attribute gegen die höchste Anforderung von Item oder Gem aus PoB, `s10.stats.attributes`; Kampagnenstufen werden dafür mit der Ausrüstung der ersten Gear-Stufe gemessen (nur Items, deren Basis-Level-Anforderung das Stufen-Level nicht übersteigt; ein Slot ohne tragbares Item behält das Item der Stufe selbst, z. B. die Platzhalter-Waffe; Mod-Level werden dabei nicht geprüft), Befunde gehen an `S7.gear-<erste Stufe>` (Entscheidung: alle Kampagnenstufen tragen dieselbe Ausrüstung dieser Stufe; schlägt die Messung fehl, meldet G3 `calc_failed`); Punktzahl der allokierten Passive je Stufe gegen die Stufentabelle der Release; die Gem-Level jeder Stufe gegen die Level-Anforderungen der Katalogstufen des Gems (`gem_level_requirement_unmet`, Rücksprung an S6, das die Level je Stufe setzt); G3 prüft je Stufe, dass alle allokierten Knoten über allokierte Nachbarn mit dem Startknoten der Klasse (und Ascendancy-Knoten mit dem der Ascendancy) verbunden sind, `tree_node_unconnected`, Rücksprung an S6; G3 prüft am Zielbuild (S5) dieselbe Verbindung (Rücksprung an S5) und die Ascendancy-Punkte gegen `passivePoints.ascendancy` der Release (`ascendancy_points_overspent`; der Startknoten der Ascendancy ist frei); fehlt das Feld in der Release, bleibt G3 mit `check_not_built` offen und nennt den Grund. S5 sucht die Ascendancy-Knoten mit dem Punktelimit der Release (`TargetRequest.ascendancyPoints`); nicht verteilte Punkte sind eine Warnung; `s5.unsupportedMods` (`avoid`, Standard) lässt die Suche des Hauptbaums und der Ascendancy Knoten meiden, deren Mods PoB nicht berechnet (der Server misst das Ergebnis und sucht ohne diese Knoten erneut, höchstens `s5.unsupportedMaxRounds` Runden je Suche), `accept` behält sie, dann muss `s10.acceptedUnsupportedModPatterns` sie abdecken. Die Progressionsstufen (S6) tragen seit 4.12.2026 die Ascendancy-Punkte nach `s6.ascendancyUnlocks`, siehe S6), G4 (Resistenzen am Cap über PoBs `Missing…Resist` je Stufenart, EHP-Minimum; für Endgame-Stufen misst es den Zielbuild mit der Ausrüstung der letzten Gear-Stufe, `GearPlan.tiers[].calcs`, und schickt Befunde an deren Teil `S7.gear-<Stufe>`; `s10.calcProfile` muss `s7.objective.calcProfile` entsprechen) und G5 (Schadens-Minimum) dazu; Statnamen sind PoBs eigene, die Mindestwerte stehen in `thresholds`; die Startwerte sind die Hälfte der von PoB gemessenen Werte eines Laufs auf r12 und gelten als unkalibriert (`thresholdsCalibrated: false` ergibt die Warnung `thresholds_uncalibrated` in G4 und G5), ohne Mindestwerte meldet G4/G5 `check_not_built`. Mit `s10.derived.minRatioToBest` (Entscheidung des Produktverantwortlichen 26.11.2026: automatisch) leiten G4 und G5 die Mindestwerte aus den Messwerten des Guides ab: jede Stufe muss EHP und Schaden über null haben und mindestens diesen Anteil der besten Stufe davor behalten (`ehp_below_minimum`, `dps_below_minimum`; ein langsamer Abfall über viele Stufen fällt so auf); die Stufen müssen im Level aufsteigen (`stage_level_not_ascending`, Rücksprung an S6); `thresholds` bleibt dann leer, der Bericht trägt statt „unkalibriert“ die Warnung `thresholds_relative` (es ist ein Plausibilitätstest, kein absoluter Mindestwert), und keine Zahl hängt von der Spielversion ab. G8 ist eine Critic-Aufgabe `S10.critic` (Claude liest den Entwurf und meldet Widersprüche zwischen Text und Daten; mit allen gelesenen Abschnitten und ohne blockierenden Befund besteht G8). `s10.criticBlockingKinds` nennt die Befundarten, die G8 scheitern lassen (Entscheidung des Produktverantwortlichen 29.11.2026: `contradiction`, `catalog-mismatch` und `unbacked-quantity` blockieren; `mode-or-budget` blockiert zusätzlich nach Wahl des Autors, weil es falsche Ratschläge für Modus oder Budget betrifft, offen zur Bestätigung); Befunde der übrigen Arten (`generic`, `order`) bleiben als Warnung `critic_note` ohne Rücksprung im Bericht des Guides, ein Befund ohne Art blockiert immer. Fehlt das Feld, blockiert jeder Befund. G2 prüft zusätzlich `s10.requiredCalcProfiles` je Stufe und meldet von PoB nicht berechnete Mods (`unsupported_mod`), außer sie passen auf ein Muster in `s10.acceptedUnsupportedModPatterns` (Entscheidung des Produktverantwortlichen: Mods mit Auslösebedingung „Used when …“; die Zeichenfolge verrät nicht, ob sie von einem Flask stammt). Akzeptierte Mods bleiben als Warnung im Bericht (`unsupported_mod_accepted`), der Guide muss sie als nicht von PoB berechnet kennzeichnen und keine Zahl darf auf ihnen beruhen. Beide Befunde nennen die Quelle der Zeile (Item-Slot oder Passive mit Katalognamen) aus `CalcResult.unsupportedModSources`, im selben Wortlaut wie `calc_evaluate` (`describeUnsupportedSources`, exportiert): `the item in <Slot>`, `the passive <Katalogname>`, ein Jewel im Passivbaum (Slot `Jewel <Knoten-Id>`) als `the jewel in socket <Name des Socket-Knotens>`; ein Knoten ohne Katalognamen heißt `the passive <Id> (not in the catalog)` bzw. `the item in Jewel <Id>`, nie ein geratener Name; mehrere Quellen `A, B and C`; ältere Ergebnisse ohne Quellen behalten die kurze Meldung. Ein Gate besteht, wenn kein Befund mit Schwere `error` bleibt. G6 prüft die Kontinuität der Skills zwischen Stufen (Skill, aktives Gem und Zahl der Supports bleiben; ein Skill, der nicht auf der Leiste der letzten Stufe steht, darf gehen). G7 prüft die Mindestanzahl von Stufen und Gear-Stufen (`s10.minProgressionStages`, `s10.minGearTiers`) und einen Crafting-Plan für jeden Rare jeder Gear-Stufe (Rücksprung an S8). Skill-Befunde aus G6 gehen an S5, Zähl- und Konfigurationsbefunde tragen keinen Rücksprung. Offen bleiben nicht berechnete Mods anderer Profile als `s10.calcProfile`. `S10.report` hält Entwurf und Gate-Ergebnisse (ohne Vollständigkeits-Score, der braucht die Gewichte aus `config/`) Kein Gate liest die Zusatzprofile von S7 (F-08): G4/G5 lesen nur `s10.calcProfile`, `uber` steht nicht in `s10.requiredCalcProfiles` (das Schema lässt dort nur Profile aus `s6.calcProfiles` zu) und bekommt keine Schwellen; eine fehlgeschlagene Rechnung einer Gear-Stufe in einem Profil, das kein Gate liest, meldet G2 nur als Warnung `informational_calc_failed`, sie blockiert nicht. | teilweise |
| S9.pressure | Job vor dem ersten Schreiber (`s9-pressure.ts`): liest die gespeicherten PoB-Ergebnisse jeder Progressionsstufe und Gear-Stufe im Profil `s9.pressure.calcProfile` und meldet, wo Attribute unter der Anforderung (`short`) oder höchstens `attributeTightMargin` darüber liegen (`tight`), Spirit überreserviert ist, eine Resistenz fehlt oder die Mana-Kosten pro Sekunde über der Regeneration liegen. Progressionsstufen misst S6 ohne Gear, ihre Einträge tragen `withGear: false`: Sie sagen, was der Baum allein liefert (den Rest muss Gear bringen), und lassen Resistenzen, Spirit und Mana aus, die ohne Gear nichts über den Build sagen; die Guide-Spec erklärt den Schreibern `withGear`. Jeder Punkt nennt die Calc-Id und die beiden PoB-Stats, damit der Text die Zahlen per Referenz zitiert. Fehlt die Rechnung, ist sie gescheitert oder nicht gespeichert, steht der Grund im Eintrag (`unmeasured`), nie eine leere Liste. Abschnitte bekommen den ganzen Bericht als Kontext `pressure`, Stufen- und Gear-Stufen-Aufgaben nur ihren Eintrag (gefiltert nach Key und `scope`, weil eine Stufe und eine Gear-Stufe beide `endgame` heißen können). `calcProfile` muss ein Profil sein, das S6 und S7 rechnen (Config-Prüfung). Ohne Block `s9.pressure` läuft kein Scan. | fertig |
| S9.supports | Job nach S9.pressure (`support-contribution.ts`): misst den Endgame-Build mit dem Gear der höchsten Gear-Stufe einmal komplett und einmal je Support ohne ihn, in jedem Profil von `s5.calcProfiles`. Abschnitte und Stufen-Aufgaben bekommen den Bericht als Kontext `supports` (Calc-Id mit und ohne Support, geänderte Stats), damit der Text den Beitrag jedes Supports per Referenz belegt statt aus dem Gedächtnis beschreibt. Fehlt eine Rechnung, steht der Grund im Profil (`unmeasured`); hat der Gear-Plan keine Stufe, ist der Bericht `unavailable`. Ohne `s5.supportCheck` keine Messung. | fertig |
| S10 (Rücksprung) | Nach dem Bericht schickt der Schritt `return` die früheste verursachende Stufe (Befund mit `returnTo`) zurück: ihre Ergebnisse und alle späteren fallen weg, die Befunde stehen in der neu gestellten Aufgabe. Je Stufe sind `s10.maxReturnsPerStage` Rücksprünge erlaubt, danach endet der Lauf mit `returns_exhausted`. `s10.maxCriticRounds` (Entscheidung des Produktverantwortlichen 6.12.2026: 5) begrenzt die Critic-Runden je Lauf: Die Engine zählt angenommene Antworten je Aufgabe über den ganzen Lauf (`PipelineContext.acceptedCount`, weder Rücksprung noch `redoStage` setzen den Zähler zurück). Ist `S10.critic` so oft angenommen, blockieren die Befunde des letzten Critics nicht mehr, sondern stehen als Warnung `critic_open` (mit `critic_rounds_used_up` davor) im Bericht; unerfüllte Fragen des Quality-Richters werden ebenso zu Warnungen (ohne Rücksprung). Fällt das Critic-Urteil danach weg (Rücksprung eines gemessenen Gates, `redoStage`, Kommentar), stellt die Pipeline weder Critic noch Richter neu; der Bericht sagt per `critic_rounds_used_up`, dass der Stand nicht erneut gelesen wurde. Gemessene Gates blockieren weiter. Die Critic-Aufgabe weist eine Antwort, die Abschnitte nicht nennt, sofort als Retry zurück (`section_not_reviewed`). Befunde ohne `returnTo` (z. B. `check_not_built`) beenden den Lauf mit `validation_failed` | teilweise |
| S11 | Veröffentlichung: gespeicherter `PublishedGuide` (Metadaten, Validierungsbericht, Vollständigkeitswert aus `s11`-Gewichten) | Schritt `S11.guide`; Exporte (.build, PoB-Codes, Markdown) folgen |

S3 je Kandidat (im Server, `PobSkeleton.evaluate`): Jedes Skelett bekommt zuerst
seine eigenen Ascendancy-Knoten (Suche im Graph der Ascendancy, Punkte aus
`s3.ascendancyPoints`, sonst `passivePoints.ascendancy` der Release), dann wird
der Hauptbaum auf dieser Ascendancy gesucht; beide Suchen sehen die Passives aus
den `keyEntities` des Kandidaten zuerst. So messen Kandidaten einer Klasse
(gleicher Startknoten) verschieden. Beide Suchen
meiden Knoten, deren Mods PoB nicht rechnet (`s5.unsupportedMods`). Gems starten
auf der höchsten Katalogstufe, die `s3.level` erlaubt (höchstens `maxGemLevel`),
und werden dann so weit gesenkt, bis PoB jede Attribut-Anforderung (`attributes`:
Release-Id, PoB-Summe, PoB-Anforderung) als erfüllt misst; bleibt eine Lücke, die
kein Gem verursacht, schlägt S3 sichtbar fehl. Die Platzhalter-Waffe lässt
Basen aus, deren Anforderung die Klasse laut PoB nicht erfüllt.

S5-Gem-Level: Die Prüfung von `S5.gems` verlangt je Gem die höchste Katalogstufe,
die das Ziel-Level erlaubt (höchstens `maxGemLevel`), sonst `G3`
`gem_level_not_usable_highest` bzw. `gem_level_unknown` mit der richtigen Stufe
(`gemLevelFindings`). Attribut-Anforderungen prüft S5 nicht (gemessen wird auf
leerem Baum ohne Gear); Tree und Gear erfüllen sie später, G3 prüft jede Stufe.

Stat-Sets (F-10, `stat-sets.ts`, contracts 0.72.0): PoB rechnet je Skill genau einen
Stat-Set der Haupt-Gem (etwa Pfeiltreffer oder Burst, Welle oder Schockwelle); vorher war es
immer der erste, ein Poison-Plan maß so nur den Pfeiltreffer. `S5.gems` zeigt im Kontext
`statSets` die Stat-Sets der Kandidaten-Skills (Hauptskill der Anfrage, Gems aus
`chosen.keyEntities`, Skills des S3-Skeletts, `useSkill`-Anforderungen) mit Index und Label
aus dem Katalog (`GemLevel.statSetTexts`), nur Gems mit mehr als einem Set. Claude setzt
`statSet` (1-basiert) auf das Setup für den Teil, der den Schaden des Builds macht; ohne Feld
bleibt es der erste Set, gespeicherte Läufe und Golden Builds behalten ihre Zahlen. Ein Index
über der Zahl der Sets im Katalog geht als `G3` `stat_set_unknown` mit den vorhandenen Sets
zurück; kennt das Release keine Texte, prüft nur PoB (`invalid_params`). `S6.gems` übernimmt
für ein Setup der Ziel-Leiste mit gleichem Key und Gem den `statSet` des Ziels, sofern die
Stufe keinen eigenen nennt; Kampagnen-Skills wählen ihn selbst (gleiche Prüfung, `returnTo`
`S6.gems`).

Attribut-Wahl (F-08, `attribute-choice.ts`): Die Baumsuche zählt jedes „+N to any
Attribute“-Passive als Stärke (PoBs Standard), ein Intelligenz-Build bliebe in den
Kampagnenstufen dauerhaft unter `ReqInt` (G3 `attribute_requirement_unmet`). Deshalb
setzen die Jobs `S5.tree` und `S6.stages` nach der Suche `AllocatedNode.attribute`
(contracts 0.45.0) ohne KI: PoB misst den unveränderten Zustand, jeder Knoten ohne
Wahl (größte Punktzahl zuerst) geht an das Attribut mit dem größten offenen Defizit
(`Req…` minus Summe, die Knoten ohne Wahl zuvor aus der Stärke herausgerechnet);
ist nichts mehr offen, an das mit der höchsten Anforderung; gibt es keine
Anforderung, bleibt der Knoten ohne Wahl. Danach rechnet PoB den Zustand in allen
Profilen neu, so dass Stufenrechnungen, Gates und Exporte die Wahl sehen. Spätere
Stufen behalten die Wahl der Stufe davor. In `S6.stages` läuft die Wahl über den Haken
`ProgressionRequest.finishStage` innerhalb der Progression, Stufe für Stufe, damit eine
abgelehnte Neuwahl (`respecDeclined`) aus dem Zustand mit Wahl gemessen wird und ihr
Gewinn auf die gespeicherte Rechnung der Stufe verweist. Welche Knoten Attribut-Passives sind und
wie viel sie geben, steht im Katalog (Knotenart und Statzeile, Muster in
`attributeNodes` von `config/agents/stages.json`), nie als Konstante im Code.
Gespeicherte Ergebnisse ohne Wahl bleiben gültig, ohne den Block `attributeNodes`
bleibt es beim Standard. Die Zielstufe (S5) und die Endstufe von S6 werden je für
sich gewählt; sie können sich im Einzelfall unterscheiden.

S3-Grenzen: Das Skelett trägt nur die Platzhalter-Waffe, und eine unvollständige
Optimierung wird nur geloggt.

## Minion-Builds

Ist die Hauptfertigkeit ein Gem einer Art aus `minion.skillKinds` (`config/agents/stages.json`), liegt ihr
Schaden in PoBs `Minion…`-Werten; der eigene DPS des Spielers ist dann 0. Die Werte aus `minion.statMap` ersetzen
dann `FullDPS`/`CombinedDPS` in den Zielen der Baumsuche (S3, S5, S6, im Server), im Gear-Ziel (S7) und im
Schadens-Gate G5 (`src/minion-stats.ts`). Es gibt keine Ersatzrechnung: Fehlt der Wert in PoB, schlägt die Suche
bzw. G5 sichtbar fehl. Das Tag `minion` taugt nicht als Kriterium, weil auch Fertigkeiten es tragen, die selbst Schaden machen.

## Zielbuild-Slider (F-08)

Der Spieler gewichtet im Formular, was das Zielbuild sein soll (`BuildRequest.preferences.priorities`,
Slider-ID → 0–100). Welche Slider es gibt, steht in `config/agents/priorities.json` (`stages.json`
`prioritiesFile`); jeder Slider gewichtet nur PoB-Ausgaben (Stand: `CombinedDPS`, `TotalEHP`,
`SecondMinimalMaximumHitTaken`, `EffectiveMovementSpeedMod`, die Werte, die PoB selbst für seine
Node-Power-Ansicht anbietet). `priorityWeights` (`src/priorities.ts`) macht daraus die Gewichte:
Stellung × Metrik-Gewicht, summiert und durch die höchste Stellung geteilt, also zählen nur die
Verhältnisse. Ein im Antrag fehlender Slider steht auf 0 (ein später ergänzter Slider ändert alte
Läufe nicht); ein unbekannter Slider oder ein Antrag mit Stellungen ohne Slider-Konfiguration hält
den Lauf am Start an (`invalid_priorities`). Ohne Stellungen gelten die Ziele aus `stages.json`
unverändert; die Startstellungen der Slider ergeben genau diese Gewichte (Test).

`withPriorityWeights` ersetzt die Gewichte der Baumsuche (S3, S5, S6 im Server, `PobSkeleton`) und
von S7 (Gear-Ziel und jede Liste „What to improve next"); Untergrenzen, Calc-Profile und Gates
bleiben, wie sie sind. Bei Minion-Builds übersetzt `withMinionStats` die Namen danach. Die Slider
sind nie selbst eine Zahl im Guide; die KI sieht die Stellungen nur als Wunsch im Antrag.

## Regeln

- Keine Zahlen im Text; Zahlen kommen per `calcRef`.
- Entitäten nur mit Katalog-ID (G1, vom Server geprüft). G1 in S10 (`draftEntities`) prüft dieselben Stellen wie
  die Patch-Neuprüfung (`@astrolabe/revalidate`), auch Recherche-Befunde (`/research`) und die Quell-Entitäten
  gemessener Werte (`source.inputs[].entity`); Gear-Pfade zeigen auf `target`, `minimum` oder `alternatives/<n>`,
  in der Liste „Nächste Upgrades“ auf `nextUpgrades/entries/<n>/candidate/item` und `…/with/<m>/item`.
  Die Halluzinationstests in `evals/guides` halten das an echten Guides fest.
- Für den Benchmark (`evals/guides`) exportiert das Paket `runGates`, `draftEntities`, `GuideDraft` und
  `rubricChecks` (jede Prüfstelle einer Rubrik-Regel, erfüllt oder nicht; die G7-Befunde sind genau die nicht erfüllten).
- Schwellen, Gem-Arten und Kandidatenzahl stehen in `config/agents/stages.json`.
- Prompts enthalten kein Spielwissen aus dem Modellgedächtnis.

`createForgePipeline(config)` liefert die Pipeline mit der ID `forge`.

## Platzhalter-Waffe im Skelett

Angriffsskills machen ohne Waffe in PoB keinen Schaden; Zielbaum und Stufen wären dann blind für DPS und
zeigten flache Nullkurven. `s3.placeholderWeapon` (`config/agents/stages.json`, Slot und Seltenheit aus dem
Daten-Release) lässt das Skelett (S3) eine Waffe tragen: Aus jeder Waffenklasse, die der Slot nimmt
(`DataRelease.itemSlots`), wird die Basis mit der niedrigsten Anforderung gerechnet; gewinnt die Klasse, die PoB
für den Hauptskill am besten misst, und nur wenn sie besser ist als der Build ohne Waffe (Zauber und Minions
brauchen keine). Die Waffe hat keine Modifikatoren und wandert über S4 bis S6 in Zielbaum und Stufen; die
Gear-Stufen (S7) ersetzen alle Items. Fehlt der Slot im Release oder die Rechnung scheitert, ist das ein
sichtbarer Fehler, kein stiller Verzicht.

Grenzen: Die Platzhalter-Waffe steht im Zustand der Stufen; der `.build`-Export lässt Items ohne Modifikatoren weg und
nennt den Slot in `omitted`; die Gear-Stufen ersetzen sie in den Messungen von S7 und S10, nicht in den
veröffentlichten Stufen. Gewählt wird nach der Zielfunktion von S3
(roh gewichtete Summe); die Wahl wird je Server, Klasse und Skill gecacht. Basen, deren Attribut-Anforderung
die Klasse laut PoB nicht erfüllt (gemessen mit den Gems auf ihrer niedrigsten Stufe), fallen heraus.

## Guide-Critic (S10)

`S10.critic` (G8) und `S10.quality-<Abschnitt>` (G7) sind Prüfaufgaben. Ihre Prompts verlangen einen
unabhängigen Prüfer ohne Schreibkontext (`INDEPENDENT_REVIEW`); in Claude Code übernimmt das der Agent
`guide-critic`. Critic-Befunde tragen eine Art (`CRITIC_ISSUE_KINDS`: `contradiction`,
`catalog-mismatch`, `unbacked-quantity`, `generic`, `order`, `mode-or-budget`), die vor der Meldung
steht. Rubrik-Regeln messen Mindestmengen (`min`) und Obergrenzen (`max` für `count`, `words`, `calcs` und `wordsPerEntry`, die durchschnittlichen Wörter je Notiz); Regeln mit `appliesToShipped: false` binden nur neu geschriebene Guides und die Benchmark-Messung. Rubrik-Fragen können kalibrierte Beispiele (`examples`, mindestens ein erfülltes und ein nicht
erfülltes, ohne Ziffern) tragen; sie gehen mit der Aufgabe an das Modell. `qualityContext` und
`verdictProblems` sind dieselben im Lauf und offline (`tools/guide-critic.mjs`). Das Eval-Set des
Critics (`evals/critic/`) wird mit `scoreCritic` gegen `config/agents/critic-eval.json` bewertet.
Überblick: `docs/guide-critic/README.md`.

## Stilprüfung der Guide-Texte (G7, Stimme)

`quality/style.ts` prüft die Antwort jeder S9-Schreibaufgabe, die `s9.style.tasks` in
`config/agents/stages.json` nennt (Abschnitte und Detailaufgaben, nicht die Recherche). Grundlage ist Christians Blindvergleich vom 3.12.2026:
Ein Guide klingt nicht nach KI, wenn jede Aussage einmal vorkommt, Begründungen nur dort stehen,
wo ein erfahrener Spieler sie nicht selbst sieht, und typische KI-Wendungen fehlen.

- `rules`: Muster (`pattern`, regulärer Ausdruck) oder Wortlisten (`words`) je Satz, z. B.
  „X, not Y“, Doppelpunkt-Enthüllung, Semikolon, Gedankenstrich, Selbstbezug auf den Guide,
  KI-Wörter. `allowPerWords` erlaubt einen Treffer je so vielen Wörtern, `exceptPath` nimmt Texte
  aus (z. B. FAQ-Fragen). Entitäten sehen diese Regeln nur als `{entity}`, nie ihre ID, weil IDs
  aus den Spieldaten jedes Wort und Zeichen enthalten können.
- `redundancy`: fast gleiche Sätze in der Antwort und gegenüber früher geschriebenen Abschnitten
  (gemeinsame Inhaltswörter; Erwähnungen verschiedener Entitäten gelten als verschiedene Aussagen),
  Anteil der Sätze mit Begründung (`reasons.maxShare`, aufgerundet, mindestens einer; Felder, die
  per Vertrag eine Begründung sind, zählen über `reasons.exceptPath` nicht) und zwei Sätze
  hintereinander mit demselben Anfang innerhalb eines Textes (parallele Listeneinträge sind
  erlaubt). `redundancy.exceptPath` nimmt FAQ-Fragen und Checklisten aus dem Vergleich.

Befunde sind G7-Fehler mit Code `style-<id>` und zitieren die Sätze, die geändert werden müssen.
`withGuideRules` (pipeline-forge) hängt Guide-Spec und Stilregeln einer Aufgabe an ihre
Anweisungen; beide Versionen gehen in die `promptVersion` ein. Ein Test hält alle bestandenen
Kalibrierungsbeispiele der Rubrik gegen die Stilprüfung, damit der S10-Richter keinen Stil lobt,
den S9 zurückweist. Ohne `s9.style` ist die Prüfung aus. Wiederholungen zwischen Detailaufgaben
prüft das noch nicht (folgt in S10).

## Alternativen je Gear-Slot (S7, S9.slot-*)

Christian, 4.12.2026: In den meisten Slots zwei bis drei Alternativen, davon ein bis zwei Uniques.
Bis dahin hat `S7.plan` die Alternativ-Items jedes Slots immer leer gelassen, und der Text brauchte nur
eine Notiz.

- `S7.gear-*` nennt je Slot `alternatives` (Item-Spezifikationen wie das Ziel-Item). Sie werden wie das
  Ziel geprüft: Katalog-IDs (G1), Seltenheit, Item-Klasse des Slots.
- Mit dem Block `s7.alternatives` in `config/agents/stages.json` (`min`, `max`, `minUniques`,
  `examples`, `exemptSlots`) prüft `alternativeFindings` zusätzlich:
  - die Anzahl (`too_few_alternatives`, `too_many_alternatives`),
  - Wiederholungen des Ziels oder einer früheren Alternative (`alternative_repeated`),
  - mindestens `minUniques` Uniques, aber nur, wenn der Katalog ein offenes Unique in der Item-Klasse
    des Ziel-Items hat, das der Slot annimmt (`alternative_unique_missing`; der Befund nennt bis zu
    `examples` solche Uniques). Offen heißt: nicht das Ziel, nicht vom Spieler ausgeschlossen, nicht
    das Ziel eines anderen Slots. Liegt das Ziel auf einer Basis aus `partialBases`, zählen nur
    Uniques auf diesen Basen.
  - Slots mit `dependsOnSlot` (Nebenhand) brauchen kein Unique, weil dort das Item des anderen Slots
    bestimmt, was passt. Slots in `exemptSlots` (Charms, Flasks) sind von allen drei Regeln frei,
    damit „die meisten Slots" gilt und nicht jeder Nebenslot Pflicht-Alternativen bekommt.
- Die Aufgabe bekommt die Zahlen und `exemptSlots` als `context.alternatives`. Ohne den Block verlangt
  S7 keine Alternativen. Ein Konfig-Test hält `max` unter der Rubrik-Grenze
  `slot-alternatives-count-max`.
- Mit `s7.alternatives.measure` (Christian, 5.12.2026) misst `alternativeMeasureFindings` jede Alternative
  eines nicht befreiten Slots mit PoB (`objective.calcProfile`), indem sie statt des Ziels getragen wird.
  Verliert sie gewichtet (`objective.weights`, relativ zum Ziel, geteilt durch die Summe der Gewichte)
  mehr als `maxLoss`, kommt `alternative_too_weak`. Ein Unique, das am Markt mehr kostet als das
  Unique-Ziel und nicht stärker misst, ergibt `alternative_too_expensive` (nur bei bekannten Preisen in
  derselben Währung). Scheitert die Messung, kommt `alternative_calc_failed`; scheitert der Preisabruf,
  eine Warnung `alternative_price_unchecked` (ohne Economy-Dienst ebenso; im SSF-Modus kein
  Preisvergleich). Scheitert die Engine selbst, wirft die Prüfung, statt Claude den Fehler
  anzulasten. Nichts davon wird still übergangen.
  - Swap-Slots (`weaponSet: 2`) werden nicht gemessen, weil das Ziel-Profil sie nicht sieht. In
    Slots mit `dependsOnSlot`-Bindung wird nur eine Alternative der Item-Klasse des Ziels allein
    gemessen; eine andere Klasse ergibt die Warnung `alternative_not_measured`. Ist ein Zielwert 0,
    wird nichts gemessen (`alternatives_not_measured`, Warnung).
  - Verzicht auf das Unique: Sind alle Uniques der Klasse klar schwächer, nennt Claude mindestens
    `waiverChecks` davon (bzw. alle offenen) in `weakUniques`. Dann entfällt
    `alternative_unique_missing`, und jedes genannte Unique wird gemessen. Misst eines spielbar,
    kommt `weak_unique_playable`; passt eines nicht zum Slot, kommt `weak_unique_unfit`. Ohne
    `measure` gibt es keinen Verzicht. So kann sich `minUniques` nicht mit `maxLoss` festfahren.
- `S7.plan` übernimmt die Alternativen in `GearSlotPlan.alternatives`. Ältere Antworten ohne das Feld
  ergeben eine leere Liste.
- `S9.slot-*` muss jede Alternative des Plans in `alternativesNotes` als Entität nennen
  (`alternative_unmentioned`; ein Unique über seine Id, ein anderes Item über seine Basis). Kürzung
  und Stimm-Runde prüfen das erneut. Pläne ohne Alternativen verlangen hier nichts, laufende Läufe
  nach S7 bleiben also unberührt.

## Recherche ohne Quellenangaben im Text

Seit `guide-spec-10` und `research-2` (Christian, 4.12.2026) zitiert der Guide-Text die Recherche
nicht mehr. Die Schreibaufgabe bekommt die Befunde ihres Abschnitts ohne Link (`researchContext`).
Mit `citeInText: false` in `config/agents/research.json` meldet `citationCheck` jedes
`source`-Segment (`citation_in_text`) und jeden Link, jede Adresse oder jeden Seitennamen eines
Recherche-Hosts im Text (`link_in_text`, z. B. „https://…", „www.…" oder der erste Teil des Hosts als
ganzes Wort). Kürzung und Stimm-Runde lassen diese beiden Befunde der Schreibaufgabe weg: Sie
können keinen Verweis hinzufügen, ein Verweis darin stammt aus einem Teil, der vor der Änderung
geschrieben wurde. Ältere Guides mit `source`-Segmenten bleiben gültig. Die Seiten der Recherche
sollen gesammelt unter „Further reading" stehen (Ansicht und Export folgen in einem eigenen PR); die
Recherche-Aufgabe bevorzugt deshalb Seiten, die eine Mechanik oder ein Item ausführlich erklären.

## Inhaltsplan vor dem Schreiben (S9.outline-*)

Mit `s9.outline` in `config/agents/stages.json` plant Claude den Inhalt, bevor ein Teil des Guides
geschrieben wird (`stages/s9-outline.ts`, Ablauf in `stages/s9-outline-step.ts`): Zuerst laufen
alle Recherche-Aufgaben, dann drei Planungsaufgaben in dieser Reihenfolge: `gear` (Stufen und
Slots), `progression` (Stufen der Kampagne), `guide` (die Abschnitte). Jede Aussage ist ein Satz,
steht genau einmal und hat genau ein Zuhause (den Schlüssel einer Schreibaufgabe). Die Prüfung
verlangt gültige Zuhause, eindeutige IDs, höchstens `maxFacts` je Teil, mindestens
`minFactsPerSection` je Abschnitt und keine Wiederholung, auch nicht gegenüber früheren Bereichen.
Crafting-Pläne bekommen keine Aussagen.

Jede Schreibaufgabe sieht dann im Kontext `outline.yours` (ihre Aussagen) und `outline.elsewhere`
(die der anderen Teile). Geprüft wird, dass jede Entität ihrer Aussagen vorkommt
(`outline_uncovered`) und dass keine fremde Aussage wiederholt wird (`style-duplicate`). Gegenüber
anderen Teilen (früher geschriebene Abschnitte, fremde Aussagen) gilt ein Satz erst ab
`duplicate.minSharedAcrossParts` gemeinsamen Inhaltswörtern als Wiederholung, weil dort viel mehr
Sätze zufällig zusammentreffen; das gilt auch ohne `s9.outline`. Ohne
`s9.outline` läuft alles wie bisher.

## Kürzungsrunde (S9.cut-*)

Mit `s9.cut` bekommt jede genannte Schreibaufgabe nach ihrer Abgabe eine zweite Aufgabe, die den
Teil nur durch Streichen kürzt (`stages/s9-cut.ts`), bevor der nächste Teil geschrieben wird.
`deletionProblems` prüft, dass die Antwort das Original mit weggelassenen Wörtern, Segmenten oder
Listeneinträgen ist. Groß-/Kleinschreibung zählt nicht, hinzukommen dürfen nur Punkt und Komma.
Felder bleiben erhalten (nur kürzen) und Listen mit Einträgen werden nicht leer, weil ein fehlendes
Korrekturfeld sonst auf den Plan zurückfällt.
Wörter aus `s9.cut.keepWords` (Verneinungen, Einschränkungen wie „only") dürfen nur mit ihrem
ganzen Satz wegfallen. Danach gelten alle Prüfungen der Schreibaufgabe erneut (Mindesttiefe,
Rubrik, Inhaltsplan, Stil); Spielerkommentare zum Teil stehen als `comments` im Kontext.

Die Kürzung wird mit dem Fingerabdruck des Teils gespeichert, aus dem sie entstand (`{ of, part }`;
Claude sieht und schickt nur den Teil). Der Guide nutzt sie (`writtenResult`), solange der Teil
unverändert ist. Wird er nach einer Rückgabe oder einem Kommentar neu geschrieben, nimmt der Guide
wieder den Teil und die Kürzung wird neu angefragt (`nextCut`); ein Kommentar auf den Teil
verwirft dessen Kürzung gleich mit. Kürzungen gibt es nur in Läufen mit
Inhaltsplan (`s9.cut` verlangt `s9.outline`), damit ältere Guides beim ersten Kommentar nicht alle
Teile auf einmal kürzen; Teile hinter dem ersten ungeschriebenen warten.

## Stimm-Runde (S9.voice-*)

Mit `s9.voice` (verlangt `s9.cut`) bekommt jede genannte Schreibaufgabe nach ihrer Kürzung eine
dritte Aufgabe, die den gekürzten Teil umformuliert, damit er wie von einem erfahrenen
Guide-Autor klingt (`voiceTask`, Prompt `S9_VOICE`). Umformulieren ist frei, die App hält aber
die Form (`voiceProblems`):

- dieselben Felder und Listeneinträge in derselben Reihenfolge, andere Werte unverändert
- dieselben Entitäts-, Calc- und Quellsegmente (innerhalb eines Textes verschiebbar)
- je Text mindestens `minOverlap` der Inhaltswörter (ohne Stoppwörter aus `s9.style`, grob auf
  den Wortstamm gebracht), bei weniger als `minContentWords` alle
- höchstens `maxNewContent` neue Inhaltswörter je Text, damit kein neuer Rat dazukommt
- gleich viele Verneinungen und Einschränkungen je Text (`s9.cut.keepWords` und jedes „n't")
- insgesamt höchstens `maxGrowth` mal so viele Wörter (1 = nicht länger)

Danach gelten alle Prüfungen der Schreibaufgabe erneut. Die Runde wird mit dem Fingerabdruck der
Kürzung gespeichert, auf der sie arbeitet; `writtenResult` nimmt die Stimm-Fassung, sonst die
Kürzung, sonst den Teil. `nextRound` fragt je Teil erst die Kürzung, dann die Stimm-Runde, bevor
der nächste Teil geschrieben wird. Ein Kommentar auf den Teil verwirft beide Runden.

Grenze: Die Prüfung sieht Wörter, nicht ihre Reihenfolge. Eine vertauschte Aussage („A vor B"
statt „B vor A") fällt ihr nicht auf; das muss der Critic in S10 finden. Der Prompt verbietet,
Spielbegriffe abzukürzen oder umzubenennen (kein Jargon aus dem Modellgedächtnis).

## Synergie-Entdeckung (F-26, ADR-0008)

`discoverSynergies` misst Synergie-Kandidaten (aus `packages/synergy`) mit PoB. Je Kandidat und
Kalkprofil aus `config/synergy/discovery.json` rechnet es die Basis, die Basis mit jedem Mitglied
einzeln und die Basis mit allen Mitgliedern; die Basis nur einmal je Profil. Ist ein Mitglied schon
im Build, ist die Basis der Build ohne es. Das Ergebnis ist ein `SynergyMeasurement` mit
Calc-Referenzen statt Zahlen:

- `synergy`: zusammen besser als das beste Mitglied allein und als die Summe der Einzelgewinne,
  jeweils um mehr als `minShare` der Basis (ein Nachteil allein darf negativ sein)
- `additive`: nur besser als das beste Mitglied allein; `noGain`: sonst
- `uncalibrated` mit Grund: Zeile ohne PoB-Wirkung oder Unterstützung noch unbekannt; teilweise
  gerechnete Zeile ohne gemessenen Gewinn; Mitglied nicht platzierbar (Affix-Mod ohne `craftedMods`
  oder ohne Basis, die ihn rollt; Knoten einer anderen Ascendancy oder noch gesperrt; Slot, von
  dem ein belegter Slot abhängt); kein freier Slot für beide; Kandidaten mit nur einem Mitglied
  (Item-Bedingungen); Basis ohne positiven Wert
- `failed` mit Code: PoB-Fehler, fehlendes Ergebnis oder Stat, Lücke im Katalog (`catalog_gap`)

`createMemberPlacer` legt Uniques in einen Slot des Releases, der ihre Basis annimmt (Item-Klasse
oder Partial-Base), zuerst in einen freien; Waffenset 2 und abhängige Slots sind nie Ziel. Knoten
werden ohne Pfad und Punktebudget verteilt: gemessen wird, was der Knoten selbst bringt.
Affix-Mods (mit `craftedMods` in der Config: Seltenheits-ID des Release, Mod-Domain und
Roll-Anteil) kommen auf ein getragenes gefertigtes Item, dessen Basis den Mod laut Spawn-Gewichten
rollen kann (die Seltenheit wird angehoben, nie gesenkt), sonst auf ein neues gefertigtes Item im
freien Slot mit der Basis des niedrigsten benötigten Levels, die ihn rollt; deren eigene Werte
zählen dann zum Mitglied. Platziert werden nur Mods der Domain, deren Generierungstyp die
Seltenheit laut Release trägt, bis zum Level des Builds (und zum Item-Level eines getragenen
Items). Nennt das Release keine Seltenheiten, wird kein Item gebaut (Hinweis statt Annahme).
Jedes Mitglied wird einzeln auf genau dem Slot gemessen, den es in der gemeinsamen Messung bekommt,
damit sich die Zustände nur um die anderen Mitglieder unterscheiden. Affix-Anzahl, Mod-Gruppen und
zwei Mods auf einem Item werden nicht geprüft (Mitglieder liegen auf getrennten Slots). Ohne
`craftedMods` bleiben Mods Hinweise.
Entfernt `remove` ein Mitglied, das schon im Build ist, bleiben davon abhängige Knoten und Slots
(etwa eine Offhand) stehen; `baseline` meint dann den Build ohne dieses Mitglied, erkennbar an den
Platzierungen der Messung.
Jeder Build-Zustand wird einmal für alle Profile gerechnet (eine PoB-Rechnung statt einer je
Profil), gemeinsame Basen nur einmal; bis zu `concurrency` Kandidaten laufen gleichzeitig über den
Worker-Pool, die Messungen behalten die Reihenfolge. Kandidaten über `maxCandidates` kommen als `notMeasured` zurück. `statOf` bildet das Ziel auf den
Stat des Builds ab (z. B. Minion-DPS).

In S7 misst der Job `S7.synergy` vor der ersten Ausrüstungsaufgabe die Kandidaten des Zielbuilds
(S5). Kandidaten und Ablage der Messungen kommen über `PipelineContext.synergy` (`SynergyPort`) vom
Server; Ziel-Stats laufen bei Minion-Builds über `minionStatName`. Das Ergebnis (`SynergyScan`) ist
immer sichtbar: `measured` mit den Synergien, allen Urteilen und `notMeasured`; `unavailable` mit
Grund (keine Bibliothek, kein PoB, kein Index); `failed` mit Fehler und Stelle (`candidates`,
`discovery`, `record`). Ein Fehler hält den Lauf nicht an (neu gemessen wird per Redo von S7), die Ausrüstungsaufgaben erfahren ihn über `context.synergies` und dürfen `synergy_lookup`
nutzen. Läufe, deren Ausrüstung schon vor diesem Schritt gewählt war, laufen ohne ihn weiter.
