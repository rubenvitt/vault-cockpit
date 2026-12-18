# Träume-Seite: Karte, Vorher/Nachher, Kopfzeile – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Die Seite `/traeume` zeigt den neuesten Traum als verständliche Karte mit anklickbaren Seiten und aufklappbarem Vorher/Nachher und ist über die Kopfzeile erreichbar.

**Architecture:** Die Karte entsteht aus dem Bericht, den das Cockpit selbst schreibt (`src/traum/report.js`). `parseReport` zerlegt ihn. Der Vergleich liest den Vorher-Stand aus dem Snapshot des Laufs (`src/traum/snapshot.js`) und vergleicht ihn mit dem Stand jetzt, über `diffLines` aus `src/sync/server/merge.js`. Die Kopfzeile bekommt einen festen Eintrag „Träume“ mit der Zahl der ungesehenen Berichte, über einen Zähler, den `main.js` einmal anmeldet.

**Tech Stack:** Node ≥ 24 ESM, serverseitiges HTML ohne Framework, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-18-traeume-ui-design.md`

## Global Constraints

- Oberfläche Deutsch mit echten Umlauten (ä ö ü ß), Code und Bezeichner Englisch.
- Keine neue Abhängigkeit, kein Frontend-Framework; Aufklappen per `<details>`.
- Jeder Fremdtext (Berichtszeilen, Seiteninhalte im Vergleich) geht durch `esc()` bzw. `renderMarkdown`; nie rohes HTML aus Vault-Dateien.
- Vorher/Nachher und Notiz-Link nur, wenn alle drei gelten:
  - `index.getNote(path)` ist nicht `null` (nicht ausgeschlossen),
  - `policy.sensitivityOf(path)` ist `null` (nicht vertraulich),
  - `traum.maskName(path) === path` (kein Deny-Treffer).
- Pfade nur über die bestehenden Prüfungen im Snapshot (`resolveInVault`, kein Symlink).
- Format der Berichtsnotiz in `_System/traeume/` bleibt unverändert (`/tages-planung` liest sie).
- „gesehen“ setzt nur ein GET, nie HEAD.
- Tests: `node --test "test/**/*.test.js"`. Ausgangsstand: genau 3 bekannte Fehlschläge (`mac-release.test.js` ios-Skript, `sync-server.test.js` Pfad-Groß/Klein und Journal-Neustart). Alles andere muss grün sein.
- Commits mit deutscher Botschaft, Schluss `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, nie ein claude.ai-Link.

## Review Focus

1. Bericht zu einem Lauf, dessen Snapshot schon gelöscht ist (Purge nach 90 Tagen): Die Karte erscheint ohne Vergleich und ohne Rückgängig, kein Fehler → Test in Task 5.
2. Seite seit dem Lauf von Hand geändert: Der Vergleich zeigt den Stand jetzt mit dem Hinweis „seit dem Traum geändert“ → Test in Task 1 und Task 5.
3. Lauf rückgängig gemacht: kein Vergleich, Vermerk „rückgängig gemacht“, kein Rückgängig-Knopf → Test in Task 5.
4. Seite mit `<script>` oder `[[…]]` im Inhalt: Im Vergleich erscheint sie als Text, nie als Markup → Test in Task 3.
5. Riesige Änderung (`diffLines` gibt `null`): Hinweis „zu viele Änderungen für einen Vergleich“ plus Link zur Notiz, kein Absturz → Test in Task 3.

---

### Task 1: Vorher-Stand einer Datei lesen

**Files:**
- Modify: `src/traum/snapshot.js`, `src/traum/run.js`
- Test: `test/traum-snapshot.test.js`, `test/traum-run.test.js`

**Interfaces:**
- Produces:
  - `snapshots.fileOf(runId: string, relPath: string) -> { existed: boolean, after: string|undefined, before: string|null } | null`. `null`, wenn der Lauf oder die Datei im Manifest fehlt. `before` ist der gesicherte Text (utf8) oder `null` bei neuer Datei.
  - `traum.changeOf(runId: string, relPath: string) -> { before: string|null, now: string|null, created: boolean, changedSince: boolean, restored: boolean } | null`.
    - `now` ist der aktuelle Text, `null` wenn die Datei fehlt.
    - `changedSince` gilt, wenn der Hash von `now` ≠ `after` ist. Den Hash so bilden wie `currentHash` in snapshot.js.
    - `restored` kommt aus `restoredAt` des Manifests.
    - Ist der Lauf rückgängig gemacht, liefert `changeOf` `{ restored: true }` ohne Texte.

