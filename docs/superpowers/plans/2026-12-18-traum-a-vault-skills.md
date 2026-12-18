# Traum, Teil A: vault-skills (Widerspruch tolerieren, Konsolidierung, /brücke) – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `mycel.py` kennt bewusst tolerierte Widersprüche und echte Konsolidierungskandidaten; der Altbestand an keep_both-Entscheidungen ist migriert; die Vault-Brücke heißt `/brücke`.

**Architecture:** Neue Relation `tolerates [[ziel]]` (eine Seite akzeptiert den Widerspruch zu `ziel`); der Lint überspringt `contradicts`-Paare, wenn eine Seite des Paars die andere toleriert. Die Kategorie `consolidation` meldet statt Sammel-Tags Entwürfe ohne Entscheidung. Ein einmaliger Befehl überträgt alle heute gemeldeten Widersprüche als toleriert (alle sind laut Lints vom 06.12. und 17.12.2026 keep_both-Entscheidungen).

**Tech Stack:** Python 3 (nur Standardbibliothek), `tools/tests/test_mycel.py` (unittest).

**Spec:** `vault-cockpit/docs/superpowers/specs/2026-12-18-traum-design.md` (Abschnitte „Bestehende Entscheidungen übernehmen“, „Änderungen außerhalb des Cockpits“).

## Global Constraints

- Repo `~/dev/personal/vault-skills`. **Vorher:** Der Arbeitsbaum steht auf `feat/mycel-index-auto` mit fremden, nicht committeten Änderungen (u. a. `tools/mycel.py`, `skills/traum/`). Nicht anfassen; Ruben fragen, ob dieser Stand erst gemergt wird. Teil A startet von aktuellem `main` auf Branch `feat/vcp-156-tolerates`.
- `mycel.py` bleibt nur Standardbibliothek.
- Texte und Kommentare deutsch mit echten Umlauten; Bezeichner, Datei- und Ordnernamen ASCII.
- Jede Frontmatter-Änderung des Werkzeugs geht durch den bestehenden Audit-Trail (`wiki/.mycel/audit.jsonl`, `revert`).
- Commits enden mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; Kennung VCP-156 im Body.

## Review Focus

1. Paar, bei dem nur **eine** Seite `tolerates` trägt → Lint schweigt für beide Richtungen.
2. `tolerates` auf eine Seite, die es nicht gibt → Befund in `relations` („zeigt auf fehlende Seite“), wie bei anderen Typen.
3. Widerspruchsblock im Body (`**Widerspruch:** … ungelöst`) ohne `contradicts`-Relation → Migration ersetzt nur das Wort „ungelöst“ in diesem Block, sonst nichts im Body.
4. Migration zweimal laufen lassen → zweiter Lauf ändert nichts (idempotent).
5. Entwurf mit `created` als unquotiertem Datum oder ganz ohne `created` → kein Absturz, ohne Datum nicht gemeldet.

---

### Task A1: Relation `tolerates` und Lint

**Files:**
- Modify: `tools/mycel.py` (`RELATION_TYPES`, `lint()` Abschnitt Konflikte, ca. Z. 648–656)
- Test: `tools/tests/test_mycel.py`

**Interfaces:**
- Produces: Relationstyp `tolerates`; Hilfsfunktion `tolerated(v, a, b) -> bool` (True, wenn Seite `a` `tolerates [[b]]` trägt oder `b` `tolerates [[a]]`).

- [ ] **Step 1: Failing tests** `test_lint_skips_tolerated_contradiction` (A `contradicts [[b]]`, B `tolerates [[a]]` → `conflicts == []`), `test_lint_reports_untolerated_contradiction` (ohne `tolerates` → 1 Befund), `test_tolerates_missing_target_is_relation_finding`.
- [ ] **Step 2:** `python3 -m unittest tools/tests/test_mycel.py -k tolerat` → FAIL.
- [ ] **Step 3:** `tolerates` in `RELATION_TYPES`; im Konfliktzweig `if rtype == "contradicts" and t in v.pages and not tolerated(v, pg.slug, t)`.
- [ ] **Step 4:** Tests → PASS; ganze Suite grün.
- [ ] **Step 5: Commit** `mycel.py: Relation tolerates schaltet bekannte Widersprüche stumm (VCP-156)`

### Task A2: Konsolidierung meldet Entscheidungsbedarf statt Sammel-Tags

**Files:**
- Modify: `tools/mycel.py` (`lint()`, Block „Tag ohne Konzeptseite“ ca. Z. 667–673; `cfg`-Defaults)
- Test: `tools/tests/test_mycel.py`

**Interfaces:**
- Produces: Befund `{"kind": "Entwurf ohne Entscheidung", "page": rel, "created": "JJJJ-MM-TT", "tage": int}` in `consolidation`; Schwelle `cfg["draft_decision_days"] = 30`.

