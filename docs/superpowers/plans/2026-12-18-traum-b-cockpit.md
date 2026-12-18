# Traum, Teil B: Traum-Lauf im Cockpit – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein nächtlicher, voll autonomer Traum-Lauf, der Journal-Erkenntnisse, Entwürfe, Widersprüche, offene Punkte und Ideen konsolidiert, jede Änderung sichert und als Bericht ablegt.

**Architecture:** Neues Modul `src/traum/` nach dem Muster von `src/lesen/einpflanzen.js`: deterministische Vorarbeit (Journal-Parser, Policy-Filter, Kandidaten über die vorhandene Hybrid-Suche, `mycel.py lint`), ein `claude -p`-Agent über einen eigenen MCP-Loopback mit Wächter-Editor (Grenzen im Code, Vorher-Stände je Datei), deterministische Nacharbeit (Deny-Scan, `updated`, Log, `mycel.py index`), Bericht als Vault-Notiz, Seite `/traeume` mit Rückgängig.

**Tech Stack:** Node ≥ 24 (ESM), `node --test`, `@modelcontextprotocol/server`, Claude Code CLI im Image, `python3` + gepinntes `mycel.py` im Image.

**Spec:** `docs/superpowers/specs/2026-12-18-traum-design.md`

## Global Constraints

- Branch `feat/vcp-156-traum`; Kennung VCP-156 in jedem Commit-Body; Commits enden mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Code englisch, Oberfläche, Bericht, Fehlermeldungen und Kommentare deutsch mit echten Umlauten.
- Einstellungen nur in der App (Einstellungsseite), keine neuen Env-Variablen. Standard: Traum **aus**.
- Abo-Token wie bei den Folgen (`CLAUDE_CODE_OAUTH_TOKEN`), kein API-Key.
- Pfade: Journal `_System/journal/{privat,arbeit}/JJJJ-MM-TT.md`, Policy `_System/traum-policy.md`, Berichte `_System/traeume/JJJJ-MM-TT.md`, Altbestand `_System/traeume/altbestand-offen.md`, Ideen `00-inbox/Ideen/`, Daten `/data/traum/` (`DATA_DIR`).
- Grenzen (E3, Rechte-Tabelle der Spec) werden **nur** im Wächter durchgesetzt, der Prompt wiederholt sie bloß.
- Vorher-Stände 90 Tage; offene Punkte melden nach 14 Tagen; Entwürfe gelten ab 30 Tagen als Kandidat; höchstens 2 Ideen je Bericht; Standard `maxPages` 30.
- Der Agent bekommt **kein** Journal-Lesewerkzeug; `vault_read`/`vault_search`/`vault_list` lehnen `_System/journal/` ab.
- Die Kategorie Widersprüche bleibt aus (`traum.conflicts: false`), bis Teil A gemergt, migriert und das neue `mycel.py` im Image ist.

## Review Focus

1. **Datei zwischen Traum und Rückgängig von Ruben geändert** → Rückgängig lässt sie stehen und meldet sie (Task B4).
2. **Journal-Eintrag ohne `💡`/`⏳`, mit mehrzeiliger Erkenntnis oder `manual`-Kind** → Parser verliert nichts, Eintrag zählt als verarbeitet (Task B2).
3. **Agent nennt im JSON eine Seite, die er nicht angefasst hat, oder mehr als 2 Ideen** → Bericht zeigt nur tatsächlich geänderte Seiten, Ideen werden auf 2 gekürzt (Task B8).
4. **Lauf bricht mitten ab (Zeitlimit, CLI-Fehler, Neustart)** → Vorher-Stände bleiben, Bericht nennt den Abbruch, Wasserstand rückt nur für fertige Einträge vor (Task B8).
5. **Deny-Begriff in Groß-/Kleinschreibung oder als Teil eines Worts** („SEW-Kunde“, „sew“) → wird gefunden (Task B3).

---

### Task B1: Einstellungen `traum` und nächtliche Uhr

**Files:**
- Modify: `src/cockpit/settings.js` (Default-Struktur Z. ~58, Validierung neben `ingest` Z. ~249–265, Rückgabe Z. ~307, Defaults Z. ~376, Auflösung Z. ~440)
- Modify: `src/lesen/ingest.js` (`createNightlyClock`)
- Modify: `src/web/settings-json.js`, Einstellungsseite (dort, wo `ingest` gerendert wird)
- Test: `test/app-settings-json.test.js`, `test/lesen-ingest.test.js`