- [ ] **Step 1: Failing tests**
  - `fileOf liefert Vorher-Text und after-Hash`:
    1. `begin` → `before` auf einer bestehenden Datei (Inhalt `"alt\n"`) → Datei auf `"neu\n"` ändern → `seal`.
    2. Erwartet `fileOf(...)` → `{ existed: true, before: 'alt\n', after: <sha von "neu\n"> }`.
  - `fileOf: neue Datei hat before null`
  - `fileOf: unbekannte Datei oder unbekannter Lauf → null`
  - In `traum-run.test.js`, `changeOf meldet changedSince nach Handänderung`: nach dem Versiegeln die Datei ändern → `changedSince === true`. Ohne Änderung → `false`.
- [ ] **Step 2:** `node --test test/traum-snapshot.test.js test/traum-run.test.js` → die neuen Tests scheitern.
- [ ] **Step 3:** `fileOf` im Rückgabeobjekt von `createSnapshots` und `changeOf` im Rückgabeobjekt von `createTraum` umsetzen. `changeOf` liest den aktuellen Text über denselben Vault-Pfadschutz wie der Snapshot und wirft nie: unlesbar → `now: null`.
- [ ] **Step 4:** Tests grün.
- [ ] **Step 5:** Commit `feat(traum): Vorher-Stand je Datei für den Vergleich`

### Task 2: Bericht zerlegen, ungesehene zählen

**Files:**
- Modify: `src/traum/report.js`
- Test: `test/traum-report.test.js`

**Interfaces:**
- Produces:
  - `parseReport(body: string) -> { warnings: string[], counts: string[], meta: string[], summary: string|null, sections: Record<string, string[]>, changes: Array<{ art: string, slug: string, reason: string }> }`
    - `body` ist der Text ohne Frontmatter, die Überschrift `# Traum vom …` wird übersprungen.
    - `warnings`: Zeilen vor dem ersten `##`, die mit `⚠️` beginnen.
    - `counts`: die Zahlenzeile (`… · …`), an ` · ` aufgetrennt.
    - `meta`: die übrigen Zeilen vor dem ersten `##` außer dem Zitat, z. B. Rückstau oder altbestand.
    - `summary`: das `> `-Zitat ohne `> `.
    - `sections`: Überschrift ohne `## ` → nicht leere Zeilen.
    - `changes`: Zeilen unter `## Was sich geändert hat` nach `- <art> [[<slug>]] — <grund>`.
  - `countUnseen(vaultPath: string) -> number`: zählt wie `unseenReports(null, { vaultPath })` und cacht nach `mtimeMs` des Ordners `_System/traeume`. Ein fehlender Ordner zählt 0.

- [ ] **Step 1: Failing tests**
  - `parseReport liest, was renderReport schreibt`: Ein Bericht aus `renderReport` mit allen Teilen geht durch `parseReport`, ohne Frontmatter. Der Bericht hat:
    - 2 Änderungen (`ergaenzt`, `prozedur`), Zusammenfassung, 1 Idee
    - `openDue`, Verworfenes, `zurueckgesetzt`, `secretScanFailed`

    Erwartet:
    - `changes.length === 2` mit `art` und `slug`
    - `summary` gesetzt
    - `warnings` enthält die Secret-Scan-Zeile
    - `sections['💭 Ideen, die wieder passen']` hat 1 Zeile
    - `counts` enthält `'1 Prozeduren'`
  - `parseReport: ruhige Nacht` ergibt `changes: []` und keine Zahlenzeile.
  - `countUnseen zählt und merkt neue Berichte`:
    1. 2 ungesehene und 1 gesehener Bericht → `2`.
    2. Einen weiteren ungesehenen schreiben → `3`. Für den Test die mtime des Ordners per `utimesSync` vorstellen, dann ist das Ergebnis nicht vom Zufall abhängig.
- [ ] **Step 2:** `node --test test/traum-report.test.js` → scheitert.
- [ ] **Step 3:** Umsetzen; `parseReport` ist reine Zeilenarbeit, keine Regex über mehrere Zeilen.
- [ ] **Step 4:** grün.
- [ ] **Step 5:** Commit `feat(traum): Bericht zerlegen und ungesehene zählen`

### Task 3: Zeilenvergleich als HTML

**Files:**
- Create: `src/traum/diff-html.js`
- Test: `test/traum-diff-html.test.js`

**Interfaces:**
- Consumes: `diffLines(a: string[], b: string[], maxEdits?) -> Array<{aStart,aEnd,bStart,bEnd}> | null` aus `src/sync/server/merge.js`. Zeilen ohne Zeilenende vergleichen.
- Produces: `diffHtml(before: string|null, now: string|null) -> string`.
  - Ergebnis ist `<ol class="diff">` mit `<li class="del|add|ctx">`.
  - Unveränderte Abschnitte mit mehr als 6 Zeilen werden zu 3 Kontextzeilen vor und nach der Änderung gekürzt; dazwischen steht `<li class="gap">… n unveränderte Zeilen</li>`.
  - `before === null`: alles `add`.
  - `now === null`: alles `del`.
  - `diffLines` gibt `null`: `<p class="meta">Zu viele Änderungen für einen Vergleich.</p>`.