- [ ] **Step 1: Failing tests** `test_consolidation_no_tag_findings` (Tag an 6 Sources, keine Seite → kein Befund), `test_consolidation_reports_old_draft` (`status: draft`, `created` vor 31 Tagen → Befund mit `tage == 31`), `test_consolidation_ignores_young_or_undated_draft`.
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Tag-Block entfernen; Entwurfs-Block ergänzen („fehlende Seite“ bleibt).
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Commit** `mycel.py: Konsolidierung meldet alte Entwürfe statt Sammel-Tags (VCP-156)`

### Task A3: Einmalige Migration `tolerate-existing`

**Files:**
- Modify: `tools/mycel.py` (neuer Unterbefehl)
- Test: `tools/tests/test_mycel.py`

**Interfaces:**
- Produces: `mycel.py tolerate-existing <vault> [--apply] --note "<text>"` → JSON `{"pairs": n, "blocks": m, "op": "<op-id>"|null}`. Dry-Run ohne `--apply`.

- [ ] **Step 1: Failing tests** `test_tolerate_existing_marks_all_reported_pairs` (zwei Paare → je Seite `tolerates [[andere]]`, danach `lint` ohne Konflikte), `test_tolerate_existing_rewrites_open_block_word` (`ungelöst` → `bewusst offen (keep_both)` nur im Widerspruchsblock), `test_tolerate_existing_idempotent`, `test_tolerate_existing_revertable` (`revert <op>` stellt `relations` wieder her).
- [ ] **Step 2:** → FAIL.
- [ ] **Step 3:** Implementieren über die Konfliktliste aus `lint()`, Frontmatter über den vorhandenen Schreibweg mit Audit; Body-Änderung des Blocks ebenfalls im Audit (Vorher-Text).
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Dry-Run auf RNotes: `python3 tools/mycel.py tolerate-existing /Users/rubeen/rnotes` → erwartet ≈ 86 Paare, 5 Blöcke. Zahlen in den PR.
- [ ] **Step 6: Commit** `mycel.py: tolerate-existing überträgt keep_both-Entscheidungen (VCP-156)`

### Task A4: Lint-Skill schreibt `tolerates`, Schema dokumentiert

**Files:**
- Modify: `skills/wiki-lint/SKILL.md` (Aktion `keep_both` → `tolerates [[andere]]` auf beide Seiten), `skills/wiki/SKILL.md` (Relationstypen inkl. `tolerates`, `refines`/`refined-by`; neuer Abschnitt „Traum“: nachts im Cockpit, Bericht `_System/traeume/`, Rückgängig auf der Cockpit-Seite „Träume“; `heal` bleibt beim SessionStart-Hook).

- [ ] **Step 1:** Texte ändern. **Step 2:** `grep -n keep_both skills/wiki-lint/SKILL.md` zeigt die neue Anweisung. **Step 3: Commit** `Skills: keep_both schreibt tolerates, Abschnitt Traum (VCP-156)`

### Task A5: `/traum` → `/brücke`

**Files:**
- Rename: `skills/traum/` → `skills/bruecke/` (Name im Frontmatter `brücke`, Trigger „/brücke“, „Brücke“, „Wissen rüberholen“; „träumen“ entfällt als Trigger)
- Modify: Texte in `skills/bruecke/SKILL.md`, `skills/bruecke/scripts/traum-kandidaten.py` → `bruecke-kandidaten.py`, `skills/wiki-lint/SKILL.md` (Hinweis „/traum“ in `partner` und Traum-Vorschläge), `mycel.py` (Befundtext „Kandidaten für /brücke“), README.
- Vault-Seite (kein Git, nach dem Merge): Symlink `~/rnotes/.claude/skills/traum` und das Gegenstück in `~/wnotes` auf `bruecke` umstellen; in beiden `CLAUDE.md` die Parameter `traum_partner`/`traum_policy` in `bruecke_partner`/`bruecke_policy` umbenennen (Werte bleiben); Inbox-Ordner `00-inbox/traum/` → `00-inbox/bruecke/` in beiden Vaults (Backlinks danach greppen, `move_note` aktualisiert sie nicht). Die Policy-Datei `_System/traum-policy.md` bleibt unter ihrem Namen (das Cockpit liest sie, Teil B).

- [ ] **Step 1:** Umbenennen und Texte. **Step 2:** `grep -rn "/traum\b\|traum_" skills tools README.md` → nur noch historische Log-Erwähnungen. **Step 3: Commit** `Brücke statt Traum: Skill umbenannt (VCP-156)`. **Step 4:** PR öffnen, nach Merge die Vault-Seite erledigen und `ls -la ~/rnotes/.claude/skills/bruecke` prüfen.