**Interfaces:**
- Produces: `settings.get().traum = { nightly: boolean, hour: 0–23, model: string|null, quota: 1–200, maxPages: 1–100, conflicts: boolean }`, Defaults `{ nightly: false, hour: 5, model: 'sonnet', quota: 40, maxPages: 30, conflicts: false }`.
- Produces: `createNightlyClock({ ingest, settings, file, now, logger, settingsKey = 'ingest' })` – liest `settings.get()[settingsKey]`, ruft `ingest.nightly()`.

- [ ] **Step 1: Failing tests** `traum settings validate hour, quota, maxPages ranges` (Grenzwerte 0/23, 1/200, 1/100 ok; 24, 0, 101 → `SettingsError` mit Feld `traum.hour` usw.), `traum defaults off at 5`, `nightly clock honours settingsKey` (Uhr mit `settingsKey: 'traum'` läuft um 5 Uhr genau einmal je Tag).
- [ ] **Step 2:** `node --test test/app-settings-json.test.js test/lesen-ingest.test.js` → FAIL.
- [ ] **Step 3:** Implementieren nach dem Muster `ingest` (Modell-Alias-Prüfung `MODEL_ID` wiederverwenden).
- [ ] **Step 4:** → PASS; `npm test` grün.
- [ ] **Step 5: Commit** `feat(traum): Einstellungen und nächtliche Uhr (VCP-156)`

### Task B2: Journal-Parser

**Files:**
- Create: `src/traum/journal.js`
- Test: `test/traum-journal.test.js`, Fixture `test/fixtures/traum/journal/privat/2026-12-10.md` (aus echtem Format, anonymisiert: mehrere `auto`, ein `final`, Doppelfassung gleiche Session + Startzeit)

**Interfaces:**
- Produces: `parseJournalDay(text: string, { sphere: 'privat'|'arbeit', day: 'JJJJ-MM-TT' }) -> Entry[]` mit `Entry = { id, hash, sphere, day, session, start, end, title, kind, project, context, bullets: string[], insights: string[], open: string[] }`. `id = \`${sphere}/${day}/${session}/${start}\``; `hash` = sha256 über den Rohtext des Eintrags.
- Produces: `listJournalDays(vaultPath, { before: 'JJJJ-MM-TT' }) -> { sphere, day, path }[]` (nur Tage vor `before`, aufsteigend).

- [ ] **Step 1: Failing tests**
  - `parses heading, project, session, kind`: `### 08:39–08:45 · Titel` + `- **Projekt:** dotfiles · **Session:** \`6cc8f2d4\` · final` → `{ start: '08:39', end: '08:45', project: 'dotfiles', session: '6cc8f2d4', kind: 'final' }`.
  - `extracts insights without the tag`: `💡 **Erkenntnis:** X. #mycel-candidate` → `insights: ['X.']`.
  - `keeps every auto entry of a session` (5× auto + 1× final → 6 Einträge).
  - `collapses duplicate session+start, last wins` (gleiche Session und Startzeit → 1 Eintrag mit Titel der zweiten Fassung).
  - `entry without insight or open still returned`; `manual kind accepted`.
- [ ] **Step 2:** `node --test test/traum-journal.test.js` → FAIL.
- [ ] **Step 3:** Implementieren (zeilenbasiert, Abschnitt endet bei nächstem `### ` oder Dateiende; Format siehe `src/journal/journal.js` `renderEntry`).
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Journal-Parser (VCP-156)`

### Task B3: Policy-Filter für `arbeit/`

**Files:**
- Create: `src/traum/policy.js`
- Test: `test/traum-policy.test.js`

**Interfaces:**
- Produces: `parsePolicy(markdown) -> { terms: string[], patterns: string[] }` (aus den Abschnitten „Deny-Begriffe“ – kommagetrennt – und „Deny-Quellmuster“ von `_System/traum-policy.md`).
- Produces: `deniedTerm(text, rules) -> string|null` (Groß/klein egal, Teilwort-Treffer).
- Produces: `filterWorkEntry(entry, rules) -> Entry|null` – `project: null`, `context` ohne Projektbezug unverändert; `null`, wenn Titel, Kontext, Erkenntnis oder Offen einen Begriff trifft.

- [ ] **Step 1: Failing tests** `parses deny terms from real policy` (Fixture = Kopie von `_System/traum-policy.md` → enthält `'SEW'`, `'gitlab.innoq'`, `'Ticket #'`), `matches case-insensitive and inside words` (`'SEW-Kunde'`, `'sew'`), `strips project from work entry`, `drops entry with denied term in open item`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Policy-Filter für arbeit/ (VCP-156)`