- [ ] **Step 1: Failing tests**
  - `markiert gelöschte und neue Zeilen`: `"a\nb\nc\n"` → `"a\nB\nc\n"` ergibt genau ein `del` mit `b` und ein `add` mit `B`.
  - `kürzt lange unveränderte Blöcke`: 20 gleiche Zeilen und eine geänderte Zeile 21 ergeben ein `gap` mit `17 unveränderte Zeilen`.
  - `neue Seite ist ganz add`
  - `escaped Inhalt`: Die Zeile `<script>x</script> [[a]]` erscheint als `&lt;script&gt;`; es entsteht kein `<a`.
  - `zu viele Änderungen`: Bei einem kleinen `maxEdits`, das über das Modul gesetzt wird, oder bei zwei völlig verschiedenen Texten mit über 2000 Zeilen erscheint der Hinweistext.
- [ ] **Step 2:** scheitert.
- [ ] **Step 3:** Umsetzen.
- [ ] **Step 4:** grün.
- [ ] **Step 5:** Commit `feat(traum): Vorher/Nachher als Zeilenvergleich`

### Task 4: „Träume“ in der Kopfzeile

**Files:**
- Modify: `src/web/layout.js`, `src/main.js`, `src/traum/http.js` (nur `current: 'traeume'` im `shell`)
- Test: `test/layout.test.js` (anlegen, falls es keinen Test für `appHeader` gibt; sonst den vorhandenen erweitern)

**Interfaces:**
- Produces:
  - `NAV` bekommt `['traeume', '/traeume', 'Träume', 'moon']` zwischen `lesen` und `graph`.
  - `ICONS.moon = '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'`
  - `setNavBadges(provider: () => Record<string, number>) -> void` speichert den Zähler auf Modulebene.
  - `appHeader` hängt für jeden Eintrag mit Zahl > 0 `<span class="nav-badge" aria-label="n ungesehen">n</span>` an das Label. Wirft der Zähler, fehlt die Zahl still.
  - `main.js` meldet den Zähler an, nur wenn der Traum verfügbar ist: `setNavBadges(() => ({ traeume: countUnseen(VAULT_PATH) }))`.

- [ ] **Step 1: Failing tests**
  - `Kopfzeile enthält Träume`: `appHeader()` enthält `href="/traeume"` und `Träume`, in Kopf und Tableiste.
  - `Zahl nur bei ungesehenen`: Mit `setNavBadges(() => ({ traeume: 2 }))` ist `nav-badge` mit `2` enthalten, mit `0` nicht.
  - `werfender Zähler`: Die Kopfzeile wird trotzdem gerendert, ohne Zahl.
  - Nach jedem Test `setNavBadges(() => ({}))` zurücksetzen.
- [ ] **Step 2:** scheitert.
- [ ] **Step 3:** Umsetzen. CSS für `.nav-badge` als kleine runde Zahl ins bestehende Stylesheet der Kopfzeile, Farbe wie die vorhandene `.pill`.
- [ ] **Step 4:** Ganze Suite: nur die 3 bekannten Fehlschläge. Andere Seiten-Tests, die die Kopfzeile wörtlich prüfen, an den neuen Eintrag anpassen.
- [ ] **Step 5:** Commit `feat(web): Träume in der Kopfzeile, mit Zahl der ungesehenen`

### Task 5: Karte auf `/traeume` und `/traeume/<name>`

**Files:**
- Modify: `src/traum/http.js` (Render und CSS `TRAUM_CSS`), `src/main.js` (`policy: POLICY` an `traumRoutes`)
- Test: `test/traum-web.test.js`

**Interfaces:**
- Consumes:
  - `parseReport` (Task 2)
  - `diffHtml` (Task 3)
  - `traum.changeOf`, `traum.maskName`, `traum.maskedWorklog` (Task 1 bzw. vorhanden)
  - `index.resolveLink(slug) -> path|null`
  - `policy.sensitivityOf`
  - `renderMarkdown(text, { links })` mit dem Link-Resolver der Notizseite. Wie die Notizseite ihn baut, steht in `src/web/http.js` bei `notePage`.
- Produces:
  - `traumRoutes({ traum, index, editor, vaultPath, policy, logger, now })`
  - `renderCard(ctx, report, run) -> string`, intern.

Die Karte enthält:

| Teil | Inhalt |
|---|---|
| Kopf | „Traum vom TT.MM.JJJJ“, Pill „ungesehen“, falls zutreffend |
| `warnings` | als Hinweiszeilen |
| `summary` | als Absatz |
| `counts` | als Chips (`<span class="chip">`) |
| `meta` | als kleine Zeilen, Wikilinks über `renderMarkdown` klickbar |
| Abschnitt „Was sich geändert hat“ | je Änderung eine Zeile: Art-Chip, Seitentitel als Link `/notiz?pfad=<encodeURIComponent(path)>` (nur bei bestandener Policy-Prüfung aus den Global Constraints, sonst Text), Grund. Bei vorhandenem `changeOf` dazu `<details><summary>Änderung ansehen</summary>…diffHtml…</details>`, mit Hinweis „seit dem Traum geändert“ bei `changedSince`. Ist der Lauf rückgängig gemacht, nur der Vermerk „rückgängig gemacht“. |
| „💭 Ideen“, „⏳ Seit über 14 Tagen offen“ | über `renderMarkdown`, Links klickbar |
| `<details>` „Verworfen (n)“ | die Zeilen des Abschnitts `Verworfen`; n ist die erste Zahl der Zeile „N Erkenntnisse verworfen“, sonst die Zeilenzahl |
| `<details>` „Technisches“ | `worklogHtml(traum.maskedWorklog(runId))` plus `Lauf <runId> · n Dateien · <Zustand>` |
| Fuß | Rückgängig-Formular des Laufs wie bisher, nur wenn der Lauf existiert und nicht `restoredAt` hat |

  - **Seite `/traeume`:** Sperre und Stand mit dem Startknopf wie bisher, aber ohne den Worklog des letzten Laufs. Läuft ein Traum, bleibt sein Live-Worklog im Stand. Dann die Karte des neuesten Berichts. Darunter `<h2>Frühere Träume</h2>`, eine Liste aus Datum (Link `/traeume/<name>`), Zahlenzeile (`counts` mit ` · `) und der Pill „ungesehen“. Die Liste ist auf `SEEN_SHOWN` gekürzt wie bisher. Läufe ohne Bericht stehen dort als „Lauf <id>, ohne Bericht“ mit Rückgängig-Formular.
  - **Seite `/traeume/<name>`:** dieselbe Karte, dazu `← alle Träume`.
  - **„gesehen“:** Eine Karte zu einem ungesehenen Bericht setzt `gesehen` per GET, auf beiden Seiten, mit derselben Fehlerbehandlung wie heute in `detail`.
  - **Leer:** Ohne Bericht zeigt die Seite „Noch kein Traum.“

- [ ] **Step 1: Failing tests** (im bestehenden `withTraum`-Gerüst; der Fake-`traum` bekommt `changeOf`)
  - `Übersicht zeigt den neuesten Bericht als Karte`: Der Body hat Zusammenfassung, Chips und den Seitenlink `/notiz?pfad=wiki%2Fconcepts%2F…`; die Seite liegt im Test-Index.
  - `Änderung ansehen zeigt den Vergleich`: Der Fake liefert `{ before: 'a\n', now: 'b\n', created: false, changedSince: false, restored: false }` → `class="diff"` und `class="del"` sind enthalten.
  - `Hinweis bei Handänderung`: `changedSince: true` → `seit dem Traum geändert`.
  - `rückgängig gemachter Lauf`: `restored: true` → `rückgängig gemacht`, kein `class="diff"`, kein Rückgängig-Formular für diesen Lauf.
  - `Lauf ohne Snapshot`: Ein Bericht mit `lauf`, der in `status().runs` fehlt, ergibt eine Karte ohne `Änderung ansehen` und ohne Rückgängig, Status 200.
  - `vertrauliche Seite ohne Link und Vergleich`: Die Policy mit `sensitive: { 'wiki/geheim': 'privat' }` ergibt für eine Änderung dort weder `/notiz?pfad=` noch `Änderung ansehen`.
  - `Übersicht setzt gesehen, HEAD nicht`: GET `/traeume` → Der neueste ungesehene Bericht hat danach `gesehen: <heute>`. Ein HEAD ändert nichts.
  - `Frühere Träume verlinken die Einzelseite`
  - Bestehende Tests der Seite an die neue Struktur anpassen, ohne ihren Zweck aufzugeben (Rückgängig, Sperre, Maskierung, Kürzung).
- [ ] **Step 2:** `node --test test/traum-web.test.js` → scheitert.
- [ ] **Step 3:** Umsetzen. CSS in `TRAUM_CSS`:
  - Karte mit Rahmen wie andere Karten im Cockpit
  - `.diff` monospace, `del` rötlich mit `−`, `add` grünlich mit `+`, `gap` gedämpft
  - mobil voll breit, horizontal scrollbar
- [ ] **Step 4:** Ganze Suite: nur die 3 bekannten Fehlschläge.
- [ ] **Step 5:** Commit `feat(traum): Karte mit Änderungen, Vorher/Nachher und Rückgängig`
