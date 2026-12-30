# Traum: nächtliche Konsolidierung des Mycel (VCP-156)

## Problem

Das Mycel (Wiki in RNotes, Schema nach „LLM Wiki v2“) hat seit dem 17.09.2026 einen Lebenszyklus
(Vergessen, Supersession, Confidence). Die **Konsolidierungsstufen** existieren aber nur auf dem Papier.
Stand nach dem Lint vom 17.12.2026:

- Im Session-Journal (`_System/journal/{privat,arbeit}/JJJJ-MM-TT.md`, seit 24.11.) liegen
  **549 Erkenntnisse** (`💡 … #mycel-candidate`) und **558 offene Punkte** (`⏳ Offen`). Kristallisiert
  wurden davon etwa 20. Der einzige Weg ins Wiki ist eine Frage am Ende von `/tages-review`, und die
  trägt bei 15–20 Kandidaten pro Tag nicht.
- **80 Entwürfe** (`status: draft`, 43 aus dem Oktober) liegen herum; verblasst sind nur 3 Seiten.
- Der Lint meldet bei jedem Lauf 82 Widersprüche neu, die längst mit `keep_both` entschieden sind, und
  89 Sammel-Tags als „Konsolidierung“. Beides ist Rauschen.
- Ideen (`00-inbox/Ideen/`, 32 Notizen, 24 mit `status: liegt`) tauchen nie wieder auf.

Ruben hat das Gefühl, dass Offenes herumliegt, das er eigentlich verarbeiten müsste.

## Ziel

Ein **Traum-Lauf**, der jede Nacht von selbst tut, was Schlaf biologisch tut: Episoden wiederholen,
verdichten, Unwichtiges vergessen lassen und Verbindungen nach oben bringen. Vorbild sind
[[agent-dreaming]] (Sleep-time Compute) und das Dreaming in OpenClaw (Kandidaten aus dem
Kurzzeitgedächtnis bewerten, nur Geprüftes befördern, Traum-Bericht schreiben).

**Erfolg** (Rubens Worte, 18.12.2026): „Das Wiki ist gepflegt. Ich weiß, dass nichts still verloren geht,
und meine Ideen kommen passend an die Oberfläche.“ Prüfbar heißt das nach vier Wochen:

1. Der Rückstau an Journal-Erkenntnissen ist abgebaut, neue kommen innerhalb eines Tages an.
2. Es gibt keine Entwürfe, die älter als 30 Tage sind, ohne dass der Traum über sie entschieden hat.
3. Der Lint zeigt keine Dauermeldungen mehr (entschiedene Widersprüche, Sammel-Tags).
4. Jede Änderung des Traums steht in einem Bericht und ist rückgängig zu machen; kein Bericht geht
   ungesehen verloren.
5. Liegende Ideen tauchen im Bericht auf, wenn etwas Neues zu ihnen passt.

## Nicht-Ziele

- Ideen **während** einer Claude-Session auftauchen lassen (Hook beim Session-Start). Erst, wenn der
  Bericht trägt.
- wnotes verarbeiten. Das Cockpit sieht wnotes nicht; dort bleibt alles manuell.
- Ein analoges Journal. Kommt später über denselben Eingang (`_System/journal/`, gleiches Format).
- ~~Aufgaben in Zunder anlegen oder ändern.~~ Abgelöst am 29.12.2026 (VCP-172, siehe E4): Der
  Traum darf Aufgaben anlegen, Laterne schreibt sie nach dem Lauf. Bestehende Zunder-Aufgaben
  ändert der Traum weiter nicht (nur „Lauf rückgängig“ setzt seine eigenen auf `dropped`).
  Dass liegende Zunder-Aufgaben nicht untergehen (Rubens Nachtrag vom 18.12.2026), bleibt ein
  eigenes Thema (Feuer-Planung, ggf. lesender Blick des Traums).
- Einträge vom laufenden Tag verarbeiten.

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Etwas geht **still** verloren: gelöscht, überschrieben ohne Vorher-Stand, ein ungesehener Bericht weg.
- Das Wiki füllt sich mit dünnen Einzelseiten aus jeder Session-Erkenntnis.
- Arbeitsinterna (Kunden, Kollegen, Projekte) landen über die `arbeit/`-Hälfte im privaten Mycel.
- Der Bericht wird so lang oder so voller Ideen-Hinweise, dass Ruben ihn überspringt.

## Entscheidungen

