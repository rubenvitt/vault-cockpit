# Dokumente: Umsetzungsplan (VCP-154)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. TDD je Task, `npm test` muss am Ende jedes Tasks grün sein.

**Spec:** `docs/superpowers/specs/2026-12-14-dokumente-design.md`

## Global Constraints

- Node ≥ 22 lokal (Tests), ESM, `node:test`, zod v4, keine neuen Dependencies außer wenn unvermeidbar.
- Texte für Nutzer Deutsch mit echten Umlauten; Code/Identifier englisch, Stil wie Umgebung (Kommentare dürfen deutsch sein wie im Repo).
- Krypto nur über WebCrypto (`globalThis.crypto.subtle`), in Node und Browser derselbe Code.
- Niemals privaten Schlüssel, PRF-Ausgabe oder Wiederherstellungsschlüssel an den Server schicken oder loggen.
- CSP bleibt strikt (keine Inline-Skripte/Styles).
- Pfade für Notizen nur über `editor.create` mit derselben Policy-Prüfung wie `vault_create` in `main.js`.

---

### Task 1: Krypto-Modul, Schlüsselbund, Eingang/Ablage

**Files:**
- Create: `src/web/static/dokumente-crypto.js` (isomorph, setzt `globalThis.VcDokumente`)
- Create: `src/dokumente/crypto.js` (Node-Wrapper: importiert obiges, exportiert die Funktionen)
- Create: `src/dokumente/keyring.js` (`createKeyring({ file })`: `get()`, `isSetUp()`, `setup(body)`, `addPasskey(wrap)`, `removeWrap(id)`, Formprüfung → `KeyringError`)
- Create: `src/dokumente/store.js` (`createDocumentStore({ dir, secretBox, keyring, now })`: `addToInbox({name,type,data,source})`, `listInbox()`, `readInbox(id)` → `{meta, data}`, `discard(id)`, `seal(id)` → verschlüsselt Original mit Public Key in `ablage/<id>.vcdok` und löscht Eingang, `storeDirect({name,type,data})` → id, `readSealed(id)` → Buffer, `purge(maxAgeDays=14)`; Typ-/Größenprüfung 25 MB; IDs zufällig 16 Byte base32/hex, strikt validiert gegen Pfad-Tricks)
- Create: `src/dokumente/extract.js` (`extractText({type,data}, {offset, limit})` über `unpdf` wie `src/lesen/pdf.js`; Text-Dateien direkt; Bilder → `null`)
- Test: `test/dokumente-crypto.test.js`, `test/dokumente-keyring.test.js`, `test/dokumente-store.test.js`

Akzeptanz: Roundtrip encrypt/decrypt; falscher Schlüssel/verändertes Chiffrat → Fehler; Wrap/Unwrap mit PRF-Bytes und Recovery-Code; Recovery-Code-Format; Keyring lehnt JWK mit `d` ab; Store: Eingang → seal → Datei ist nicht im Klartext (Datei enthält Teststring nicht), Eingang weg; purge löscht Alte; ungültige IDs (`../x`) abgelehnt.

### Task 2: MCP-Werkzeuge, Notiz, Fristen nach Zunder

**Files:**
- Create: `src/dokumente/note.js` (`renderDocumentNote({...})` → Markdown mit YAML-Frontmatter laut Spec; sauberes YAML-Quoting; `parseDeadlines(frontmatter)`)
- Create: `src/dokumente/service.js` (`createDocumentService({ store, keyring, editor, policy, index, zunder, publicUrl, now })`: `inbox()`, `read(id, {offset})`, `file(id, {title, folder, category, area, fields, summary, deadlines, tags, replaces})`, `discard(id)`, `deadlines({until})`)
- Modify: `src/mcp/server.js` (5 Werkzeuge unter `vault:edit`; `dokument_lesen` liefert bei Bildern `{type:'image', data, mimeType}`)
- Modify: `src/main.js` (Store, Keyring, Service erzeugen; Daten unter `dirname(COCKPIT_SETTINGS_FILE)`; stündliches `purge`; an MCP-Handler übergeben; nicht an den „Planter“)
- Test: `test/dokumente-note.test.js`, `test/dokumente-service.test.js`, `test/e2e-mcp.test.js` (Werkzeugliste + ein Durchlauf einsortieren mit Fake-Zunder)

Akzeptanz: einsortieren schreibt Notiz im gewählten Ordner, legt Zunder-Aufgaben mit `clientRef dokument:<id>:<n>` und `due = datum − vorlauf`, Bereich über `listStructure`; ohne Schlüsselbund klare Fehlermeldung, nichts passiert; ohne Zunder Notiz trotzdem; verbotener Ordner abgelehnt; Eingang danach leer, Original verschlüsselt; `dokument_fristen` sortiert und filtert.

### Task 3: Web-Cockpit, Kurzbefehl-Endpunkt, Sicherung, Doku

**Files:**
- Create: `src/dokumente/http.js` (`documentRoutes({...})` → `{pages, actions, uploads, api}` analog `readingRoutes`; Seite `/dokumente`; Aktionen `/aktion/dokumente/hochladen` (multipart, 25 MB), `/aktion/dokumente/verwerfen`; JSON (Session + CSRF + Origin): `GET /dokumente/schluessel`, `POST /dokumente/schluessel` (Einrichten), `POST /dokumente/schluessel/passkey`, `DELETE /dokumente/schluessel/<wrapId>`, `GET /dokumente/datei/<id>` (Chiffrat, `cache-control: no-store`))
- Create: `src/dokumente/api.js` (Token-Endpunkt `POST /dokumente/hochladen`, Recht `dokumente`, eigener Body-Reader mit Limit)
- Create: `src/web/static/dokumente.js` (WebAuthn PRF: `navigator.credentials.create/get` mit `extensions.prf.eval.first`, Einrichten, Entsperren per Passkey oder Recovery, Öffnen als Blob-URL, Passkey hinzufügen/entfernen)
- Modify: `src/web/http.js`, `src/web/layout.js` (assets), `src/http/app.js`, `src/main.js`, `src/cockpit/tokens.js` + `src/web/settings-json.js` (Recht `dokumente`), Einstellungsseite (Link), Befehlspalette (`ui.js`, `PALETTE_PAGES`), `src/cockpit/backup.js` (`dokumente-schluessel.json`)
- Modify: `README.md` (Abschnitt „Dokumente“, `/data`-Tabelle, Host-Backup von `/data/dokumente`), `docs/roadmap.md` (ein Absatz)
- Test: `test/dokumente-web.test.js` (Seite braucht Login, Upload landet im Eingang, Keyring-Setup per JSON, Datei-Endpunkt liefert Chiffrat, CSRF/Origin), `test/dokumente-api.test.js`, `test/backup.test.js` ergänzen

Akzeptanz: alle Tests grün; CSP-Test grün; Seite rendert ohne Schlüsselbund den Einrichten-Teil.