### Task B4: Vorher-Stände und Rückgängig

**Files:**
- Create: `src/traum/snapshot.js`
- Test: `test/traum-snapshot.test.js`

**Interfaces:**
- Produces: `createSnapshots({ dir, vaultPath, now }) -> { begin(runId), before(runId, relPath), seal(runId), list() -> Run[], restore(runId) -> { restored: string[], removed: string[], skipped: { path, reason }[] }, purge(days = 90) }`.
- Ablage: `dir/<runId>/manifest.json` `{ files: { [relPath]: { existed: boolean, after: sha256|null } } }`, Vorher-Inhalte unter `dir/<runId>/vorher/<relPath>`. `before` sichert nur beim ersten Aufruf je Datei und Lauf. `seal` trägt `after`-Hashes ein.
- `restore`: Datei mit aktuellem Hash ≠ `after` → `skipped` mit Grund „seitdem geändert“; `existed: false` → Datei entfernen (`removed`); sonst Vorher-Inhalt zurückschreiben.

- [ ] **Step 1: Failing tests** `restores edited file`, `removes file created by run`, `skips file changed after the run`, `before twice keeps first content`, `purge drops runs older than 90 days`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren (Pfade gegen Ausbruch aus `vaultPath` prüfen wie `src/vault/edit.js` `resolveTarget`). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Vorher-Stände und Rückgängig (VCP-156)`

### Task B5: Wächter-Editor und `vault_create`

**Files:**
- Create: `src/traum/guard.js`
- Modify: `src/mcp/server.js` (`createVaultMcpHandler`: neuer Parameter `allowCreate = false`, Werkzeug `vault_create`; neuer Parameter `denyPaths = []` für Lesewerkzeuge)
- Test: `test/traum-guard.test.js`, `test/e2e-mcp.test.js` (ein Fall für `vault_create`)

**Interfaces:**
- Consumes: `createSnapshots().before(runId, relPath)` (B4), `editor` aus `src/vault/edit.js` (`replace`, `append`, `setFrontmatter`, `create({ folder, name, content })`).
- Produces: `guardTraumEditor(editor, { index, runId, snapshots, maxPages, onWrite }) -> { touched: Set<string>, created: Set<string>, replace, append, setFrontmatter, create, move }`.
- Regeln (exakt aus der Spec):
  - Ändern: `wiki/{concepts,entities,synthesis,sources,questions,procedures}/**.md`; nie `wiki/log.md`, `wiki/index.md`, `wiki/.mycel/**`.
  - Anlegen (`create`): nur Ordner `wiki/concepts`, `wiki/synthesis`, `wiki/procedures`; Inhalt muss Frontmatter mit `type`, `title`, `summary`, `status`, `confidence`, `tags` haben.
  - Frontmatter-Schlüssel erlaubt: `status` (`active|draft|faded|stale`), `confirmed`, `sources` und `relations` (nur ergänzen), `supersedes`, `superseded_by`, `decay`; alles andere → Fehler.
  - `00-inbox/Ideen/*.md`: nur `append` mit `heading: 'Verbindungen'`.
  - `move` → immer Fehler. Höchstens `maxPages` verschiedene Dateien.
  - Jede erlaubte Schreibaktion ruft vorher `snapshots.before`.
- MCP: `vault_create { folder, name, content }` → `editor.create`; Lesewerkzeuge lehnen Pfade mit Präfix aus `denyPaths` ab (Traum: `['_System/journal/']`).

- [ ] **Step 1: Failing tests** je Regel ein Fall „erlaubt“ und „abgelehnt“, u. a. `rejects create in wiki/sources`, `rejects relations removal`, `rejects type change`, `idea notes append only under Verbindungen`, `move always rejected`, `snapshot taken before first write`, `maxPages counts distinct files`; MCP: `vault_create only when allowCreate`, `vault_read rejects denied prefix`.
- [ ] **Step 2:** `node --test test/traum-guard.test.js test/e2e-mcp.test.js` → FAIL. **Step 3:** implementieren (Muster `guardEditor` in `src/lesen/einpflanzen.js`). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Wächter-Editor und vault_create (VCP-156)`

### Task B6: Zustand, `mycel.py` im Image, Eingangspaket

**Files:**
- Create: `src/traum/state.js`, `src/traum/mycel.js`, `src/traum/collect.js`, `vendor/mycel.py` (Kopie aus vault-skills `main` nach Teil A, erste Zeile Kommentar mit Commit-Hash)
- Modify: `Dockerfile` (`apk add --no-cache python3`, `COPY vendor/mycel.py /app/vendor/mycel.py`)
- Test: `test/traum-state.test.js`, `test/traum-collect.test.js`

**Interfaces:**
- Produces: `createTraumState({ file }) -> { done(id) -> hash|null, markDone(entries), openItems() -> OpenItem[], upsertOpen(items), resolveOpen(id, by), reportedOpen(id), firstRunDay() , setFirstRunDay(day), lastRun() , setLastRun(iso) }`, gespeichert als JSON (`/data/traum/state.json`, atomar schreiben). `OpenItem = { id, entryId, sphere, day, text, status: 'offen'|'erledigt'|'gemeldet'|'altbestand', by }`.
- Produces: `runMycel(args: string[], { vaultPath, python = 'python3', script = '/app/vendor/mycel.py' }) -> Promise<string>` (`execFile`, Zeitlimit 120 s); `lintConflictsAndDrafts(vaultPath) -> { conflicts, drafts }` aus `lint --json`.
- Produces: `collectInput({ vaultPath, index, search, state, rules, today, quota, includeConflicts, lint }) -> Package`, `Package = { entries: Entry[], neighbours: { [entryId]: { path, title, score }[] }, clusters: string[][], drafts, conflicts, openDue: OpenItem[], legacyOpen: OpenItem[], ideas: { path, title, near: { path, why }[] }[], stats }`; `renderPackage(pkg) -> string` (Eingabe für den Agenten, `<traum>…</traum>`).
- Regeln: Einträge = alle unverarbeiteten (Hash ≠ gespeichert) aus Tagen vor `today`; neue Tage seit dem letzten Lauf vollständig, Rückstau zusätzlich höchstens `quota`, älteste zuerst. `arbeit/` durch `filterWorkEntry` (B3); verworfene nur gezählt. Nachbarn je Erkenntnis über `hybridSearch` (Top 3, nur `wiki/`). Entwürfe: `consolidation`-Befunde „Entwurf ohne Entscheidung“, höchstens 10 je Nacht. Widersprüche nur bei `includeConflicts`, höchstens 10. Offene Punkte: neu aus den Einträgen in den Zustand; `openDue` = Status `offen`, Tag ≥ 14 Tage alt, Tag ≥ `firstRunDay`; ältere → `legacyOpen` (Status `altbestand`, in Raten von `quota`). Ideen: `00-inbox/Ideen/*.md` mit `status` ≠ `befoerdert`, Nähe zu Erkenntnissen und Seiten, die seit `lastRun` neu sind.

- [ ] **Step 1: Failing tests** `state survives restart`, `collect takes new days fully and backlog up to quota oldest first`, `collect skips already processed entry unless hash changed`, `work entry denied is counted not passed`, `open item due after 14 days, legacy before first run`, `conflicts omitted when includeConflicts false`, `renderPackage contains no project for arbeit entries`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren (`lint` und `search` als injizierte Funktionen, damit Tests ohne Python laufen). **Step 4:** → PASS. **Step 5:** `docker build .` baut; im Container `python3 /app/vendor/mycel.py --help` läuft.
- [ ] **Step 6: Commit** `feat(traum): Zustand, Eingangspaket, mycel.py im Image (VCP-156)`

### Task B7: Bericht und „gesehen“

**Files:**
- Create: `src/traum/report.js`
- Test: `test/traum-report.test.js`

**Interfaces:**
- Produces: `renderReport({ runId, day, result, stats, failed }) -> string` im Format der Spec (Kopfzeile mit Zahlen, „💭 Ideen, die wieder passen“, „⏳ Seit über 14 Tagen offen“, „Was sich geändert hat“, „Verworfen“, Rückgängig-Zeile; Frontmatter `type: traum`, `lauf`, `gesehen: null`; bei Abbruch Zeile „⚠️ Abgebrochen: …“). `renderLegacy(items) -> string` für `altbestand-offen.md` (Liste je Tag, `- [ ] JJJJ-MM-TT · Text`, neue Punkte werden angehängt).
- Produces: `unseenReports(index) -> { path, day }[]`, `markSeen(editor, path, day)`.

- [ ] **Step 1: Failing tests** `report header counts` (12 bestätigt usw. aus `result.aenderungen`), `at most two ideas rendered`, `aborted run says so`, `arbeit open items have no project`, `unseen lists reports with gesehen null`, `markSeen sets date`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Bericht und gesehen (VCP-156)`

### Task B8: Lauf, Agent, Nacharbeit, Verdrahtung

**Files:**
- Create: `src/traum/run.js`, `src/traum/skills/wiki-traum/SKILL.md`, `src/lesen/agent-lock.js`
- Modify: `src/lesen/einpflanzen.js` (Lauf in `agentLock.run`), `src/main.js` (Verdrahtung, Uhr mit `settingsKey: 'traum'`, `setInterval` 10 min wie beim Ingest, `purge` stündlich)
- Test: `test/traum-run.test.js`

**Interfaces:**
- Consumes: B1–B7; `claude.agent({ system, prompt, input, schema, mcp, tools, onTool })` aus `src/lesen/claude.js`; `startLoopback` (aus `einpflanzen.js` exportieren); `createVaultMcpHandler` mit `allowCreate: true`, `allowSensitive: false`, `denyPaths: ['_System/journal/']`.
- Produces: `createAgentLock() -> { run(fn): Promise }` (eine Kette; Einpflanzen und Traum laufen nie gleichzeitig).
- Produces: `createTraum({ vaultPath, dataDir, index, search, editor, claude, mcp, settings, log, snapshots, state, lint, mycel, agentLock, now, logger }) -> { nightly(), runNow(), status() -> { running, lastRun, runs }, undo(runId), worklog(runId) }`.
- Agent-Ausgabe (`--json-schema`): `{ zusammenfassung: string, aenderungen: { path, art: 'bestaetigt'|'ergaenzt'|'neu'|'befoerdert'|'zusammengelegt'|'verblasst'|'widerspruch_geloest'|'prozedur', grund }[], verarbeitet: string[] /* entry ids */, verworfen: { id, grund }[], offen_erledigt: { id, durch }[], ideen: { path, grund }[] }`.
- Ablauf in `runOnce()`: Zustand laden → `collectInput` → leer? Bericht „ruhige Nacht“ ohne Agent → sonst `snapshots.begin`, Agent im Lock mit Werkzeugen `vault_read, vault_search, vault_links, vault_list, vault_similar, vault_graph, vault_edit, vault_append, vault_set_frontmatter, vault_create` → Nacharbeit: `updated` = heute auf allen `touched`; Deny-Scan (`deniedTerm`) über alle `touched` → Treffer per `snapshots.restore` nur für diese Datei zurück und in `stats.zurueckgesetzt`; `aenderungen` auf tatsächlich `touched` filtern, `ideen` auf 2 kürzen; `offen_erledigt` in den Zustand, fällige offene Punkte als `gemeldet`; `markDone` nur für `verarbeitet` ∪ `verworfen`; Altbestand an `altbestand-offen.md` anhängen; Log-Eintrag `## [JJJJ-MM-TT] traum (cockpit) | …` über `log`; `runMycel(['index', vaultPath, '--write'])`; `snapshots.seal`; Bericht schreiben (eigener Editor, nicht der Wächter); `setLastRun`.
- Fehler: Bericht mit `failed`, Wasserstand nur für bis dahin gemeldete `verarbeitet`, kein `markDone` für den Rest.