| # | Entscheidung | Grund |
|---|---|---|
| E1 | **Voll autonom** (Ruben, 18.12.2026): Der Traum bestätigt, ergänzt, legt an, befördert Entwürfe, lässt verblassen und löst Widersprüche auf, ohne zu fragen. Ruben sieht einen Bericht. | Halbautonome Vorschlagslisten haben den heutigen Rückstau erzeugt |
| E2 | **Rückgängig ist Pflicht und liegt beim Traum selbst**: Vor der ersten Änderung einer Datei je Lauf sichert das Cockpit den Vorher-Stand (`/data/traum/<lauf>/vorher/…`, bzw. „neu“ für angelegte Dateien). „Lauf rückgängig“ stellt alle Dateien dieses Laufs her, die seitdem nicht anders geändert wurden; geänderte meldet es, statt sie zu überschreiben. Aufbewahrung 90 Tage. | RNotes hat kein Git; der eigene Sync (`sync-blobs/`) ist noch im Umstieg (VCP-126) und darf nicht Voraussetzung sein |
| E3 | **Grenzen im Code, nicht im Prompt.** Der Agent liest Wiki-Seiten mit Text aus fremden Quellen; volle Autonomie plus fremder Text braucht harte Grenzen (siehe „Rechte des Agenten“) | Prompt-Injection kann dann im schlimmsten Fall Unsinn schreiben, der im Bericht steht und rückgängig zu machen ist, aber nichts löschen oder verschieben |
| E4 | **Offene Punkte nur abgleichen** (Ruben, 18.12.2026): Der Traum prüft, ob ein späterer Eintrag einen `⏳ Offen`-Punkt erledigt hat. Ein Punkt, der 14 Tage offen bleibt, steht **genau einmal** im Bericht der Nacht, in der er die Schwelle überschreitet; verloren geht er nicht, weil ungesehene Berichte stehen bleiben (E6). Punkte aus `arbeit/` ebenso, ohne Projektnamen. ~~Zunder bleibt unberührt.~~ **Seit 29.12.2026 (Ruben, VCP-172):** Der Traum darf Zunder-Aufgaben anlegen. Der Agent schlägt sie im Ergebnis unter `aufgaben` vor (Titel, Beschreibung, Ort, Herkunft = ID eines Eintrags oder offenen Punkts aus dem Paket); Laterne legt sie nach dem Lauf über `createTask` an, der Agent bekommt kein Zunder-Werkzeug (E3). Grenzen im Code: Höchstzahl je Nacht, nur Herkunfts-IDs aus dem Paket, je Herkunft eine Aufgabe (`client_ref` aus der Herkunft), Ort nur aus `list_structure`, sonst Inbox, kein Deny-Begriff und kein Secret. Zunder weg: Traum läuft durch, die Aufgabe wartet auf die nächste Nacht. Rückgängig setzt unveränderte Aufgaben auf `dropped`. Schalter und Höchstzahl in den Einstellungen (E12). **Seit 30.12.2026 (VCP-173):** Mit eingeschaltetem Schalter ordnet der Traum jeden offenen Punkt in der Nacht ein, in der er ankommt, statt ihn nach 14 Tagen nur einmal zu melden: `aufgabe` (verknüpft mit einer bestehenden Zunder-Aufgabe oder getragen von einem Vorschlag, mehrere Punkte zum selben Thema über `punkte` in einer Aufgabe), `laeuft` (wartet auf Merge, CI oder Freigabe und wird schon verfolgt, nie eine Aufgabe), `erledigt` oder `hinfaellig` (mit Beleg) und `unklar` (bleibt offen und steht jede Nacht im Bericht unter „Offen, bis du entscheidest“). Den echten Stand holt Laterne vorher selbst aus Zunder (genannte Kennungen und Volltextsuche, auch erledigte Aufgaben) und gibt ihn ins Paket; einen GitHub-Zugang hat das Cockpit nicht, ob ein PR läuft, zeigt die Zunder-Aufgabe. Neue Status der Punkte: `uebernommen` (mit Kennung), `laeuft`, `hinfaellig`. Bei der Höchstzahl gehen neue Punkte vor dem Nachlauf; ein Punkt ohne Platz bleibt uneingeordnet und kommt in der nächsten Nacht wieder. Der **Nachlauf** bietet je Nacht 15 Punkte mit Status `gemeldet` an, die am seltensten angebotenen zuerst. Rückgängig setzt die Einordnung des Laufs zurück. Der Altbestand bleibt außen vor. **Altbestand** (rund 590 Punkte, schon beim ersten Lauf älter als 14 Tage): Der erste Lauf gleicht ihn einmalig ab, der Rest kommt in `_System/traeume/altbestand-offen.md` statt in den Bericht. Ruben und Claude arbeiten diese Liste **einmal vollständig gemeinsam ab** (eigene Aufgabe, Ruben 18.12.2026). | Zunder sonst voller Session-Krümel; Bericht bleibt kurz, nichts verschwindet still |
| E5 | **`arbeit/` über die Traum-Policy ins private Mycel** (Ruben, 18.12.2026): Der Traum verarbeitet auch `arbeit/`-Erkenntnisse und filtert sie an der Quelle gegen `_System/traum-policy.md` (Deny-Begriffe deterministisch im Code, Rest als Auftrag an den Agenten: nur abstrakt Erlaubtes, sonst verwerfen). | Die Erkenntnisse sind schon ohne Namen formuliert; läuft ohne wnotes-Zugriff |
| E6 | **Bericht als Notiz** `_System/traeume/JJJJ-MM-TT.md`, geschrieben vom Cockpit (nicht vom Agenten), Frontmatter `gesehen: null`. `/tages-planung` zeigt **alle ungesehenen Berichte** zusammengefasst in 2–3 Zeilen plus Link und setzt danach `gesehen`. Dazu eine **Seite „Träume“** im Web-Cockpit mit Verlauf, ungesehene markiert; Öffnen eines Berichts dort setzt ebenfalls `gesehen` (Ruben, 18.12.2026) | Daily Note liest Ruben kaum; nichts Ungesehenes darf verloren gehen |
| E7 | **Ideen tauchen im Bericht auf**: höchstens 2 je Nacht, nur mit Begründung („passt wieder, weil …“). Der Traum hängt die Verbindung als Link in der Ideen-Notiz an (Abschnitt `## Verbindungen`). Ideen werden **nie** verblasst, verworfen oder im Status geändert. | Signal statt Rauschen; Ideen entscheidet nur Ruben |
| E8 | **Name**: Die Konsolidierung heißt **Traum**. Die bisherige Vault-Brücke `/traum` (RNotes ↔ wnotes, vault-skills) heißt künftig **`/brücke`** (Ruben, 18.12.2026, ohne Einwand) | Träumen ist biologisch Konsolidierung, nicht Austausch |
| E9 | **Rückstau in Raten**: Je Nacht alle neuen abgeschlossenen Tage, dazu ein Kontingent alter Einträge, älteste zuerst, bis der Rückstau leer ist. Fällt eine Nacht aus, holt die nächste sie nach (Wasserstand, nicht Uhrzeit). | Kosten und Laufzeit je Nacht begrenzt, nichts geht verloren |
| E10 | **Roadmap-Ausnahme**: „Kein eigenes LLM im Service“ bekommt die Ausnahme VCP-156 (Ruben hat Weg A am 18.12.2026 gewählt). Abo-Token wie bei Folgen/Einpflanzen (`claude -p`, `CLAUDE_CODE_OAUTH_TOKEN`), kein API-Key | Wie VCP-136 dokumentieren |
| E11 | **`mycel.py` ins Image, aber ohne `heal`**: `python3` (Alpine) und eine gepinnte Kopie von `vault-skills/tools/mycel.py` (nur Standardbibliothek). Auf dem Server nur `lint --json` (Widersprüche, Entwürfe) und `index --write`. **`heal` (Verblassen nach Retention) bleibt beim SessionStart-Hook auf dem Mac**, weil die Retention den Zugriffslog `wiki/.mycel/access.jsonl` braucht, der nur dort sicher vollständig ist. Supersession und Status schreibt der Agent über den Wächter (mit Vorher-Stand, E2), nicht `mycel.py supersede`. *(Entscheidung des Builder-Checks, 18.12.2026)* | Kein Hin und Her zwischen Server- und Mac-Heal, ein Rückgängig-Weg statt zwei Audit-Logs |
| E12 | Einstellungen in der App (Einstellungsseite), nicht per Env: `traum: { enabled, hour, model, quota, maxPages }`, Standard aus; seit VCP-172 auch `tasks` (Standard aus) und `maxTasks` (Standard 3, 1–20) | Memory „Keine Env-Konfiguration“ (VCP-27) |

## Ansätze (gewählt: A)

- **A – Traum-Modul im Cockpit (gewählt).** Neues Modul neben `src/lesen/einpflanzen.js`: nächtliche
  Uhr, deterministische Vorarbeit in JS, ein `claude -p`-Agent mit Cockpit-MCP-Werkzeugen und im Code
  geprüften, erweiterten Rechten, `mycel.py` im Image, Bericht und Seite „Träume“ aus dem Cockpit.
  Ein Ort, harte Grenzen, eigenes Rückgängig. Meister Aufwand; die Rechteausweitung ist der
  sicherheitskritische Teil.
- **B – Cloud-Routine über den RVault-Connector.** Kaum Code, aber der Connector trägt Rubens volle
  Rechte; Grenzen stünden nur im Prompt. Bei voller Autonomie und fremdem Text im Wiki verworfen.
- **C – lokal auf dem Mac (launchd + `claude -p` im Vault).** Skills und `mycel.py` wären schon da, aber
  der Mac müsste nachts laufen, und mit E5 ist der Server der richtige Ort. Verworfen.

## Ablauf eines Laufs

1. **Auslöser.** Nächtliche Uhr nach dem Muster `createNightlyClock` (src/lesen/ingest.js): Stunde aus
   den Einstellungen, Sommerzeit-Lücke, Tag des letzten Laufs in einer Datei. Nie gleichzeitig mit dem
   nächtlichen Ingest oder einem Einpflanzen-Lauf (eine gemeinsame Sperre oder Warteschlange für
   Claude-Agenten). Manuell startbar auf der Seite „Träume“.