- [ ] **Step 1: Failing tests** (Fake-`claude.agent`, Fake-`lint`, temporärer Vault aus Fixtures): `quiet night writes report without agent`, `applies result and writes report`, `filters reported pages to touched`, `deny hit is rolled back and reported`, `failed run keeps watermark for unprocessed entries`, `never runs concurrently with planter` (Lock), `undo restores run`.
- [ ] **Step 2:** `node --test test/traum-run.test.js` → FAIL.
- [ ] **Step 3:** Skill `wiki-traum/SKILL.md` schreiben: Auftrag je Kandidatenart wie in der Spec (Ablauf Schritt 4), Schwelle für neue Seiten („mehrfach oder trägt allein, sonst `draft`“), Quelle einer Journal-Erkenntnis = Journal-Tag als Pfad, nie Session-ID; Prozedur bei ≥ 3 Belegen; Ideen höchstens 2 mit Begründung; „tolerates“ für Widersprüche ohne Gewinner. Dann `run.js`, Lock, Verdrahtung.
- [ ] **Step 4:** → PASS; `npm test` grün.
- [ ] **Step 5: Commit** `feat(traum): nächtlicher Lauf mit Agent und Nacharbeit (VCP-156)`

### Task B9: Seite „Träume“

**Files:**
- Create: `src/traum/http.js`
- Modify: `src/web/http.js` (Seiten-Routen wie `documents`, Palette-Eintrag `/traeume`), `src/main.js` (`traum: traumRoutes(...)`)
- Test: `test/traum-web.test.js`