2. *(entfällt, siehe E11: `heal` läuft weiter auf dem Mac.)*
3. **Eingang sammeln (deterministisch).**
   - Journal-Tage vor heute, die noch nicht verarbeitet sind (Wasserstand je Eintrag). **Jeder Eintrag
     zählt für sich**, gleich ob `auto`, `manual` oder `final`: `final` ist nur der letzte Abschnitt
     einer Session, die übrigen tragen eigene Erkenntnisse. Kennung `Sphäre + Tag + Session + Startzeit +
     Titel`. Doppelfassungen (gleiche Session, gleiche Startzeit, anderer Titel/Ende, z. B.
     `61f3bf77` am 09.12.) gelten als ein Eintrag; die zuletzt in der Datei stehende Fassung zählt.
     Einträge, deren Text sich nach der Verarbeitung ändert, werden erneut verarbeitet (Hash).
   - Daraus: Erkenntnisse (`💡`), offene Punkte (`⏳`), Projekt, Sphäre (`privat`/`arbeit`).
   - `arbeit/`: Das Feld **Projekt wird entfernt**, bevor irgendetwas weitergeht (Projektnamen sind laut
     Policy gesperrt; die Daten tragen Kundenprojekte). Deny-Begriffe und Deny-Muster aus
     `_System/traum-policy.md` gegen Erkenntnis, Titel, Kontext und Offen-Text prüfen; Treffer
     verwerfen (zählen im Bericht nur als Zahl, ohne Inhalt). Nach dem Lauf prüft das Cockpit alle
     geschriebenen Dateien zusätzlich auf Deny-Begriffe (nicht nur `mycel.py scan` auf Secrets); ein
     Treffer setzt die Datei auf den Vorher-Stand zurück und steht im Bericht.
   - Rückstau-Kontingent dazu (E9).
   - Je Erkenntnis die nächsten Wiki-Seiten über die vorhandene Hybrid-Suche
     (`src/semantic/search.js`) und die nächsten Erkenntnisse untereinander (Dubletten-Cluster).
   - Entwürfe (`status: draft`) älter als 30 Tage, höchstens eine feste Zahl je Nacht, älteste zuerst.
   - Ungelöste Widersprüche aus `mycel.py lint --json` (Kategorie `conflicts`), höchstens eine feste
     Zahl je Nacht.
   - Offene Punkte der letzten 14+ Tage, die noch keinem späteren Eintrag zugeordnet sind.
   - Liegende Ideen (`00-inbox/Ideen/`, `status` ≠ `befoerdert`) mit ihrer Nähe zu dem, was in diesem
     Lauf neu ist (Journal-Einträge, neue Wiki-Seiten seit dem letzten Lauf).
4. **Agent.** Ein `claude -p`-Lauf (src/lesen/claude.js, `agent()`), Auftrag als Skill-Datei
   `src/traum/skills/wiki-traum/SKILL.md` (in den Vault kopierbar wie `wiki-einpflanzen`). Eingabe ist
   das Paket aus Schritt 3. Er entscheidet je Kandidat:
   - **Erkenntnis**: bestätigen (`confirmed`, Quelle), ergänzen (Abschnitt anhängen oder einfügen),
     neue Seite anlegen (nur wenn sie mehrfach auftaucht oder allein trägt; sonst als `draft`), oder
     bewusst verwerfen (zu speziell, Session-Detail). Quelle einer Journal-Erkenntnis ist der
     Journal-Tag (`[[JJJJ-MM-TT]]` bzw. Pfad), nie die Session-ID.
   - **Entwurf**: befördern (`status: active`, fehlende Teile ergänzen), zusammenlegen
     (`supersedes`/`superseded_by` auf die behaltene Seite) oder verblassen lassen (`status: faded`).
   - **Widerspruch**: Gewinner bestimmen (Aktualität, Confidence, Quellen) → Supersession; ohne Gewinner
     als **bewusst gelöst** markieren (Schema-Änderung siehe vault-skills), Begründung auf der Seite.
   - **Prozedur**: Taucht ein Vorgehen in ≥ 3 Kristallisationen, Synthesen oder Journal-Clustern auf,
     legt er `wiki/procedures/<slug>.md` an.
   - **Offener Punkt**: erledigt durch Eintrag X / noch offen.
   - **Idee**: höchstens 2 mit Begründung; Link in der Ideen-Notiz.
   - Ergebnis als JSON nach Schema (je Kategorie: was, welche Seite, Begründung).
5. **Nacharbeit (deterministisch).** `updated` der geänderten Seiten setzen, `supersede --apply` für
   die vom Agenten genannten Supersessions, `heal --apply`, `index --write`, Eintrag
   `## [JJJJ-MM-TT] traum (cockpit) | …` in `wiki/log.md`, Wasserstände fortschreiben, Datenschutz-Scan
   über alle geschriebenen Dateien (Treffer → Datei aus Vorher-Stand zurück, im Bericht melden).
6. **Bericht** schreiben (E6) und Zustand speichern.

Bricht der Lauf ab, bleiben die bis dahin geschriebenen Änderungen samt Vorher-Ständen stehen, der
Bericht nennt den Abbruch, und die Wasserstände rücken nur für vollständig verarbeitete Einträge vor.

## Rechte des Agenten (im Code geprüft, Muster `guardEditor`)

| Darf | Darf nicht |
|---|---|
| Lesen wie der Connector, ohne vertrauliche Ordner | Löschen, Verschieben, Umbenennen |
| Bestehende Seiten unter `wiki/{concepts,entities,synthesis,sources,questions,procedures}/` ändern (auch umschreiben, nicht nur ergänzen) | `wiki/log.md`, `wiki/index.md`, `wiki/.mycel/`, alles außerhalb von `wiki/` |
| Neue Seiten anlegen unter `wiki/{concepts,synthesis,procedures}/` (neues MCP-Werkzeug nur für diesen Lauf, z. B. `vault_create`, mit Pflicht-Frontmatter nach Schema) | Seiten in `wiki/sources/` oder `wiki/entities/` anlegen (Quellen kommen über den Ingest) |
| Frontmatter-Schlüssel: `status` (`active`, `draft`, `faded`, `stale`), `confirmed`, `sources` (nur ergänzen), `relations` (nur ergänzen), `supersedes`, `superseded_by`, `decay` | `type`, `created`, `title` ändern; `updated` setzt das Cockpit |
| In Ideen-Notizen `00-inbox/Ideen/*.md` nur anhängen unter `## Verbindungen` | Frontmatter oder übrigen Text von Ideen ändern |
| — | Zunder lesen oder schreiben (Aufgaben nur als Vorschlag im Ergebnis, Laterne prüft und legt an, VCP-172) |
| — | **Journal lesen oder schreiben** (`_System/journal/` ist für den Agenten gesperrt; er bekommt nur das gefilterte Paket aus Schritt 3) |
| Höchstens `maxPages` Dateien je Lauf (Standard 30), Laufzeitgrenze wie bei den Folgen | |

Jede Schreibaktion geht durch die Sicherung des Vorher-Stands (E2), bevor sie die Datei berührt.

## Bericht `_System/traeume/JJJJ-MM-TT.md`