**Interfaces:**
- Consumes: `createTraum()` (B8), `unseenReports`, `markSeen` (B7), `createSnapshots().list()` (B4).
- Produces: `traumRoutes({ traum, index, editor }) -> { pages, actions }` mit `GET /traeume` (Liste der Berichte, ungesehene markiert, Status des laufenden Laufs mit Worklog), `GET /traeume/<JJJJ-MM-TT>` (Bericht gerendert, setzt `gesehen`), `POST /aktion/traeume/starten`, `POST /aktion/traeume/rueckgaengig` (`runId`; Ergebnis mit `restored`/`removed`/`skipped` als Meldung).

- [ ] **Step 1: Failing tests** `list marks unseen`, `opening report sets gesehen`, `start action triggers runNow`, `undo action reports skipped files`, `actions need CSRF like other actions`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren (Muster `src/dokumente/http.js`). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(traum): Seite Träume mit Rückgängig (VCP-156)`

### Task B10: Doku, Roadmap-Ausnahme, Vault-Skills

**Files:**
- Modify: `docs/roadmap.md` (Abschnitt „Kein eigenes LLM im Service“: Ausnahme VCP-156, Ruben 18.12.2026, Traum nachts mit Abo-Token, Grenzen im Code), `README.md` (Abschnitt Traum: Einstellungen, Ablauf, Rückgängig, Grenzen)
- Vault (kein Git, direkt): `_System/claude-skills/tages-planung/SKILL.md` (Schritt: ungesehene Träume über `_System/traeume/*.md` mit `gesehen: null` lesen, 2–3 Zeilen zusammengefasst plus Links zeigen, danach `gesehen: <heute>` setzen); `_System/claude-skills/tages-review/SKILL.md` und `feuer-review/SKILL.md` (Frage nach `#mycel-candidate` streichen: „macht der Traum“); Vault-Karte `30-ressourcen/dev/projekte/vault-cockpit.md` (Stand-Eintrag).

- [ ] **Step 1:** Texte ändern. **Step 2:** `grep -n "mycel-candidate" ~/rnotes/_System/claude-skills/*/SKILL.md` → keine Frage mehr in Review-Skills. **Step 3: Commit** (Repo-Dateien) `docs(traum): Roadmap-Ausnahme und README (VCP-156)`.

### Abschluss (nach B10)

- [ ] PR gegen `main`; Zunder VCP-156 → `review` mit Kommentar „PR offen“ (Migrationen: keine; Einstellungen: Traum standardmäßig aus; Reihenfolge Teil A vor `traum.conflicts`).
- [ ] Nach Merge und Deploy: Traum einschalten, ersten Lauf von Hand auf der Seite starten, Bericht und Rückgängig einmal prüfen, dann Ruben übergeben.