```markdown
---
type: traum
lauf: <id>
gesehen: null
---
# Traum vom 18.12.2026

12 bestätigt · 4 ergänzt · 2 neu · 3 Entwürfe befördert · 5 verblasst · 2 Widersprüche gelöst · 4 Offen-Punkte verwaist
Rückstau: 431 Erkenntnisse (−40) · Entwürfe: 74 (−6)

## 💭 Ideen, die wieder passen
- [[Eigene Mail-App]]: Du hast gestern am Fastmail-Skill gearbeitet, [[jmap]] ist neu im Wiki.

## ⏳ Seit über 14 Tagen offen
- 02.12. · r-server: Backup-Passphrase in 1Password prüfen

## Was sich geändert hat
- neu [[…]] — Begründung
- verblasst [[…]] — Begründung
- …

## Verworfen
- 3 Erkenntnisse als zu speziell (Liste), 2 aus `arbeit/` per Policy (nur Zahl)

↩️ Rückgängig: Seite „Träume“ im Cockpit, Lauf <id>
```

Kopfzeilen (Zahlen, Ideen, Verwaistes) zuerst; die Änderungsliste darunter darf lang sein.

## Bestehende Entscheidungen übernehmen (vor dem ersten Lauf)

Die bisherigen `keep_both`-Entscheidungen (Lints vom 06.12. und 17.12.2026, rund 82 Paare) stehen nur
als Fließtext in `wiki/log.md`. Bevor der Traum Widersprüche anfasst, werden sie einmalig an die Seiten
übertragen (Marker „bewusst gelöst“ aus dem vault-skills-PR, mit Datum und Verweis auf den Log-Eintrag).
Dazu gehört ausdrücklich `uas-operating-manual-drk-uelzen` ↔ `m350-kenndaten-dokumentationsabgleich`,
wo Ruben den Vorschlag des Werkzeugs verworfen hat. **Reihenfolge:** vault-skills-PR gemergt → Migration
→ Image mit neuem `mycel.py` → erst dann darf der Traum Widersprüche bearbeiten (bis dahin ist die
Kategorie im Traum aus).

## Änderungen außerhalb des Cockpits

**vault-skills** (`~/dev/personal/vault-skills`, eigener PR):
- `mycel.py`: Widerspruch „bewusst gelöst“ (z. B. Relation oder Frontmatter `widerspruch: gelöst`),
  den der Lint nicht mehr meldet; `keep_both` im Lint-Skill schreibt dasselbe. Lint-Kategorie
  `consolidation`: Sammel-Tags fallen weg, stattdessen echte Beförderungskandidaten (Entwurf > 30 Tage,
  Vorgehen in ≥ 3 Seiten). Relationstypen `refines`/`refined-by` ins Schema aufnehmen (die
  Ingest-Agenten nutzen sie seit 17.12.).
- Skill `/traum` → `/brücke` (Ordner, Trigger, Texte), Vault-Parameter in beiden `CLAUDE.md`
  (`traum_partner`, `traum_policy`) entsprechend; Inbox-Ordner der Brücke umbenennen. Den Namen des
  Policy-Dokuments wählt der Builder, beide Leser (Brücke, Traum) müssen ihn kennen.
- `wiki`-Skill: Abschnitt „Traum“ (was nachts passiert, wie man rückgängig macht).

**RNotes** (Skills unter `_System/claude-skills/`):
- `/tages-planung`: ungesehene Träume zusammengefasst zeigen, danach `gesehen` setzen.
- `/tages-review` und `/feuer-review`: die Frage nach `#mycel-candidate` entfällt (das macht der Traum).

## Offen für den Builder

- Feste Zahlen je Nacht (Rückstau-Kontingent, Entwürfe, Widersprüche): sinnvolle Startwerte wählen,
  in den Einstellungen änderbar.
- Wie die Sperre zwischen Traum, nächtlichem Ingest und Einpflanzen aussieht.
- Format der Vorher-Stände und der Wiederherstellung im Detail (E2 legt das Verhalten fest).
- Ob der Agent in einem Lauf alles bearbeitet oder in mehreren kleinen (z. B. je Kategorie); Grenzen
  aus der Tabelle gelten je Traum-Lauf insgesamt.
- Tests: Wächter (jede verbotene Aktion abgelehnt), Journal-Parser (auto/final, Wasserstand),
  Policy-Filter, Rückgängig (inkl. „seitdem geändert“), Bericht und `gesehen`.
