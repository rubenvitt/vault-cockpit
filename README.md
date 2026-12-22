# Laterne

Laterne ist die Oberfläche; Repo, Paket, Container, Bundle-ID (`dev.rubeen.cockpit`), URL-Schema und MCP-Server heißen
technisch weiter `vault-cockpit`, `cockpit` und `vault-mcp`. So bleiben Anmeldungen, Sync und Verknüpfungen gültig.

Remote-MCP-Server, der Claude (claude.ai, Claude Desktop, Claude Code) Zugriff
auf einen Obsidian-Vault gibt: lesen, neue Notizen im Posteingang anlegen und
bestehende Notizen gezielt bearbeiten. Reiner OAuth-Resource-Server: [Pocket ID](https://pocket-id.org)
ist der Authorization Server, Claude weist sich per CIMD aus.

Hervorgegangen aus `vault-mcp`; wächst zum Cockpit rund um den Vault (Sync, Capture,
Konnektoren, Web-UI) — siehe [docs/roadmap.md](docs/roadmap.md).

## Was er kann

Alle Lesewerkzeuge verlangen den Scope `vault:read`.

| Werkzeug | Zweck |
|---|---|
| `vault_search` | Hybride Suche (Volltext + Bedeutung + Link-Graph) oder reine Volltextsuche, mit Filtern auf Tag, Ordner und Frontmatter-Typ |
| `vault_similar` | Inhaltlich ähnliche Notizen, mit Markierung, ob schon verlinkt |
| `vault_graph` | Graph um eine Notiz: Links, ähnliche Notizen, Zunder-Aufgaben, Termine |
| `vault_read` | Notiz vollständig lesen, mit Fortsetzung bei sehr langen Notizen |
| `vault_list` | Ordner auflisten, zur Orientierung |
| `vault_links` | Backlinks und ausgehende Links einer Notiz |
| `vault_stats` | Kennzahlen des Vaults, Zustand des Syncs und des Index |
| `vault_capture` | Neue Notiz im Capture-Ordner ablegen (Scope `vault:capture`) |
| `vault_edit` | Exakte Textstelle in einer Notiz ersetzen oder löschen (Scope `vault:edit`) |
| `vault_append` | Text am Notizende oder unter einer Überschrift anhängen (Scope `vault:edit`) |
| `vault_set_frontmatter` | Einzelne Frontmatter-Felder setzen oder entfernen (Scope `vault:edit`) |
| `vault_move` | Notiz in einen Ordner verschieben, optional umbenennen, etwa zum Leeren der Inbox; nie in oder aus vertraulichen Ordnern; Links, die danach ins Leere zeigen, nennt es oder schreibt sie mit `update_links` gleich um (Scope `vault:edit`) |
| `vault_journal` | Arbeitsblock ans Session-Journal `_System/journal/<sphäre>/<tag>.md` anhängen, legt die Tagesdatei bei Bedarf an (Scope `vault:edit`) |
| `dokument_eingang` | Offene Uploads der [Dokumente](#dokumente) (ID, Name, Typ, Größe, Alter) und ob ein Schlüsselbund eingerichtet ist (Scope `vault:edit`) |
| `dokument_lesen` | Inhalt eines Uploads: Text (PDF-Textebene, mit `offset`) oder das Bild; gescannte PDFs und HEIC mit Hinweis (Scope `vault:edit`) |
| `dokument_einsortieren` | Upload einsortieren: Original verschlüsseln, Notiz mit Kerninfos (`type: dokument`) anlegen, Fristen als Zunder-Aufgaben, Eingang leeren (Scope `vault:edit`) |
| `dokument_verwerfen` | Upload aus dem Eingang löschen (Scope `vault:edit`) |
| `dokument_fristen` | Kommende Fristen aus allen Dokument-Notizen, sortiert, optional bis zu einem Datum (Scope `vault:edit`) |

## Betrieb

Das Image baut GitHub Actions bei jedem Push auf `main`:
`ghcr.io/rubenvitt/vault-cockpit:latest` (zusätzlich `:<commit-sha>`).

1. `docker-compose.example.yml`, `.env.example`, `sync.env.example` und
   `policy.example.json` neben den Stack kopieren (ohne `.example`) und anpassen.
   Die Ordner `data`, `sync-config` und `sync-status` anlegen und uid 1000 geben
   (`mkdir -p data sync-config sync-status && chown 1000:1000 data sync-config sync-status`).
2. In Pocket ID unter *Allowed metadata document URLs*
   `https://claude.ai/oauth/mcp-oauth-client-metadata` freischalten und eine API
   mit der Resource `<PUBLIC_URL>/mcp` anlegen. An der API CIMD-Clients zulassen
   und die Berechtigungen `vault:read` (alle Lesewerkzeuge), `vault:capture` und
   `vault:edit` anlegen, jede mit Freigabe für CIMD-Clients. Fehlt eine davon,
   lehnt Pocket ID das Verbinden mit `invalid_scope` ab, weil Claude alle drei
   anfordert. Ein bestehender Connector behält die Scopes seiner ersten Anmeldung
   und muss nach einer Änderung in Claude neu verbunden werden.
3. Sync einrichten (siehe [Sync](#sync)), dann `docker compose up -d` und in
   Claude einen Connector auf `<PUBLIC_URL>/mcp`.

Im Deployment steht nur, was vor der ersten Anmeldung gebraucht wird. Alles
andere (Zunder, Brücke, Capture- und Such-Tokens, Mail, Embeddings, Kalender,
Anzeige) stellt man nach dem Login im Web-Cockpit unter **Einstellungen** ein;
das Sitzungs-Secret erzeugt der Dienst selbst.

| Variable | Bedeutung |
|---|---|
| `PUBLIC_URL` | öffentliche Adresse, Pflicht |
| `OIDC_ISSUER` | Pocket-ID-Issuer, Pflicht |
| `ALLOWED_SUBJECTS` | Pocket-ID-`sub`-Werte mit Zugriff, Pflicht |
| `WEB_CLIENT_ID`, `WEB_CLIENT_SECRET` | OIDC-Client des [Web-Cockpits](#web-cockpit); ohne `WEB_CLIENT_ID` gibt es keine Oberfläche und damit keine Einstellungen |
| `APP_TEAM_ID`, `APP_BUNDLE_ID` | Apple-Team und Bundle-ID der [iOS-App](#ios-app-login-und-app-api) für `/.well-known/apple-app-site-association`, Standard `H95J852PKP` und `dev.rubeen.cockpit` |

Betrieb und Pfade im Container (die Compose-Datei setzt sie, sonst passen die Standards):

| Variable | Bedeutung |
|---|---|
| `POLICY_FILE` | Pfad zur Policy (vertrauliche Ordner, Ausschlüsse) |
| `VAULT_PATH`, `INDEX_DB`, `VECTOR_DB`, `CAPTURE_FOLDER` | Pfade, Standard `/vault`, `/data/index.db`, `/data/vectors.db`, `inbox` |
| `REINDEX_INTERVAL_MIN` | Abstand der vollen Index-Neuaufbauten und der Brückenrunden, Standard 15 (Netz neben der Dateibeobachtung) |
| `SYNC_ADAPTER` | nur noch Standard für **Einstellungen → Sync**: `obsidian-headless` (Standard), `cockpit` ([eigener Sync](#eigener-sync-im-aufbau)) oder `none` (keine Dateibeobachtung, kein Sync-Status) |
| `SYNC_STATUS_FILE` | Statusdatei des Sync-Sidecars, z. B. `/sync-status/sync.json` |
| `CAPTURE_STATE_FILE` | Merkzettel gegen doppelte Aufgaben, Standard `/data/capture-state.json` |
| `CLAUDE_CODE_OAUTH_TOKEN` | Abo-Token aus `claude setup-token` (ein Jahr gültig) für [Folgen](#lesen) „Podcast“ und „Report“, auch zu einem Thema mit Recherche im Vault und Internet; ohne gibt es nur „Vorlesen“. `ANTHROPIC_API_KEY` reicht das Cockpit bewusst nicht an die CLI weiter |
| `FOLGEN_DIR` | Folgen (MP3 und Stand), Standard `/data/folgen` |
| `FRAGEN_DIR` | Gespräche unter [Fragen](#fragen-an-den-vault), Standard `/data/fragen` |
| `TTS_CACHE_DIR`, `TTS_CACHE_MB` | Cache der [Stimme vom Server](#lesen) (ein MP3 je Satz), Standard `/data/tts-cache` und 500 MB; darüber fliegen die am längsten nicht gehörten Sätze |
| `WORKTIME_URL`, `WORKTIME_TOKEN` | Adresse von r-worktime und dessen API-Token (dort unter **Einstellungen → Erfassung & API**); mit beiden schickt das Cockpit die [Journal-Tage](#journal) an r-worktime, ohne bleibt es aus |

**Übergang für ältere Deployments:** `CAPTURE_TOKEN`, `ZUNDER_URL`/`ZUNDER_TOKEN`,
`ZUNDER_BRIDGE`/`ZUNDER_BRIDGE_TAG`, `OBSIDIAN_VAULT_NAME`, `COCKPIT_TZ`,
`MAIL_JMAP_TOKEN`/`MAIL_ALLOWED_SENDERS`/`MAIL_MAILBOX`/`MAIL_DONE_MAILBOX`/`MAIL_POLL_MIN`
und `EMBED_URL`/`EMBED_MODEL` wirken weiter, solange das passende Feld in den
Einstellungen leer ist; die Einstellungsseite zeigt dann „aus der Umgebung“.
`CAPTURE_TOKEN` gilt neben den angelegten Capture-Tokens weiter. Ist alles in den
Einstellungen eingetragen (und die Kurzbefehle mit einem neuen Capture-Token
importiert), können die Variablen aus dem Deployment raus.

**Vorlesen aus der Umgebung:** `ELEVENLABS_API_KEY` schaltet die Stimme von
ElevenLabs ein, `ELEVENLABS_VOICE_ID` und `ELEVENLABS_MODEL` wählen Stimme und
Modell (Standard „George“ `JBFqnCBsd6RMkjVDRZzb` und `eleven_multilingual_v2`),
`TTS_PROVIDER=geraet` schaltet sie trotz Key ab. Wie oben gilt das, solange das
Feld unter **Einstellungen → Vorlesen** leer ist; so kann der Key auch aus einem
Secret-Store ins Deployment kommen, statt in `cockpit-settings.json` zu liegen.

### Sicherung von `/data`

Unter `/data` liegen zwei Sorten Dateien. `index.db` und `vectors.db` baut das
Cockpit beim Start selbst neu auf (die Vektoren dauern auf der CPU eine Weile).
Die übrigen lassen sich nicht neu bauen, ohne sie ist alles neu einzurichten:

| Datei | Inhalt |
|---|---|
| `cockpit-settings.json` | alle Einstellungen: Kalender mit Adressen und Passwörtern, Zunder-Zugang, Brücke, Mail-Token, Embeddings, Vorlesen (ElevenLabs-Key), Anzeige |
| `api-tokens.json` | API-Tokens für Kurzbefehle, Funke und Suche (nur Hashes; fehlen sie, müssen alle Kurzbefehle neue Tokens bekommen) |
| `capture-state.json` | Merkzettel von Capture und Brücke (keine doppelten Aufgaben, zuletzt gesehene Checkbox-Stände) |
| `session-secret` | Secret des Sitzungs-Cookies (bei gesetztem `SESSION_SECRET` ohne Bedeutung) |
| `fragen/` | Gespräche unter [Fragen](#fragen-an-den-vault), je eins als JSON; ohne sind sie weg, sonst nichts |
| `folgen/` | erzeugte [Folgen](#lesen) als MP3 mit `folgen.json` (solange eine entsteht, auch Skript und Recherche); fehlen sie, lassen sie sich neu erzeugen, das kostet aber noch einmal Zeichen bei ElevenLabs |
| `lesestapel.db` | [Lesestapel](#lesen): gespeicherte Artikel samt Text, Markierungen, Feeds (SQLite) |
| `credentials-key` | Schlüssel für die Zugangsdaten privater Feeds in `lesestapel.db` und für den Eingang der [Dokumente](#dokumente) (beim ersten Start erzeugt; fehlt er, müssen die Zugangsdaten neu eingegeben werden, offene Uploads sind dann unlesbar) |
| `dokumente-schluessel.json` | Schlüsselbund der [Dokumente](#dokumente): öffentlicher Schlüssel, privater nur verpackt (je Passkey und einmal mit dem Wiederherstellungsschlüssel); fehlt er, lassen sich die Originale nicht mehr öffnen |
| `dokumente/` | `eingang/` (offene Uploads, höchstens 14 Tage) und `ablage/` (die verschlüsselten Originale, `<id>.vcdok`); **nur im Host-Backup**, die Sicherung im Cockpit enthält nur den Schlüsselbund |

Die Obsidian-Anmeldung des Sync-Sidecars liegt nicht hier, sondern in
`./sync-config`; fehlt sie, einmal neu anmelden (siehe [Sync](#sync)).

**Am einfachsten** sichert der Host das Verzeichnis `./data` mit seinem
Backup-Job (restic, Kopia, Snapshots des Volumes). Wiederherstellen heißt dann:
Dateien zurückkopieren, `chown 1000:1000`, Container starten. `lesestapel.db`
ist eine SQLite-Datei, die der Dienst offen hält: Eine Dateikopie mitten in einem
Schreibvorgang kann unbrauchbar sein. Für das Host-Backup (VCP-64) deshalb einen
Snapshot des Volumes nehmen, vorher `sqlite3 data/lesestapel.db ".backup data/lesestapel.bak"`
laufen lassen oder zusätzlich die Sicherung im Cockpit ziehen. `dokumente/ablage`
muss ins Host-Backup: Die Originale der [Dokumente](#dokumente) sind zu groß für die
Sicherung im Cockpit (32 MB) und stehen nirgends sonst.

**Ohne Host-Backup** gibt es die Sicherung im Cockpit: **Einstellungen →
Sicherung**, eine Passphrase mit mindestens 12 Zeichen zweimal eingeben,
„Sicherung herunterladen“. Die Datei `cockpit-sicherung-JJJJ-MM-TT.json` enthält
die Dateien oben, verschlüsselt mit AES-256-GCM und einem Schlüssel aus der
Passphrase (scrypt, N = 2^17, r = 8, p = 1, zufälliges Salt). Im Klartext stehen
nur Format, Version, Zeitpunkt und die Parameter; eine Änderung daran fällt beim
Öffnen auf. Ohne die Passphrase ist die Datei wertlos, also beides getrennt
aufbewahren (Passphrase im Passwortmanager). Die Sicherung ist ein Schnappschuss:
nach neuen Kalendern oder Tokens eine neue ziehen. Den Lesestapel nimmt sie als
konsistente Kopie der laufenden Datenbank (`VACUUM INTO`) auf, gzip-gepackt. Eine
Sicherung darf bis zu 32 MB groß sein (vorher 8 MB); das reicht gepackt für einige
tausend Artikel. Wird sie größer, lehnt das Cockpit ab, dann hilft nur das Host-Backup.

Nach einem Verlust von `/data`:

1. Leeres `data` anlegen und uid 1000 geben (wie bei der Einrichtung). `.env`,
   Policy und Pocket ID bleiben, wie sie sind.
2. `docker compose up -d`, im Web-Cockpit anmelden. Das Cockpit ist jetzt
   **leer**: keine Einstellungen gespeichert, keine API-Tokens. Die
   Einstellungsseite weist dann auf die Sicherung hin.
3. **Einstellungen → Sicherung → Wiederherstellen**: Datei wählen, Passphrase
   eingeben. In ein leeres Cockpit geht das direkt; ist schon etwas eingestellt,
   nur mit dem Haken „Vorhandenes ersetzen“. Erst wird die ganze Sicherung
   geprüft, dann jede Datei atomar und nur für den Dienst lesbar geschrieben;
   was die Sicherung nicht enthält, bleibt liegen.
4. Das Cockpit fährt danach herunter und wird von Docker neu gestartet
   (`restart: unless-stopped` wie in `docker-compose.example.yml`; ohne diese
   Regel den Container von Hand starten). Weil das Sitzungs-Secret aus der
   Sicherung kommt, gilt die Anmeldung nicht mehr: neu anmelden. Das
   Wiederherstellen zählt außerdem die Generation von „Überall abmelden“ hoch,
   damit Sitzungen, die seit der Sicherung beendet wurden, nicht zurückkommen;
   jedes Gerät meldet sich also einmal neu an. Kalender,
   Zunder, Mail, Brücke und Kurzbefehle laufen mit dem alten Stand weiter,
   Index und Vektoren baut das Cockpit im Hintergrund neu auf.

### Sync

Den Vault-Ordner hält der Sidecar `vault-sync` aktuell: [Obsidian Headless](https://www.npmjs.com/package/obsidian-headless)
(`ob sync --continuous`) in einem eigenen Image `ghcr.io/rubenvitt/vault-cockpit-sync`,
dessen Tag die gepinnte Client-Version ist (`sync/Dockerfile`). Er teilt sich den
Vault-Ordner mit dem Cockpit und schreibt nebenbei eine Statusdatei. Das Cockpit
beobachtet den Ordner, liest geänderte Notizen einzeln neu ein und zeigt den Zustand
des Syncs in `vault_stats` (`synced`, `syncing`, `error`, `stale` …, letzter Abgleich,
letzter Fehler).

Einmalig:

1. Anmelden, das Token landet in `./sync-config`:
   `docker compose run --rm -it --entrypoint ob vault-sync login`
   (alternativ `OBSIDIAN_AUTH_TOKEN` in `sync.env` setzen).
2. Den Namen des Remote-Vaults nachsehen
   (`docker compose run --rm --entrypoint ob vault-sync sync-list-remote`) und als
   `VAULT_NAME` in `sync.env` eintragen. Beim ersten Start verknüpft der Sidecar
   den Ordner mit diesem Vault; danach ist `VAULT_NAME` ohne Wirkung.

**Umstieg vom Sync auf dem Host:** Es darf nur ein Sync pro Ordner laufen. Erst den
Host-Dienst stoppen und abschalten, dann den Sidecar starten:

```bash
systemctl --user disable --now obsidian-sync
docker compose up -d vault-sync
docker compose logs -f vault-sync   # bis „Fully synced“
```

Obsidian Headless sperrt den Ordner zusätzlich über `.obsidian/.sync.lock`; ein
zweiter Client auf demselben Ordner bricht mit „Another sync instance is already
running“ ab. Der Sidecar legt eine eigene Sync-Verknüpfung an, der erste Abgleich
vergleicht deshalb den ganzen Ordner (Konflikte nach `CONFLICT_STRATEGY`, Standard
`merge`).

**Client aktualisieren:** `OBSIDIAN_HEADLESS_VERSION` in `sync/Dockerfile` anheben.
Nach dem Merge baut CI das Image mit der neuen Version als Tag; danach den Tag in
der Compose-Datei des Servers nachziehen.

#### Eigener Sync (im Aufbau)

Der eigene Sync (VCP-13) soll Obsidian Sync ablösen: Das Cockpit ist selbst der
Sync-Server, die Geräte gleichen sich über `/sync/v1` mit dem Vault-Ordner auf dem
Server ab, ohne Sidecar. Fertig sind der Server (VCP-120), der Merge bei
Konflikten (VCP-122) und der Client als Obsidian-Plugin „Cockpit Sync“
(VCP-121, [`obsidian-plugin/`](obsidian-plugin/README.md)); Geräte im
Web-Cockpit, Verlauf, Verschlüsselung und der Umstieg folgen (VCP-123 bis VCP-126). Bis dahin bleibt
Obsidian Headless der Standard.

- Einschalten im Web-Cockpit unter **Einstellungen → Sync** („Eigener Sync“),
  den Sidecar `vault-sync` vorher stoppen (genau ein Sync pro Ordner). Der Wechsel
  wirkt ohne Neustart; solange der eigene Sync aus ist, antwortet `/sync/v1` mit 503.
- Jedes Gerät bekommt unter Einstellungen → API-Tokens einen eigenen Token mit dem
  Recht **Sync**; der Tokenname ist der Gerätename. Ein Sync-Token liest und
  schreibt den ganzen Vault, auch vertrauliche Ordner. Widerrufen wirkt sofort.
- Synchronisiert wird jede Datei außer versteckten Pfaden (`.obsidian`, `.trash`,
  `.git` …), bis 100 MB je Datei. Die Ausschlüsse der Policy gelten hier nicht,
  sie regeln nur den Index.
- Das Journal (`sync.db`) und frühere Fassungen bis 5 MB (`sync-blobs/`) liegen
  neben dem Index unter `/data`. Das Journal lässt sich aus dem Vault neu
  aufbauen, Geräte gleichen dann einmal komplett ab.

**Ohne Obsidian im Hintergrund** (VCP-152): Auf dem Desktop gleicht
[`desktop-sync/`](desktop-sync/README.md) den Ordner als launchd-Dienst ab,
auch wenn Obsidian geschlossen ist. Dort bleibt das Plugin aus.

**Schattenbetrieb** (VCP-133), solange noch Obsidian Sync abgleicht: unter
Einstellungen → Sync „Schattenbetrieb“ einschalten, der Sync bleibt Obsidian
Headless. Das Cockpit führt das Journal dann nur lesend mit (`/sync/v1` lehnt
Schreiben mit 403 ab), das Plugin im Modus „Nur vergleichen“ vergleicht den
Vault jedes Geräts mit dem Stand im Cockpit und meldet Abweichungen. Unter
**Zustand → Sync** steht je Gerät, was abweicht; länger als 10 Minuten offen
gilt als Störung. Der Bericht mit offenen und in den letzten 30 Tagen
aufgelösten Abweichungen lädt sich als Markdown oder JSON herunter
(`/zustand/sync-bericht.md`, `.json`), etwa um ihn vor dem Umstieg von Claude
auswerten zu lassen. Markdown zeigt je Gerät höchstens 500 aufgelöste
Abweichungen, JSON ist vollständig.

Protokoll (Bearer-Token, nur GET und POST):

| Aufruf | Zweck |
|---|---|
| `GET /sync/v1/state` | alle vorhandenen Dateien mit Hash, Größe, mtime und `seq`, dazu `cursor` |
| `GET /sync/v1/changes?since=<seq>[&wait=<s>]` | Änderungen danach, älteste zuerst, `hash: null` = gelöscht; bei `more` ab `cursor` weiter. Mit `wait` (höchstens 25 s) Long-Polling: Die Antwort wartet, bis sich etwas ändert |
| `GET /sync/v1/file?path=…[&hash=…]` | Inhalt als Bytes (`x-sync-hash`, `x-sync-seq`, `x-sync-mtime`); mit `hash` eine frühere Fassung |
| `POST /sync/v1/file?path=…&base=<hash>[&mtime=<ms>]` | Datei schreiben, Body = Bytes; `base` leer = neu |
| `POST /sync/v1/delete?path=…&base=<hash>` | Datei löschen |
| `POST /sync/v1/report` | Vergleichsbericht im Schattenbetrieb, JSON `{compared, diffs: [{path, kind, since}]}` |

`base` ist die Fassung (SHA-256), die das Gerät zuletzt vom Server kannte. Stimmt
sie mit dem Server überein, wird einfach geschrieben bzw. gelöscht. Sonst löst der
Server den Konflikt selbst, überschreibt aber nie etwas, und sagt in `resolution`,
was er getan hat:

| `resolution` | Fall | Ergebnis |
|---|---|---|
| `merged` | Markdown/Text, Änderungen berühren sich nicht | zeilenweiser 3-Wege-Merge, Frontmatter feldweise; `entry` ist das Ergebnis |
| `copy` | dieselben Zeilen oder dasselbe Feld verschieden geändert, Anhänge, Canvas | Server behält seine Fassung, die des Geräts liegt als `Notiz (Konflikt <Gerät> <Datum>).md` daneben (`copy`) |
| `restored` | auf dem Server gelöscht, auf dem Gerät geändert | Ändern gewinnt, die Datei ist wieder da |
| `kept` | auf dem Gerät gelöscht, auf dem Server inzwischen geändert | Ändern gewinnt, die Datei bleibt |

Weicht `entry.hash` danach von der Fassung auf dem Gerät ab, holt es die Datei neu.
Auch was das Cockpit selbst schreibt (Bearbeiten, Capture, Brücke), zählt dabei:
Der Server sieht vor jeder Prüfung auf die Platte. `409 {error: "conflict"}` kommt
nur noch, wenn sich die Datei genau während des Abgleichs ändert (erneut
versuchen); `409 {error: "case"}` heißt, der Pfad existiert schon in anderer Groß-
und Kleinschreibung (auf macOS und iOS wäre das dieselbe Datei).

### Journal

`POST /journal` nimmt Einträge des Journal-Mods `session-journal` aus Cloud-Sessions
an (Claude Code im Web) und hängt sie an `_System/journal/<privat|arbeit>/<YYYY-MM-DD>.md`
an, im selben Format wie lokal. Body wie das Werkzeug `vault_journal`:
`{titel, sphaere, projekt, kontext, punkte[], erkenntnis?, offen?, from, to?, session, kind?, source?}`
(Zeiten RFC 3339, `to` fehlt = jetzt). Gleiche Session mit gleicher Endzeit wird
nicht doppelt geschrieben (`200 {written:false, reason:"duplicate"}`), sonst `201`.
Offensichtliche Zugangsdaten werden maskiert.

Token: unter **Einstellungen → API-Tokens** mit dem Recht **Journal** anlegen. Er
kann nur `/journal`, `GET /journal` ist ein Verbindungstest.

Mit `WORKTIME_URL` und `WORKTIME_TOKEN` gehen die Tagesdateien der letzten 14 Tage an
`POST <WORKTIME_URL>/api/tracking/journal`, damit r-worktime die Sessions neben den
Zeitblöcken zeigen und als Kontext für Vorschläge nutzen kann. Geschickt wird nach jeder
Dateiänderung (5 s gesammelt) und im Abstand von `REINDEX_INTERVAL_MIN`, je Datei nur, wenn
sich die mtime geändert hat. r-worktime ersetzt je Tag und Sphäre alle Einträge. Ob es
klappt, zeigt **Zustand** unter „Journal → r-worktime“.

### Capture

Alles, was von außen kommt, landet an einer Stelle: als neue Notiz im
Capture-Ordner (`CAPTURE_FOLDER`) oder, mit `!` am Anfang, als Aufgabe in der
**Zunder-Inbox**. Aufgaben legt das Cockpit nicht selbst ab, es leitet sie an
Zunder weiter (MCP-Werkzeug `create_task`). Dafür in der Zunder-Web-UI unter
**Tokens** einen API-Token anlegen (Name z. B. `vault-cockpit`) und im Cockpit
unter **Einstellungen → Zunder** eintragen. Ein Eingangs-Token (`zi_…`) reicht
nicht, Eingänge schreiben nur in ein festes Projekt.

Eine Notiz ohne eigenen Titel heißt nach Quelle und Zeitpunkt
(`2026-10-13 1430 - Sprachmemo.md`, Titel „Sprachmemo, 13.10.2026 14:30“), der
erfasste Text steht vollständig im Inhalt. Einen Titel setzen nur ein
ausdrückliches `title`, der Mail-Betreff und der Dateiname aus Funke. Bei
Aufgaben mit `!` bleibt die erste Zeile der Titel.

**Fälligkeit und Ziel gleich mitgeben.** Am Ende der Titelzeile einer Aufgabe
(Schnelleingabe, Kurzbefehl, Sprachmemo, Mail-Betreff) versteht das Cockpit ein
paar Kürzel und nimmt sie aus dem Titel:

```text
!Zahnarzt anrufen morgen #gesundheit   → „Zahnarzt anrufen“, fällig morgen, Bereich Gesundheit
!Bericht abgeben bis Freitag #vcp      → fällig am nächsten Freitag, Projekt mit Schlüssel VCP
!Folien bauen +woche                   → Phönix-Schritt der laufenden Woche
```

| Kürzel | Bedeutung |
|---|---|
| `heute`, `morgen`, `übermorgen` | Fälligkeit; `morgen` nur klein geschrieben („Morgen“ kann der Morgen sein) |
| `Montag` … `Sonntag` | das nächste Vorkommen **ab morgen**: am Montag ist „Montag“ der Montag in einer Woche, für heute gibt es `heute` |
| `14.10.`, `14.10.2026`, `14.10.26` | Datum; ohne Jahr dieses Jahr, liegt der Tag schon zurück, das nächste |
| `bis …`, `am …` | `bis` vor jeder Fälligkeit und `am` vor Wochentag oder Datum fallen mit weg („bis Freitag“, „am 20.10.“) |
| `#name` | Bereich oder Projekt aus Zunder, unscharf: gleicher Name oder Projektschlüssel, Anfang des Namens oder eines Wortes darin, ein Tippfehler (ab 5 Zeichen, ab 9 zwei). Groß/klein und Umlaute egal, `-` trennt Wörter (`#gruppe-ik`). `#bereich #projekt` zusammen ergibt das Projekt. |
| `+woche` | Phönix-Schritt der laufenden ISO-Woche |

Die Regel gegen Fehldeutungen: Erkannt wird nur am **Ende der Titelzeile**, von
hinten, solange die Wörter Kürzel sind; das erste Wort bleibt immer Titel. „Termin
für morgen vorbereiten“ bleibt also, wie es ist. Auch am Ende bleibt eine
Datumsangabe Text, wenn ein Wort davor sie zum Satzteil macht („für morgen“,
„ab Montag“, „jeden Freitag“, „am morgen“). Zwei Fälligkeiten („Freitag morgen“)
setzen keine. Ein Satzzeichen am Zeilenende („…anrufen morgen.“, typisch für
transkribierte Sprachmemos) stört nicht. Passt ein `#name` zu keinem oder zu mehreren Zielen, wird nicht
geraten: Es bleibt im Titel, die Aufgabe kommt in die Zunder-Inbox und die
Meldung sagt warum. Ohne Kürzel ist alles wie bisher. Notizen (ohne `!`) bleiben
immer unverändert. „Heute“ und die laufende Woche gelten in der Zeitzone aus den
Einstellungen (Standard Europe/Berlin). Die Bereiche und Projekte fragt das
Cockpit nur bei einem `#name` ab und merkt sie sich eine Minute; ist Zunder dafür
nicht erreichbar, entsteht die Aufgabe trotzdem, in der Inbox.

| Weg | So geht's |
|---|---|
| iOS-Kurzbefehl | Unter **Einstellungen → API-Tokens** einen Token mit dem Recht **Capture** anlegen, dann „Notiz ins Cockpit“ unter **Einstellungen → Kurzbefehle** laden und importieren und beim Import den Token eintragen. Läuft aus dem Share-Sheet oder fragt den Text ab. Von Hand: `POST <PUBLIC_URL>/capture?source=ios-kurzbefehl` mit dem Text als Body, Header `Authorization: Bearer vct_…` |
| Sprachmemo | „Sprachmemo ins Cockpit“ ebenso aus den Einstellungen importieren: „Audio aufnehmen“, „Audio transkribieren“, dann wie oben mit `source=sprachmemo`. Transkribiert wird auf dem Gerät, das Cockpit bekommt nur Text. |
| Funke | Als Relay-URL `<PUBLIC_URL>/funke` und als Relay-Token einen Capture-Token eintragen. Notizen landen im Capture-Ordner (der Ordner aus der App wird ignoriert). Aufgaben schickt Funke an `/funke/tasks`: Der Titel geht durch dieselbe Syntax wie oben (Fälligkeit, `#Ziel`, `+woche`), die Funke-Task-ID macht das Nachsenden idempotent. Ist im Cockpit kein Zunder eingerichtet (`503`), legt Funke die Aufgabe wie früher selbst in der Zunder-Inbox an. |
| Mail | Unter **Einstellungen → Mail** Fastmail-API-Token und freigegebene Absender eintragen. Eine Adresse (Alias) anlegen und per Regel in den Ordner zum Abholen sortieren (Standard `Vault`). Betreff = Titel, `!` im Betreff = Aufgabe. Verarbeitete Mails wandern in die Ablage (Standard `Archive`). |

`POST /capture` nimmt Klartext oder JSON `{"text", "title"?, "source"?, "id"?}`.
Mit `id` ist das Anlegen idempotent (dieselbe ID → `200` mit dem Ergebnis von
damals; erlaubt sind Buchstaben, Ziffern und `_ . : -`, höchstens 128 Zeichen).
Bei Aufgaben gilt das auch, wenn Zunder angelegt hat, die Antwort aber nicht
ankam (`502`): Das Cockpit schickt `cockpit-capture:<quelle>:<id>` als
Idempotenzschlüssel (`client_ref`) an Zunder, und beim Nachsenden liefert Zunder die
schon angelegte Aufgabe, statt eine zweite anzulegen. Das braucht einen Zunder mit
`client_ref` (Schema 9). Antworten: `201 {"kind":"note","path"}` bzw.
`201 {"kind":"task","id","ref","url","title","due","location","phoenix","notes"}`, `400` bei falscher Eingabe, `401` ohne
gültigen Token, `502` wenn Zunder ablehnt, `503` bei `!` ohne Zunder.
Jede Antwort trägt zusätzlich `message`, einen fertigen Satz für die Mitteilung
(bei Aufgaben mit Ziel und Fälligkeit, z. B. „Aufgabe ZUN-12 liegt in Gesundheit,
fällig morgen.“, und dem Grund, wenn ein Kürzel nicht passte), und
Fehler ihren `status` im Body (`{"error","status","message"}`), weil ein Kurzbefehl den
HTTP-Status nicht sieht.

### Suche

`GET <PUBLIC_URL>/api/search?q=…` mit Header `Authorization: Bearer vct_…`
durchsucht den Vault für Clients ohne OAuth, nur lesend und nur in eigenen Notizen
ohne vertrauliche Ordner. Parameter: `q` (Pflicht), `mode` (`hybrid` Standard oder
`semantic`), `folder`, `type` (Frontmatter-`type`, z. B. `synthesis`), `limit` (Standard 10, höchstens 50), `offset`. Antwort:
`200 {"results":[{"path","title","streams","similarity","score",…}],"total","hasMore","degraded"}`,
Pfade relativ zum Vault mit `/`. `400` bei falscher Eingabe, `401` ohne gültigen Token. Den Token im Web-Cockpit
unter **Einstellungen → API-Tokens** anlegen; er wird nur einmal angezeigt, gespeichert
ist nur sein Hash (`api-tokens.json` neben den Cockpit-Einstellungen). Widerrufen geht dort auch.
`GET /capture` ist ein Verbindungstest.

**Kurzbefehle neu bauen:** `node scripts/kurzbefehle/build.js [--url <PUBLIC_URL>]`
schreibt die unsignierten Dateien nach `assets/kurzbefehle/unsigniert/`. iOS
importiert nur signierte Kurzbefehle, deshalb danach auf einem Mac
`scripts/kurzbefehle/sign.sh` laufen lassen (`shortcuts sign --mode anyone`); die
signierten Dateien landen in `assets/kurzbefehle/`, von dort liefert das Cockpit sie unter `/kurzbefehle/<name>.shortcut` aus. Der Token steht in keiner der
Dateien, iOS fragt ihn beim Import ab.

Capture-Tokens (`vct_…` mit dem Recht **Capture**) können nur anlegen, nicht
suchen oder lesen; Such-Tokens kommen umgekehrt nicht an `/capture`. Ohne
Capture-Token (und ohne `CAPTURE_TOKEN` aus älteren Deployments) lehnen `/capture`
und `/funke` jede Anfrage mit `401` ab.

Mail-Abruf: Nur freigegebene Absender (Einstellungen → Mail) werden zu Notizen oder
Aufgaben. Mails anderer Absender landen im Eingang des Lesestapels (so kommen direkt
abonnierte Newsletter an); ist der Lesestapel aus, wandern sie unverarbeitet in den
Ablage-Ordner. Ein Eintrag mit
führendem `@` (z. B. `@rubeen.dev`) gibt jede Adresse dieser Domain frei, aber
keine Subdomain. Der Absender einer Mail lässt sich fälschen; die Adresse deshalb
nicht weitergeben. Mit ganzen Domains wird die Annahme breiter, also die
Alias-Adresse erst recht geheim halten. Den API-Token in
Fastmail unter *Einstellungen → Passwörter & Sicherheit → API-Tokens* mit
Zugriff nur auf Mail anlegen.

**Zunder-Brücke:** Eine offene Checkbox mit dem Tag `#zunder` wird eine Aufgabe
in der Zunder-Inbox. Die Aufgabe verweist auf die Notiz (`vault_links`, Wikilink
und optional „In Obsidian öffnen“), in der Notiz ersetzt ein Link auf die
Aufgabe den Tag:

```markdown
- [ ] Angebot schreiben #zunder
- [ ] Angebot schreiben [↗ Zunder](https://zunder.example/#/aufgabe/…)
```

Die Brücke prüft geänderte Notizen sofort und alle Notizen mit dem Tag beim Start
und im Reindex-Intervall. Vertrauliche Ordner, Readwise-Importe und Codeblöcke
bleiben außen vor.

Zurück geht es im selben Takt (Start und Reindex-Intervall): Ist die verlinkte
Aufgabe in Zunder erledigt, wird die Checkbox abgehakt (`- [x]`); ist sie
verworfen, wird sie als abgebrochen markiert (`- [-]`, wie im Tasks-Plugin).
Gezählt werden nur Links auf die eingestellte Zunder-Adresse.

Andersherum erledigt Abhaken im Vault die Aufgabe in Zunder (`- [x]` → erledigt,
`- [-]` → verworfen), ebenfalls spätestens nach einem Intervall. Die Brücke
merkt sich dafür je Notiz und Aufgabe die zuletzt gesehene Checkbox (im
Merkzettel unter `/data`) und meldet nur den Wechsel von offen zu geschlossen.
Wer eine Aufgabe in Zunder wieder öffnet, während die Checkbox noch abgehakt
ist, behält sie offen. Checkboxen, die die Brücke zum ersten Mal schon abgehakt
sieht (etwa nach dem Update), gelten nicht als Wechsel.

### Web-Cockpit

Unter `<PUBLIC_URL>/` liegt die Wochenansicht. Sie beantwortet zuerst „Was zählt
heute, was diese Woche?“: In der laufenden Woche stehen oben **Heute** (Termine
von heute und die Big Rocks, die heute fällig oder seit Wochenbeginn überfällig
sind) und daneben das **Feuer-Ziel** aus der Feuer-Notiz der Woche (Frontmatter
`type: 1-wochen-feuer`, `zeitraum` ab Montag, Abschnitt „## Feuer-Ziel“) mit den
**Flammen** der Woche aus Zunder und den dort gemessenen Zeiten; in anderen
Wochen steht das Feuer allein. Darunter die **Big Rocks** je Lebensbereich:
Zunder-Aufgaben, die in der Woche fällig oder als Phönix-Schritt der Woche
markiert sind. Je Bereich eine Kopfzeile (Name, erledigt/gesamt, Fortschritt als
Linie) und darunter die Aufgaben als Zeilen, bewusst gewählte Phönix-Schritte
zuerst und mit dem Schild „Schritt“; komplett erledigte Bereiche sind auf eine
Zeile eingeklappt. Die Bereiche stehen in der eigenen Rangfolge aus den
Einstellungen (Anzeige → **Reihenfolge der Bereiche**: die Bereiche aus Zunder
als Liste, mit Pfeilen umsortiert; ohne Zunder ein Name pro Zeile; was dort
fehlt, folgt alphabetisch). Es folgen die **Termine** der Woche aus allen
eingestellten Kalendern (heute hervorgehoben, vergangene Tage der laufenden Woche
eingeklappt in einer Zeile mit der Zahl), **Aufgaben** in Arbeit oder überfällig
und die **Inbox** (Ordner im Vault und Zunder-Inbox). Aufgaben und die beiden
Inbox-Listen zeigen die ersten fünf Einträge, der Rest steckt hinter „N weitere“
und bleibt beim Abarbeiten aufgeklappt. Mit `?woche=2026-W43` blättert man;
dieselben Daten gibt es als JSON unter `/api/woche`.

Auf dem iPhone (Web bis 900 px Breite und native App) beginnt die laufende Woche
mit **Heute**, danach Aufgaben, Feuer, Big Rocks, Termine und Inbox. Die App
übernimmt Schritte zuerst mit Schild und „N weitere“; nur im Web sind dort
Bereiche ohne offenen Phönix-Schritt zunächst zugeklappt (Name und Stand, ein
Tipp öffnet sie), und der heutige Tag zeigt in den Terminen nur die Zahl, weil
„Heute“ ihn schon oben ausführt.
Fälligkeiten stehen als kleines Schild hinter dem Titel („Heute“, „Morgen“,
überfällig rot). „← Zurück“ auf einer Notizseite führt dorthin, woher man kam
(Inbox, Graph, Wissen …).

Einrichtung:

1. In Pocket ID einen OIDC-Client anlegen, Callback `<PUBLIC_URL>/auth/callback`,
   und wie beim CIMD-Client auf die eigene Gruppe beschränken.
2. Im Deployment `WEB_CLIENT_ID` und `WEB_CLIENT_SECRET` setzen (bei einem
   öffentlichen Client mit PKCE bleibt das Secret leer). Zugang haben dieselben
   `ALLOWED_SUBJECTS` wie bei MCP.
3. Anmelden und unter **Einstellungen** (`/einstellungen`) die Kalender eintragen.
   Beliebig viele, je als **iCal-Abo** (die geheime `.ics`-Adresse eines
   Kalenders, `webcal://` geht auch; Serientermine löst das Cockpit selbst auf)
   oder als **CalDAV** (Kalender-Home oder einzelner Kalender, mit Benutzer und
   App-Passwort; optional nur bestimmte Kalender). Daneben Zeitzone, Vault-Name
   für „In Obsidian öffnen“, der Inbox-Ordner und die Reihenfolge der Bereiche
   (in der App unter Anzeige als Textfeld, ein Name pro Zeile). Die Seite holt
   dafür die aktiven Bereiche aus Zunder: Pfeile je Zeile schieben einen Bereich
   hoch, runter, ganz nach oben oder unten und speichern sofort, ohne
   JavaScript. Bereiche, die Zunder nicht mehr kennt, sind markiert und lassen
   sich entfernen; neue stehen alphabetisch am Ende. Antwortet Zunder nicht
   binnen 3 Sekunden, bleibt es beim Textfeld (ein Name pro Zeile).

   Außerdem: Zunder-Zugang, Zunder-Brücke (an/aus, Tag), Flammen in der Feuer-Notiz
   (an/aus), Mail-Abruf (Fastmail-Token, freigegebene Absender, Ordner, Abstand),
   Embeddings (Ollama-Adresse, Modell), Dauer der Anmeldung samt „Überall
   abmelden“ und unter **API-Tokens** die Tokens für Suche und Capture.

Der Zunder-Zugang aus den Einstellungen gilt für das ganze Cockpit:
Wochenansicht, `!`-Capture (Kurzbefehl, Mail, Funke), Zunder-Brücke und Graph.
Alles auf der Seite wirkt ohne Neustart: Die Brücke ruht ohne Zugang oder wenn sie
aus ist und legt los, sobald beides passt; Mail-Abruf und Embeddings starten mit
dem neuen Stand neu. Woher der Zugang kommt, zeigen Startlog und `vault_stats`.
Leere Felder gelten als Standard, bei älteren Deployments aus der Umgebung (siehe
[Betrieb](#betrieb)).

Gespeichert wird in `/data/cockpit-settings.json` (nur für den Dienst lesbar).
Passwörter, Tokens und Kalenderadressen zeigt die Seite nie wieder an; ein leeres
Feld behält den gespeicherten Wert. Das Secret für das Sitzungs-Cookie liegt in
`/data/session-secret` und entsteht beim ersten Start (alternativ `SESSION_SECRET`).
Wie man diese Dateien sichert und wiederherstellt: [Sicherung von `/data`](#sicherung-von-data).

**Handeln statt nur schauen:** Aufgaben in Flammen, Big Rocks, Aufgaben und
Zunder-Inbox hakt man direkt ab (Zunder-Status `done`, ein zweiter Klick öffnet
sie wieder, die Meldung bietet „Rückgängig“). Das Menü `⋯` an jeder Aufgabe
(mit Maus erscheint es wie der Flammen-Knopf erst an der Zeile, auf die man zeigt
oder in der der Tastaturfokus steht; auf Touch ist beides immer sichtbar)
setzt den Status (in Arbeit, blockiert, offen) und verschiebt die Fälligkeit
(heute, morgen, nächste Woche = Montag, ein Datum oder ohne); die Ansicht ordnet
die Aufgabe danach neu ein. Dort markiert man auch einen Phönix-Schritt der
angezeigten Woche. In der Zunder-Inbox kommt **Zuordnen** (Bereich, Projekt oder
„Lose“) und **Verwerfen** dazu, sodass sich die Inbox im Cockpit auf null bringen
lässt. Auf dem iPhone öffnet sich das Menü als Leiste von unten. Flammen und
Big Rocks haben einen **Flammen-Knopf**: Er startet einen Deep-Work-Block in
Zunder (und Timing, falls dort angebunden); solange eine Flamme brennt, steht
oben eine Leiste mit Timer und „Stopp“. Notizen der Vault-Inbox öffnen sich als
**Vorschau** im Cockpit (`/notiz?pfad=…`, Obsidian-Link daneben): Checkboxen
abhaken, Tags setzen, Text anhängen und in einen Ordner **ablegen** (Vorschläge
aus dem Index, Eingabe frei) oder mit einem Klick ins Archiv (der oberste Ordner
namens `archiv`, auch `40-archiv`), auf Wunsch unter neuem Namen. Vorher nennt
die Seite, welche Notizen per Pfad (und, nur beim Umbenennen betroffen, per
Name) hierher verlinken; das Ablegen schreibt diese Links gleich um.
Vertrauliche Notizen fasst es nie an, sie stehen nur als Anzahl da.
Vertrauliche und ausgeschlossene Ordner der
Policy zeigt das Cockpit weder an noch nimmt es sie als Ziel. Die Vorschau
taugt auch zum Lesen im ganzen Vault: Wikilinks (über Pfad, Dateiname oder
Alias aus `aliases`, auch `[[Notiz#Überschrift]]`) führen zur nächsten
Notizseite, nicht auflösbare oder vertrauliche Ziele stehen als „fehlt“ da.
Eingebettete Notizen (`![[Notiz]]`, `![[Notiz#Überschrift]]` nur diesen
Abschnitt) zeigt die Vorschau mit ihrem Inhalt, zwei Ebenen tief, ohne Kreise;
vertrauliche bleiben ein Link. Öffnet man eine eben erfasste Inbox-Notiz, bettet
das Cockpit sie gleich ein (bis zu vier Sekunden), damit die Vorschläge aus den
Embeddings kommen und nicht nur aus dem Volltext.
Unter der Notiz stehen **Verweist hierher** (Backlinks) und **Ähnlich** (aus den
Embeddings, ohne sie per Volltext). Bilder (`![[bild.png]]`, `![](anhang/bild.png)`;
PNG, JPEG, GIF, WebP, AVIF, kein SVG) liefert `/notiz/bild?pfad=…` nur angemeldet
und nie aus vertraulichen, ausgeschlossenen oder versteckten Ordnern oder über
Symlinks aus; Bilder von außen lädt die Vorschau nicht, sie werden ein Link.
Welche Bilder es gibt, steht im Index (Tabelle `images`, gepflegt vom Dateiwächter
und vom Komplettaufbau), auch große Vaults werden dafür nicht durchsucht.
Tabellen und Callouts (`> [!note]`, aufklappbar mit `+`/`-`) werden dargestellt,
das Frontmatter steht eingeklappt in einer Zeile. Bei Inbox-Notizen schlägt
das Cockpit oben im Verarbeiten-Bereich **Tags** (häufig bei den ähnlichsten
Notizen), die drei wahrscheinlichsten **Zielordner** (Mehrheit der ähnlichsten
Notizen) und ähnliche, noch nicht verlinkte Notizen zum **Verlinken** vor; ein
Klick übernimmt einen Vorschlag, „Alle übernehmen“ und ein Ordner reichen also
zum Taggen und Ablegen. Ohne Embeddings kommen die Vorschläge aus dem Volltext
(mit Hinweis), vertrauliche Ordner und die Inbox selbst sind nie dabei, der Tag
der Zunder-Brücke auch nicht. Feuer-Ziel und
Ersten Zug der Feuer-Notiz bearbeitet man direkt im Wochenblick (✎ neben dem
Text, ersetzt den ersten Absatz unter der Überschrift). Fehlt die Feuer-Notiz
einer Woche, legt **Feuer anlegen** sie mit Feuer-Ziel und (optional) Erstem Zug
an: im Ordner und Feuersturm der letzten Feuer-Notiz, Wochennummer und Dateiname
weitergezählt, mit leeren Tabellen für Schritte und Flammen. Nach W12 legt das
Cockpit keine an, dann gehört ein neuer Feuersturm in Obsidian geplant. Der **Wochenrückblick**
unter `/rueckblick` (Umschalter **Planen · Woche · Rückblick** im Seitenkopf der
Woche, `?woche=` für frühere Wochen; in Kopfzeile und Leiste unten stehen nur
Woche, Lesen, Suche und Einstellungen, VCP-145) zeigt je
Bereich, was erledigt war und was geplant war (Phönix-Schritte und in der Woche
Fälliges), was außerdem erledigt wurde, die Flammen-Zeit der Woche und was offen
blieb. Die Flammen-Zeit zählt auch Blöcke an Aufgaben, die ungeplant gebrannt
haben, mit denselben Minuten wie die Tabelle in der Feuer-Notiz.

**Wissen** (unter „Suche“, Reiter Vault · Wissen · Fragen): `/wissen` sucht mit einer Frage in den Synthesen (Frontmatter
`type: synthesis`, Hybrid-Suche mit Typfilter; `/api/suche` kennt `type` auch),
filtert nach Querverbindung (`art`) und Status (z. B. Entwurf) und listet die
zuletzt bewegten nach `updated`; alles über ein GET-Formular ohne JavaScript.
Eine Synthese zeigt auf ihrer Notizseite oben die Zusammenfassung (`summary`),
Art, Status und Vertrauen (`confidence`), die Thesen (H2-Überschriften als
Sprungmarken) und die offenen Punkte (`[TODO …]` im Text und offene Einträge
unter „Offene Punkte“). **Als Aufgaben nach Zunder** legt sie in der
Zunder-Inbox an; ein Merkzettel (`capture-state.json`) hält je Notiz und Punkt
die Aufgabe fest, ein zweiter Klick legt also nichts doppelt an. Ohne
Zunder-Zugang fehlt der Knopf.

**Aus dem Lesestapel passt dazu:** Unter einer Synthese stehen bis zu fünf
Markierungen, die seit ihrem `updated` (sonst seit der letzten Änderung der
Datei) entstanden sind und inhaltlich passen: Kosinus zwischen der Markierung
und dem ähnlichsten Abschnitt der Synthese im semantischen Index, mindestens
0,6. Schon verlinkte Markierungen (`#^hl-…` in der Synthese) kommen nicht
wieder. **Als Beleg anhängen** schreibt nur in den generierten Bereich
`aus-dem-lesestapel` unter „## Aus dem Lesestapel“ (legt die Überschrift
notfalls am Ende an): je Beleg das Zitat, darunter `[[lesestapel-notiz#^hl-…]]`
und die Quelle; die Lesestapel-Notiz entsteht dabei notfalls. Bestehende
Einträge bleiben, „Rückgängig“ nimmt den Eintrag wieder heraus. Hat der Sync die
Synthese gerade geändert, kommt eine Meldung und nichts wird geschrieben. Ohne
Embeddings fehlt der Kasten. Auf `/wissen` zeigt **Passt zu meinem Lesen** nur
die Synthesen unter den 20 zuletzt bewegten, zu denen es solche Markierungen
gibt.

**Flammen in der Feuer-Notiz:** Das Cockpit trägt die Flammen der Woche aus
Zunder in den Abschnitt „## Flammen“ der Feuer-Notiz ein (Tag, Flamme mit Link,
geplanter Tag aus der Fälligkeit, gemessene Minuten, Status), damit Obsidian
und Claude über MCP die Zahlen sehen. Hat in der Woche eine Flamme an einer
Aufgabe ohne Flammen-Markierung gebrannt, steht sie als „ungeplant“ mit in der
Tabelle, mit den Minuten der Blöcke dieser Woche. Das passiert nach Start oder Stopp einer
Flamme im Cockpit und im Reindex-Intervall (laufende und vorige Woche, also
auch für Flammen, die in Zunder oder per MCP gestoppt wurden). Geschrieben wird
nur zwischen den Markern `<!-- cockpit:flammen:start … -->` und
`<!-- cockpit:flammen:ende … -->` und nur, wenn sich etwas geändert hat. Fehlen
die Marker, kommen sie ans Ende des Abschnitts; was dort schon steht, bleibt.
Der Endmarker trägt eine Prüfsumme: Wer im Bereich von Hand schreibt, hält das
Cockpit davon ab, ihn zu überschreiben (zum Neuschreiben den Bereich zwischen
den Markern leeren). Ändert der Sync die Notiz gleichzeitig, bricht der
Schreibvorgang ab und der nächste Lauf versucht es wieder. Ohne Feuer-Notiz der
Woche legt das Cockpit keine an, in vertraulichen Ordnern schreibt es nicht.
Brennt eine Flamme mehrmals, zählt die Summe aller Blöcke: Zunder hält an der
Aufgabe nur den letzten, die übrigen holt das Cockpit aus dem Verlauf
(`get_task_history`), und das nur, wenn sich der letzte Block geändert hat. Ein
Fehler, der bleibt (etwa Handarbeit im Bereich), steht einmal im Log und auf
`/zustand`, nicht in jedem Intervall. Abschalten unter **Einstellungen →
Feuer-Notiz**; Einschalten schreibt sofort.
Die Marker-Mechanik ist allgemein (`src/vault/generated-section.js`, „generierter
Bereich“ `<!-- cockpit:<name>:start -->` … `<!-- cockpit:<name>:ende <prüfsumme> -->`)
und taugt auch für andere Notizen, etwa die des Lesestapels.

**Woche planen** (`/planen?woche=…`, verlinkt als „Woche planen“ bei den Big
Rocks und „Einplanen“ bei den Flammen): Zunder-Aufgaben per Volltext oder
Kennung (`VCP-47`) suchen, nach Bereich filtern oder alle offenen eines Bereichs
auflisten, Dev-Projekte bleiben außen vor. **Holen** macht eine Aufgabe zum
Phönix-Schritt der Woche oder setzt ihre Fälligkeit auf einen Tag der Woche;
danach steht sie unter ihrem Bereich in den Big Rocks. Je Bereich der Big Rocks
zeigt die Seite bis zu fünf offene Aufgaben ohne Termin zum Übernehmen; Bereiche
ohne solche Aufgaben stehen zusammen in einer Zeile, jeder Name führt zu allen
offenen des Bereichs. Unten steht, was schon in der Woche liegt: die Flammen und
die Big Rocks je Bereich, in derselben Rangfolge wie in der Wochenansicht.
**Flamme einplanen** legt eine Zunder-Aufgabe mit Rolle `flamme` für die Woche
an, fällig am gewählten Tag (optional mit Uhrzeit), in einem Bereich oder über
„Als Flamme“ als Unteraufgabe einer bestehenden Aufgabe. **Aus der Woche**
entfernt die Phönix-Markierung (auch im Menü einer Flamme im Wochenblick). Jede
dieser Aktionen bietet „Rückgängig“; eine neu eingeplante Flamme wird dabei
verworfen. Alles sind Formulare, ohne JavaScript mit Weiterleitung.

Oben auf der Seite liegt eine
**Schnelleingabe** mit derselben Logik wie `/capture`: Text wird eine Notiz im
Inbox-Ordner, mit `!` vorne eine Aufgabe in der Zunder-Inbox (oder mit den Kürzeln
aus [Capture](#capture) gleich im Bereich, mit Fälligkeit). Unter dem Feld steht
bei einer Aufgabe vorab, wo sie landet („Aufgabe · morgen · Gesundheit“), berechnet
vom Server mit derselben Logik (`GET /api/erfassen/vorschau?text=…`, nur angemeldet).
`/` oder `n` springt
hinein, Enter legt an, Shift+Enter macht eine neue Zeile. Beides läuft ohne
Seitenwechsel; ohne JavaScript funktionieren dieselben Formulare mit
Weiterleitung. Schlägt etwas fehl, bleibt die Meldung stehen und der Text im Feld.

**Befehlspalette:** ⌘K (Mac) bzw. Strg+K öffnet auf jeder Seite eine Palette, ebenso
das Feld „Suchen“ in der Kopfzeile (auf dem iPhone die Lupe; ohne JavaScript ein
Link zur Suche). Tippen filtert die **Ziele** (Woche, Planen, Rückblick, die Seiten
unter Lesen, Suche, Wissen, Fragen, Einstellungen, Zustand; Wortanfänge zählen
mehr, „rueck“ findet den Rückblick), ab zwei Zeichen kommen **Notizen** aus dem
Vault dazu (`/api/suche`), darunter stehen immer „Im ganzen Vault suchen“ und
„Als Notiz festhalten“. Mit `!` oder `>` vorn ist die Eingabe ein Text für die
Schnelleingabe: Die Palette speichert nicht selbst, sie stellt ihn dort ins Feld
(von anderen Seiten aus über `/?erfassen=1`), Enter legt an. Pfeiltasten wählen,
Enter öffnet, Esc schließt. Welche Ziele es in der Installation gibt, sagt
`GET /api/palette` (nur angemeldet); ohne Netz bleiben die, die es immer gibt.

**Auf dem iPhone als App:** In Safari „Teilen → Zum Home-Bildschirm“. Das Cockpit
startet dann ohne Browserleiste, mit eigenem Icon und der Navigation als Leiste
unten (Manifest unter `/manifest.webmanifest`, Icons unter `/static/icons/`).
Unter Android bietet Chrome die Installation selbst an; dort führt das Kurzmenü
des Icons direkt in die Schnelleingabe (`/?erfassen=1`). Gestaltung: ein kleines
Design-System ohne Build-Schritt in `src/web/static/cockpit.css` (Tokens für Farben
hell/dunkel, Abstände, Schrift, dazu Bausteine wie Karte, Knopf, Chip, Menü,
Meldung, leerer Zustand und Ladeleiste). Das Stylesheet wird mit Inhalts-Hash
ausgeliefert (`cockpit.css?v=…`), nach einem Deploy lädt der Browser es neu.

**Ohne Netz** (Funkloch, Zug, Flugmodus) öffnet die App trotzdem: Ein Service
Worker (`/sw.js`) hält die App-Hülle (Stylesheet, Skripte, Manifest, Icons und
die Seite `/offline`) und die zuletzt geladene Wochenansicht der laufenden Woche
auf dem Gerät. Ohne Netz zeigt das Cockpit diese Woche mit dem Hinweis „Offline,
Stand von …“, andere Seiten zeigen die App-Hülle. Die **Schnelleingabe** geht
weiter: Notizen und `!`-Aufgaben landen in einem Puffer im Browser (IndexedDB),
darunter steht „n Einträge warten auf Netz“. Ebenso das **Einsortieren** (siehe
unten); alle anderen Formulare sind ohne Netz gesperrt. Sobald das Cockpit wieder erreichbar ist (beim
Öffnen, beim Zurückholen der App, sonst alle 30 Sekunden), sendet die Seite den
Puffer über `/aktion/erfassen` nach, mit der ID des Eintrags als Erfassungs-ID:
Kommt eine Antwort nicht an, legt das erneute Senden nichts doppelt an. Ist die
Anmeldung inzwischen abgelaufen, bleiben die Einträge stehen und gehen nach dem
nächsten Login raus. Was der Server ablehnt (z. B. Zunder antwortet nicht),
bleibt mit Fehler in der Liste, bis man es erneut sendet, ins Feld zurückholt
oder verwirft. Notizvorschau, Suche, Einstellungen und die JSON-Schnittstellen
(außer Inbox-Notizen und Synthesen, siehe unten) speichert der Service Worker
nie; Abmelden und jeder neue Login löschen die gespeicherte Woche. Abmelden leert auch den Puffer (VCP-87): Vorher geht mit Netz
noch raus, was geht (höchstens vier Sekunden); wartet danach noch etwas, fragt
die Seite, ob es wirklich vom Gerät gelöscht werden soll. Wer abbricht, bleibt
angemeldet, Puffer und gespeicherte Seiten bleiben. Wer bestätigt, dessen noch
laufendes Nachsenden schickt danach nichts mehr. Eine abgelaufene
Sitzung ist kein Abmelden: Dann bleibt der Puffer und geht nach dem Login raus.

**Offline lesen** (VCP-80): Neben der Woche darf genau dieser Lesestoff auf dem
Gerät liegen, und nichts sonst: die nächsten 30 Artikel des Stapels (Reihenfolge
wie „Passt jetzt“, mit Lesetext und Markierungen), die Synthesen aus
`wiki/synthesis` (`type: synthesis`, höchstens 200, zuletzt bewegte zuerst) und
die Listen `/lesen/stapel` und `/wissen`. Andere Notizen, Eingang, Archiv und
alles aus vertraulichen oder ausgeschlossenen Ordnern bleiben draußen. Die Liste
liefert `GET /api/lesen/offline` (nur angemeldet), gefiltert nach derselben
Policy wie `/notiz`; der Service Worker speichert davon nur Seiten, die er als
Leseansicht, Synthese oder Liste erkennt und die der Server mit
`x-cockpit-offline: lesen` ausliefert. Die Seite bittet ihn beim Öffnen, beim
Zurückholen der App und beim Wiederverbinden darum, höchstens alle zehn Minuten;
er holt nur, was fehlt oder älter als einen Tag ist, und löscht, was nicht mehr
auf der Liste steht. Wer einen gespeicherten Artikel mit Netz öffnet, frischt ihn
auf. Eine Synthese zeigt auch Titel und Pfade verlinkter oder ähnlicher Notizen
(wie online), deren Inhalt nicht. Ohne Netz gehen in der Leseansicht
**Markieren, Notizen, Entfernen, In Inbox, Fortschritt und die Entscheidungen** (Fertig, weg · In den Vault) in denselben Puffer wie die
Schnelleingabe, auch im Funkloch, wenn das Gerät sich für online hält und erst
das Senden scheitert; wartende Markierungen sind gestrichelt unterlegt, eine
Markierung, deren Entfernen wartet, ist durchgestrichen. Ein zweites Entfernen
derselben Markierung meldet der Server als erledigt, nicht als Fehler. Auf einer
gespeicherten Seite zeigen Stapel und Seitenleiste nur Artikel, die selbst
offline vorliegen, mit dem Hinweis, wie viele fehlen. Jede neue
Markierung bekommt auf dem Gerät eine ID, die der Server als ihre ID übernimmt
(`cid` bei `/aktion/lesen/markierung/neu`): Dieselbe ID legt nie eine zweite an.
Fortschritt, Status und Notiz gelten mit dem letzten Stand. Das CSRF-Token holt
sich das Nachsenden wie bei der Schnelleingabe frisch von `/api/sitzung`, und nur
mit Netz. Abmelden, jeder neue Login und eine abgelaufene Sitzung löschen den
Lesestoff zusammen mit der Woche (beide liegen im selben Cache).

**Offline einsortieren** (VCP-144): Zusätzlich liegen der Eingang des
Lesestapels (`/lesen/eingang` ohne Gruppenfilter, mit den nächsten 30 Karten
unsichtbar in der Seite) und die Notizseiten der Vault-Inbox (höchstens 50, wie
die Woche sie zeigt, nie vertraulich oder ausgeschlossen) auf dem Gerät; auch
sie nennt `/api/lesen/offline`. Ohne Netz und im Funkloch gehen **Abhaken,
Status, Fälligkeit, Zuordnen, Phönix-Schritt, Ablegen, Tags, Checkboxen und die
Entscheidungen im Eingang** (Weg, Stapel, Jetzt lesen) in den Puffer. Die
Ansicht zeigt sie gleich: Eine zugeordnete oder abgelegte Sache verschwindet aus
der Inbox, im Eingang kommt die nächste Karte, auch nach dem Neuladen einer
gespeicherten Seite. Je Sache und Aktion gilt der letzte Stand (zweimal den
Status ändern schickt nur den zweiten). „Heute“, „Morgen“ und „Nächste Woche“
gelten ab dem Tag des Erfassens, nicht ab dem Nachsenden. Alle diese Aktionen
senden einen festen Zielzustand, ein doppeltes Senden ändert nichts; ein
zweites Ablegen derselben Notiz meldet „liegt schon in …“. Was sich inzwischen
geändert hat (etwa schon anderswo entschieden), lehnt der Server ab, und der
Eintrag bleibt mit Grund in der Liste. Text anhängen, Flammen und „Im Vault
ablegen“ brauchen weiter Netz.

Nach einem Deploy bringt `/sw.js` eine neue Cache-Version mit (Inhalts-Hash der
App-Hülle) und räumt die alte weg. Gespeicherte Leseansichten (`/lesen/doc`)
tragen die Version, mit der sie gespeichert wurden; beim Aktivieren holt der
neue Worker alle älteren sofort neu (VCP-98), sonst zeigten sie offline noch die
Formulare von vorher, die zu den neuen Skripten nicht mehr passen. Ohne Netz
bleibt die alte Fassung stehen und wird beim nächsten Befüllen ersetzt.

Fällt eine Quelle aus (Zunder nicht erreichbar, ein Kalender antwortet nicht),
zeigt nur ihr Abschnitt bzw. nur dieser Kalender den Fehler; die Einstellungsseite
zeigt je Kalender, ob er erreichbar ist. Die Sitzung gilt nur für das Web-Cockpit;
`/mcp` nimmt weiter ausschließlich Bearer-Tokens. Alle Formulare, auch
Einstellungen und API-Tokens, verlangen das CSRF-Token der Sitzung.

**Angemeldet bleiben:** Jede Nutzung verlängert die Sitzung (das Cookie wird
höchstens stündlich erneuert). Sie endet erst nach 30 Tagen ohne Nutzung oder
spätestens 90 Tage nach dem Login; wer das Cockpit mindestens einmal im Monat
öffnet, meldet sich also höchstens alle drei Monate bei Pocket ID an. Beide
Dauern lassen sich unter **Einstellungen → Anmeldung** ändern (leer = Standard,
eine kürzere wirkt sofort). Dort beendet **Überall abmelden** alle Sitzungen auf
allen Geräten, auch die eigene: Die Einstellungen zählen eine Generation hoch,
die in jedem Sitzungs-Cookie steht. Läuft die Sitzung ab, während man etwas
abschickt, geht es über **Anmelden** und den Login zurück auf dieselbe Seite;
der Text aus Schnelleingabe oder „Anhängen“ steht dann wieder im Feld (15
Minuten lang, verschlüsselt in einem Cookie, nie in einer URL). Ist er dafür zu
lang, zeigt die Seite ihn zum Kopieren. Mit JavaScript gilt dasselbe: Bei einer
abgelaufenen Sitzung geht ein Formular mit Text noch einmal als normales
Formular raus. Den Schritt zum Login klickt man selbst, weil `form-action 'self'`
eine Weiterleitung zu Pocket ID aus einem abgeschickten Formular abbräche.

**Zustand der Dienste:** Die Seite `/zustand` (aus **Einstellungen → Zustand der
Dienste**) zeigt je Hintergrunddienst, ob er läuft, einen Fehler meldet oder aus
ist, mit letztem erfolgreichem Lauf und letztem Fehler samt Zeitpunkt und Text:
Sync (Status, letzter Abgleich, Lebenszeichen des Sidecars), Index (Notizen,
letzter Aufbau), Embeddings (Modell, Fortschritt), Mail-Abruf, Zunder-Brücke (neue
Checkboxen und Abgleich getrennt), Zunder-Zugang (nimmt Zunder den Token an?) und
Kalender (je Kalender), Feeds (je Feed), Vorsortieren (Jev) und Lesestapel → Vault. `vault_stats` liefert dieselben Dienste
unter `services`. Letzten Erfolg und letzten Fehler je Dienst hält
`/data/dienste-zustand.json` fest: Nach einem Neustart steht der Dienst bis zu
seinem nächsten Lauf auf „unbekannt“, die Zeiten davor bleiben sichtbar. Beim Laden der Seite werden Zunder
und Kalender einmal frisch geprüft. Fehlertexte erscheinen maskiert: Adressen nur
mit Host, Tokens und Passwörter als `•••`. Meldet ein Dienst einen Fehler (etwa
Sync `error`/`stale` oder ein gescheiterter Mail-Abruf), steht in der Kopfzeile der
Wochenansicht ein roter Punkt „Störung“ mit Link auf die Seite.

Für ein externes Monitoring liefert `GET /health` (ohne Login) `{"status":"ok"}`
oder `{"status":"degraded"}`, beides mit HTTP 200, damit der Docker-Health-Check
das Cockpit nicht neu startet, wenn der Fehler draußen liegt (Sidecar, Zunder,
Fastmail). Wer bei `degraded` anschlagen will, prüft den Text oder ruft
`/health?strict=1` auf, das dann mit 503 antwortet. Welcher Dienst betroffen ist,
steht nur auf `/zustand`.

### Lesen

Der Lesestapel ist ein Bereich im Cockpit (VCP-77): **Lesen** in der Kopfzeile
und in der Leiste unten, darunter vier Reiter für den Ablauf eines Textes,
**Weiter · Eingang · Stapel · Folgen**, und das Menü **Mehr** mit Ingest, Markiert,
Wiedersehen und Feeds (ein `<details>`, geht ohne JavaScript; steht man auf
einer dieser Seiten, trägt der Knopf ihren Namen, auf dem iPhone bleibt es bei
„Mehr“, hervorgehoben). Ab 1100 px Breite stehen die Einträge aus „Mehr“ als
Reiter daneben, in Gruppen mit Trennstrich: Ingest · Markiert, Wiedersehen ·
rechts Feeds (VCP-145). Die Zahl bereiter Ingest-Entwürfe steht an „Weiter“ und
an „Ingest“, breit nur an „Ingest“. `/lesen` führt zu „Weiter“. Wissen und Fragen
stehen unter **Suche** (Reiter Vault · Wissen · Fragen), die Suche hat auch in
der Leiste unten ihren Platz.

**Weiter** (`/lesen/weiter`, `src/lesen/weiter.js`) zeigt, wo jeder Text im Ablauf
steht und was als Nächstes geht. Der Ablauf: gespeichert → gelesen oder gehört →
Ingest-Entwurf → im Wiki → eingepflanzt; statt Ingest gehen nach dem Lesen auch
„Nur in den Vault“ und „Fertig, weg“. **Gelesen** heißt: zu Ende gelesen, mit
Lesedatum oder in einer fertigen Folge gehört (`heard_at`, `isRead` in
`src/lesen/stack.js`). Was im Podcast vorkam, gilt also als gelesen. Solche Texte
verlassen die Leselisten (Stapel, Unterwegs hören, Folge erzeugen, Offline-Cache,
Stapel in der Leseansicht); der Stapel verlinkt sie oben („3 Texte sind gelesen
oder gehört – wie weiter?“). Geschrieben wird dafür nichts, der Stand ergibt sich
aus Status, Lesedatum, `heard_at`, Fortschritt und Ingest.

Oben steht **Als Nächstes**, der eine Schritt mit dem meisten Wert: fertige
Entwürfe prüfen, Folgen anhören, Gelesenes entscheiden, Fehler beheben, Angefangenes weiterlesen,
den Eingang sichten, dann vom Stapel lesen oder hören. Darunter als ruhige
Zeilen (Titel, eine Metazeile, rechts die passende Aktion) die
Texte je Stufe, jeder in genau einer: **Prüfen** (Entwurf bereit; dieselben
Zeilen wie in der Ingest-Übersicht, mit Link „Alle Entwürfe“), **Anhören**
(fertige Folgen, noch nicht gehört, mit ihren Texten, „Anhören“ bzw. „Weiterhören“ und
„Als gehört markieren“; Texte, die nur über so eine Folge als gehört gelten, warten
hier statt unter „Entscheiden“), **Entscheiden** (gelesen oder gehört, mit „gehört am … in ‹Folge›“; Knöpfe
„Ins Wiki: entwerfen“, „Nur in den Vault“ mit Volltext, „Fertig, weg“; dazu „Alle
n entwerfen lassen“, `POST /aktion/lesen/weiter/entwerfen`, auch für verworfene
Entwürfe), **Fehler** (Entwurf oder Einpflanzen, mit „Erneut …“), **Weiterlesen**
(angefangen) und **Läuft** (live über das Ingest-Skript). Der Abschnitt sagt, wo
ein Text steht; nur was davon abweicht, steht als Wort in der Metazeile („noch
nicht zu Ende gelesen“, „Entwurf verworfen“). Die Spur Gelesen/Gehört · Entwurf ·
Im Wiki · Eingepflanzt bekommt nur noch die App (`track`). Ungelesenes in Eingang und
Stapel steht nur als Zahl mit Link da. Für die App: `/api/lesen/weiter` (`next`,
`counts`, `stages` mit `items`, je Eintrag `stage`, `read`, `ingest`, `track`);
`/api/lesen/stapel` nennt unter `decide`, wie viele gelesene Texte dort warten,
und jedes Dokument trägt `heardAt`.

Im **Eingang** (`/lesen/eingang`) speichert ein Formular eine Adresse: Das Cockpit
holt die Seite, macht mit Readability den Lesetext daraus und legt ihn mit Titel,
Quelle, Autor, Auszug und Lesezeit (220 Wörter pro Minute) ab. Dieselbe Adresse
oder ein doppelt abgeschicktes Formular legt nichts Neues an. Gespeichert wird in
`/data/lesestapel.db` (SQLite wie der Index, aber nicht neu baubar, deshalb in der
[Sicherung](#sicherung-von-data)). Das Schema enthält schon Status, Fortschritt,
Markierungen mit Textanker, Feeds und Rückgängig-Spur für die folgenden Ausbaustufen.

**Vorsortieren mit Jev** (Pilot, VCP-136): Steht unter Einstellungen → Lesestapel ein
Jev-API-Key (TypeSafe AI), fragt das Cockpit für jeden neuen Feed-Eintrag im Eingang
einmal `POST /v1/systemone` (`src/lesen/jev.js`): eine Auswahl „Jetzt lesen / Stapel /
Weg / Unklar“ und eine Skala „Nähe zu den zuletzt behaltenen Texten“. Der Eingang
zeigt dann zuerst Selbstgespeichertes, danach die Feed-Einträge nach dem Vorschlag;
die Karte trägt ihn als Abzeichen (volle Verteilung im Tooltip, in der App unter
`doc.suggestion`). Entschieden wird weiter über die Knöpfe: Die Wahl wird zum Label,
Rückgängig nimmt es zurück, und unter Zustand steht die Folgequote samt Kosten.
Die Vorschläge richten sich nach deinen Entscheidungen: Jede Anfrage trägt die letzten 16
als Beispiele mit (Titel, Feed, deine Wahl und der Vorschlag, wo du anders entschieden
hast) und die Bilanz des Feeds (was du bei seinen letzten 20 Einträgen gewählt hast). Das
Modell selbst lernt nicht dazu, es sieht nur diesen Kontext. Ob das hilft, zeigt Zustand:
„Befolgt ohne Beispiele“ gegen „Befolgt mit Beispielen“ (Fassung der Anfrage je Urteil,
`TRIAGE_PROMPT`). An Jev
gehen nur Titel, Quelle, Feed, Gruppe und Auszug öffentlicher Feed-Einträge, die
Titel der zuletzt behaltenen Texte und die Titel früher entschiedener Einträge
öffentlicher Feeds samt Wahl, auch der verworfenen, nie Notizen. Feeds mit Zugangsdaten oder mit einem
Schlüssel in der Adresse (`?token=`, `?key=`, `?sig=` …, lange Zufallspfade) bleiben ganz
außen vor, auch ihre Titel; was mit Login geholt wurde, bleibt privat, auch wenn der
Feed später gelöscht wird oder das Login verliert. Ein abgelehnter Key oder ein leeres Kontingent kostet
keinen der drei Versuche je Eintrag. Die Version ist gepinnt
(Standard `jev-1.14.0`); Aliase wie `jev-latest` lehnt das Cockpit ab. Ohne Key bleibt
der Eingang, wie er war. Keine Umgebungsvariable.

Das Holen ist gegen SSRF geschützt: nur `http`/`https`, keine Zugangsdaten in der
Adresse, und jede Adresse wird nach der DNS-Auflösung geprüft, auch nach jeder
Weiterleitung (höchstens 5). Abgelehnt werden Loopback, private Netze, Link-Local
(samt Metadaten-IP `169.254.169.254`), CGNAT, Multicast und reservierte Bereiche,
für IPv6 `::1`, `::`, `fc00::/7`, `fe80::/10` und IPv4-mapped Adressen. Verbunden
wird genau mit der geprüften IP (eigene `lookup`-Funktion), DNS-Rebinding läuft
damit ins Leere. Höchstens 5 MB und 15 Sekunden je Artikel. Den Zeichensatz
nimmt das Cockpit aus dem `Content-Type`, sonst aus `<meta charset>` (auch
`http-equiv`) oder `<?xml encoding?>` im Dokument, eine BOM geht vor. Steht hinter
der Adresse ein PDF (etwa aus Safari geteilt), wird dessen Text gespeichert wie
beim Hochladen (höchstens 20 MB). Gibt eine Website vielen Artikeln dieselbe
kanonische Adresse (`<link rel="canonical">` auf die Startseite oder eine Rubrik),
legt das Cockpit sie nicht zusammen: Eine Canonical auf die Startseite zählt für
Artikel darunter nicht, und über die Canonical gilt ein Text nur als schon
gespeichert, wenn auch der Titel passt. Ohne JavaScript steht die Adresse nach
einem Fehler beim Speichern wieder im Feld.

Der Artikeltext wird streng nach Allowlist gesäubert (`sanitizeHtml` in
`src/lesen/extract.js`, auch für Mails und Feeds gedacht): kein Skript, kein Stil,
keine Frames, keine Event-Attribute, Links nur `http`, `https` und `mailto`.
Bilder und Videos werden zu Links, die Content-Security-Policy lädt weiter nichts
von fremden Servern.

Der **Stapel** (`/lesen/stapel`) hat eine Werkzeugzeile: links das Zeitfenster
(Alle · 5 · 15 · 30 · 60 Min.), rechts die Sortierung oder, mit Zeitfenster, der
Füllbalken („12 von 15 Min.“); „Unterwegs hören“ und „Folge erzeugen“ stehen im
Seitenkopf. Jeder Eintrag ist Titel plus eine Metazeile, die ganze Zeile führt zum
Text; Angefangenes zeigt den Stand als dünnen Balken mit Prozent. Rechts steht das
Ingest-Abzeichen, „Im Vault ablegen“ im Menü „⋯“. Eingang, Stapel, Markiert,
Wiedersehen und Feeds stehen am Desktop in einer ruhigen Spalte (880 px) statt
über die volle Seitenbreite.

Die **Leseansicht** (`/lesen/doc?id=…`, VCP-71) zeigt den Text in Leseschrift mit
Fortschritt, Restzeit und der Entscheidung nach dem Lesen (ohne JavaScript als Formular),
über dem Text und noch einmal an seinem Ende. Am Desktop steht links der Stapel als
schmale Spalte, rechts Querverbindungen, Markierungen und zugeklappt die
Tastenkürzel. Die Schrift stellt man im Menü „Aa“ neben der Quelle ein; „Fokus“
(Taste F, wird gemerkt) blendet Unternavigation und Seitenspalten aus, „Verbinden“
zeigt seine Treffer dann als Blatt unten rechts. Mit
JavaScript (`/static/lesen-doc.js`) speichert sie die Lesestelle beim Scrollen;
`#weiter` springt dorthin. Ein Strich am Rand zeigt den aktiven Absatz; J/K oder
die Pfeiltasten ↓/↑ springen von Absatz zu Absatz (ein Absatz, der länger als der
Bildschirm ist, scrollt mit den Pfeilen erst zu Ende), H, N und L wirken ohne
Auswahl auf ihn. Markiert wird per Textauswahl über eine Leiste unten
(Markieren · Notiz · Verbinden · In Inbox), am iPhone also nicht im Weg des
Systemmenüs. Eine Markierung merkt sich Zitat, etwas Text davor und danach und die
ungefähre Stelle (`src/lesen/anchor.js`). So sitzt sie auch nach erneutem Holen
oder Umformatieren wieder richtig. Eingesetzt werden die Markierungen beim
Ausliefern als `<mark>` nur um Textstücke. „In Inbox“ legt das Zitat mit Quelle
über die Schnelleingabe als Notiz „Zitat aus <Titel>“ in der Vault-Inbox an.
Rückgängig nach „Entfernen“ legt die Markierung mit derselben ID und ihrem Stand
im Wiedersehen neu an. Unter **Markiert** stehen
alle Markierungen, filterbar nach Quelle und Thema (Werkzeugzeile über der Liste).

**Unterwegs hören** (`/lesen/hoeren?zeit=15`, VCP-79, Knopf im Kopf des Stapels): Die
Texte des Zeitfensters werden zur Wiedergabeliste. Vorgelesen wird auf dem Gerät
mit der Web Speech API (`speechSynthesis`, deutsche Stimme bevorzugt), ohne
Serverkosten, oder mit ElevenLabs (unten, „Stimme vom Server“). Bedienung: Abspielen/Pause, Nächster Text, Tempo (0,8× bis 1,8×,
im Browser gemerkt) und **Das hier merken**, das den gerade gesprochenen Satz
markiert. Vorgelesen wird im [Player des Cockpits](#player-beim-seitenwechsel), der
beim Wechsel auf andere Seiten weiterläuft. Den Text liefert der Server (`/lesen/hoeren/text?id=…`): Lesetext und
Sätze mit Zeichenpositionen wie in `src/lesen/anchor.js`. Nach jedem Satz
speichert die Seite den Anfang des nächsten als Lesestelle; die Leseansicht
springt mit `#weiter` genau dorthin, und das nächste Hören setzt dort fort. Ohne
JavaScript listet die Seite nur die Texte. Das Zeitfenster rechnet mit der
Hördauer, 150 Wörtern pro Minute bei Tempo 1× (Lesen: 220). In der iOS-App (erkannt an
`window.webkit.messageHandlers.cockpit`) zeigt die Seite nur **Abspielen**, und
das schickt `{type: 'hoeren', zeit}` an den nativen Player der App (VCP-94)
statt die Sprachausgabe zu nutzen.

Was über iOS bekannt ist, und was nicht:

- Bekannt aus Berichten, nicht selbst geprüft: Web-Audio und Sprachausgabe einer
  Home-Screen-App hören auf, sobald sie nicht mehr im Vordergrund ist oder der
  Bildschirm sperrt ([WebKit-Bug 198277](https://bugs.webkit.org/show_bug.cgi?id=198277),
  Stand 2019/2020). Selbst nativ pausiert `AVSpeechSynthesizer` laut einem Bericht
  beim Sperren und spricht erst nach dem Entsperren weiter
  ([Apple-Forum](https://developer.apple.com/forums/thread/849627)).
  `speechSynthesis` unterbricht außerdem andere Medien wie Musik oder Podcasts
  ([WebKit-Bug 218815](https://bugs.webkit.org/show_bug.cgi?id=218815)).
- Deshalb hält die Seite beim Abspielen den Bildschirm wach (Screen Wake Lock,
  falls der Browser ihn kennt). Das hilft nur, solange das Gerät nicht gesperrt
  und die App vorn ist. Ob Wake Lock in der Home-Screen-App greift, ist **ungeprüft**.
- Wird die Seite wieder sichtbar und spricht nichts mehr, liest sie den aktuellen
  Satz neu. Weil jeder Satz erst nach dem vorigen angestoßen wird, hört die
  Wiedergabe spätestens nach dem laufenden Satz auf, wenn iOS das Script anhält.
- **Ungeprüft** ist das Verhalten auf aktuellem iOS insgesamt, als Safari-Tab wie
  als Home-Screen-App. Auf dem iPhone prüfen: Bildschirm mitten im Satz sperren
  (spricht es weiter, und geht es nach dem Satz weiter?), App wechseln,
  mit AirPods, Tempo, ob eine deutsche Stimme da ist (Einstellungen →
  Bedienungshilfen → Gesprochene Inhalte → Stimmen) und ob die Leseansicht danach
  an der richtigen Stelle steht.

**Stimme vom Server (ElevenLabs):** Steht unter **Einstellungen → Vorlesen** ein
ElevenLabs-API-Key (oder `ELEVENLABS_API_KEY`, siehe [Betrieb](#betrieb)), liest
ElevenLabs statt des Geräts vor, im Browser und in der iOS-App. Der Server holt
jeden Satz einzeln (`POST /v1/text-to-speech/{voice}`, MP3 44,1 kHz/128 kbit/s,
Satz davor und danach als `previous_text`/`next_text` für den Tonfall) und
liefert ihn über `/lesen/hoeren/audio?id=…&von=…&bis=…` bzw. `/api/app/audio`
aus. `von`/`bis` sind Zeichen im Lesetext wie die Sätze: Vorgelesen wird nur Text
aus dem Stapel, kein beliebiger, und der Key verlässt den Server nie. Jede Antwort
liegt im Cache (`TTS_CACHE_DIR`), ein zweites Hören kostet kein Kontingent. Die
Seite spielt über ein `<audio>`-Element mit Media Session (Sperrbildschirm,
Kopfhörer), lädt den nächsten Satz schon vorab und den ersten beim Öffnen, damit
„Abspielen“ ihn noch im Tipp startet (sonst bleibt iOS stumm). Tempo über
`playbackRate`. Lehnt ElevenLabs ab (Kontingent, Key, Stimme) oder fehlt das Netz,
meldet die Seite das einmal und liest mit der Gerätestimme weiter.

**Folgen** (`/lesen/folgen`, im Stapel „Folge erzeugen“): eine MP3 aus Texten des
Stapels, im Hintergrund erzeugt. Auf `/lesen/folgen/neu?zeit=30` stehen die Texte
des Zeitfensters zum Abhaken, die Art und die geschätzten Zeichen bei ElevenLabs.
Neben den Fenstern des Stapels gibt es 120 und 240 Minuten: Podcast und Report
verdichten, also passen mehr Texte hinein, als die Folge Minuten hat (höchstens
40 Texte; Claude bekommt bis zu 300.000 Zeichen, gerecht auf die Texte verteilt).

- **Vorlesen**: die ganzen Texte nacheinander mit der Stimme vom Vorlesen, je Text
  Titel und Quelle vorweg. Ohne Claude. Satz für Satz mit denselben Anfragen wie
  beim Streamen, also über denselben Cache: Was schon gehört oder in der App
  offline geladen wurde, kostet nichts mehr (die Schätzung rechnet es heraus),
  und was die Folge erzeugt, ist danach beim Streamen gratis.
- **Podcast** (5, 10, 20 oder 30 Minuten): Claude schreibt ein Gespräch, A moderiert,
  B ordnet ein; ElevenLabs spricht es mit Text-to-Dialogue (`eleven_v3`, höchstens
  1800 Zeichen je Anfrage, die Abschnitte hängen in einer MP3 hintereinander).
  Stimmen unter **Einstellungen → Vorlesen → Folgen** (Standard: Moderation = Stimme
  vom Vorlesen, Gast „Sarah“ `EXAVITQu4vr4xnSDxMaL`).
- **Report** (5, 10, 20 oder 30 Minuten): Claude schreibt einen Bericht mit Überblick,
  Kernaussagen je Text, Querverbindungen und offenen Fragen, dazu eine
  Sprechfassung; eine Stimme liest sie.

Podcast und Report schreibt Claude in der **Sprache** unter **Einstellungen →
Vorlesen → Folgen** (Standard Deutsch; außerdem Englisch, Französisch, Spanisch,
Italienisch, Niederländisch), auch wenn die Texte in einer anderen Sprache sind.
ElevenLabs erkennt die Sprache am Text. Jede Folge merkt sich die Sprache beim
Anlegen; im Transkript steht sie als `sprache` (nur, wenn nicht Deutsch), die
Abschnittsüberschriften bleiben deutsch.

Podcast und Report lassen sich weiter einstellen:

- **Ton**: Ausgewogen (Standard), Locker, Kritisch (Argumente prüfen, Lücken und
  Widersprüche benennen) oder Tiefgang (weniger Punkte, gründlich erklärt).
- **Schwerpunkt** (optional): bis zu fünf Themen der gewählten Texte (häufigste
  zuerst) und/oder ein eigener Wunsch in einer Zeile (höchstens 200 Zeichen).
  Claude legt das Gewicht darauf und sagt, wenn die Texte dazu wenig hergeben.
- **Gleich mit Audio?** Mit „Erst nur Transkript“ schreibt Claude nur das Skript
  und legt das Transkript im Vault an; bei ElevenLabs kostet das nichts (es geht
  sogar ohne ElevenLabs-Key). Die Karte zeigt dann „Transkript lesen“ und
  **Audio erzeugen**: Das spricht dasselbe gesicherte Skript, Claude schreibt nicht
  noch einmal.

Ton und Schwerpunkt stehen im Transkript als `stil`, `themen` und `schwerpunkt`
im Frontmatter und als Zitatzeile unter dem Titel (nur, wenn gewählt).

**Folge zu einem Thema** (`/lesen/folgen/thema`, auf der Folgen-Seite „Zu einem
Thema“): Podcast oder Report nicht aus dem Stapel, sondern über den ganzen Vault,
wie die Audio-Reports für Autofahrten. Eingaben: das Thema, optional Ziele, Anlass
oder Schwerpunkte, ob auch im Internet recherchiert wird (Standard ja) und die
Länge, frei zwischen 5 und 240 Minuten (Vorschläge 15 Min. bis 2 Std.). Dann:

1. **Claude recherchiert** als Agent. Den Vault liest es über einen eigenen
   MCP-Server, den das Cockpit nur für diesen Lauf auf `127.0.0.1` mit zufälligem
   Port und Token startet (`src/lesen/research-mcp.js`): `vault_search`,
   `vault_read`, `vault_links`, `vault_similar`, `vault_list`, nur lesend und ohne
   Schalter für Vertrauliches; vertrauliche Ordner bleiben zu, Ausgeschlossenes
   steht ohnehin nicht im Index. Mit Internet dazu `WebSearch` und `WebFetch`;
   Suchanfragen sollen keine persönlichen Details aus dem Vault enthalten. Weitere
   Werkzeuge gibt es nicht (kein Bash, kein Schreiben). Ergebnis: Titel,
   Überblick, ein Dossier mit Quellenkürzeln (`[V3]` Vault, `[W2]` Web), ein
   Kapitelplan (ab etwa 15 Minuten ein Kapitel je rund 12 Minuten, keins länger
   als 20, höchstens 30) und die Quellen. Als Vault-Quelle zählt nur, was Claude
   auch gelesen hat; ohne Internet fallen Webquellen weg.
2. **Claude schreibt Kapitel für Kapitel**, wie die übrigen Folgen ohne
   Werkzeuge, nur aus dem Dossier, mit dem Kapitelplan und dem Ende des vorigen
   Kapitels für den Anschluss. So gehen auch Folgen von Stunden.
3. **Transkript** im Vault wie oben, mit `quelle: thema`, `thema`, `ziel`,
   `internet`, `web` (Adressen) und `quellen` (Wikilinks auf die gelesenen
   Notizen) im Frontmatter; darunter Ziele als Callout, Überblick, die Kapitel
   (`## Kapitel 1: …`), `## Recherche` mit dem Dossier und die Quellen.
4. **Stimmen sprechen**: beim Report sagt die Stimme jedes Kapitel an.

Die Recherche dauert meist 5 bis 20 Minuten (Abbruch nach 45), jedes Kapitel ein
bis zwei. Die Karte zeigt „Claude recherchiert“ und dann „Claude schreibt Kapitel 3
von 8, aus 14 Notizen und 5 Webquellen“. Das Dossier liegt als
`<id>.recherche.json`, jedes fertige Kapitel sofort im Skript: Nach einem Fehler
(etwa dem Abo-Limit) oder einem Neustart schreibt **Fortsetzen** nur die fehlenden
Kapitel, ohne neue Recherche. Kosten wie bei Podcast und Report: 900 Zeichen je
Minute bei ElevenLabs (zwei Stunden also rund 108 000), dazu das Claude-Abo.
`/api/lesen/folgen/thema` liefert die Vorgaben als JSON, angelegt wird mit
`POST /aktion/lesen/folge/thema` (`art`, `thema`, `ziel`, `minuten`, `internet=1`,
`audio=0` für erst nur das Transkript). Sprache und „Erst nur Transkript“ gelten
wie unten; Ton und Schwerpunkt der Texte gibt es hier nicht, dafür das Feld für
Ziele.
In der iOS-App erscheinen Themen-Folgen in der Liste und spielen im Player; ein
eigenes Formular dort fehlt noch.

Podcast und Report landen als Transkript im Vault, unter
`30-ressourcen/audio-reports/` neben den übrigen Audio-Reports, als
`JJJJ-MM-TT-<art>-<titel>.md` (gibt es den Namen schon, mit Kurz-ID dahinter).
Angelegt wird die Notiz, sobald Claudes Skript da ist, also schon vor dem
Sprechen, und je Folge nur einmal, auch beim Fortsetzen. Im Frontmatter stehen
`type: folge`, `art` (`podcast` oder `report`), `titel`, `erzeugt`, `minuten`,
`quellen` (Wikilinks auf die Lesestapel-Notizen der Texte, soweit es sie gibt) und
`ingest: offen`, damit ein Claude-Skill sie später ins Wiki holt. Darunter beim
Report der Bericht und `## Sprechfassung`, beim Podcast `## Gespräch` (je
Wortbeitrag ein Absatz, **Moderation** oder **Gast**), zuletzt `## Quellen`
(Wikilink auf die Lesestapel-Notiz, sonst die URL). Claudes Text ist entschärft
wie beim [Ingest](#ingest-ins-wiki). Lässt sich die Notiz nicht anlegen (Vault nur
lesbar, Ordner vertraulich, ausgeschlossen oder Readwise), steht das im Log und
die Folge entsteht ohne Transkript. Vorlesen bekommt keine Notiz,
das sind die Texte selbst. Ist eine Folge fertig, gleich welcher Art, bekommen ihre
Texte den Vermerk „gehört“ und gelten als gelesen: Sie verlassen den Stapel und
warten unter [Weiter](#lesen) → Anhören, bis die Folge selbst gehört ist, dann unter
Entscheiden. Scheitert der Vermerk, bleibt die Folge trotzdem fertig.

**Gehört je Folge:** Der Player meldet die Stelle (`POST /aktion/lesen/folge/stelle`
mit `stelle` und `dauer` in Sekunden, höchstens alle 30 Sekunden, beim Anhalten und
am Ende); kurz vor Schluss (letzte 15 Sekunden oder 95 %) ist die Folge gehört
(`heard_at` in `folgen.json`). Von Hand geht es mit „Als gehört markieren“ bzw.
„Doch nicht gehört“ (`POST /aktion/lesen/folge/gehoert`, `gehoert=1|0`, mit
Rückgängig); „Doch nicht gehört“ nimmt nur den Vermerk an der Folge zurück, die
Texte bleiben gehört. Die Liste ordnet nach Gruppen: **Zum Hören** (angefangene
zuerst, mit „angefangen, bei 3:05“), **Entsteht** (auch fehlgeschlagene), **Nur
Transkript** und eingeklappt **Gehört** (kleinere, leisere Karten). Im JSON trägt
jede Folge `listen` (`neu`, `angefangen`, `gehoert`), `heardAt` und `position`.
Ein reines Transkript (ohne Audio) lässt sich ebenso „Als erledigt markieren“
(gleiche Aktion, `listen` dann `neu` oder `gehoert`); es rückt unter **Gehört**, die
Texte bekommen den Vermerk. Wird später doch Audio erzeugt, steht die Folge wieder
unter **Zum Hören**.
Folgen, die vor dieser Unterscheidung fertig wurden, gelten beim ersten Start als
gehört. Die iOS-App meldet das Hören noch nicht; dort bis dahin „Als gehört markieren“.

Claude läuft über die Claude Code CLI im Container (`claude -p`, im Image
installiert, Version per Build-Arg `CLAUDE_CODE_VERSION`, leer = ohne) mit dem
Abo-Token `CLAUDE_CODE_OAUTH_TOKEN`: keine Werkzeuge (`--tools ""`), `--safe-mode`
(kein CLAUDE.md, keine Hooks, Skills, Plugins oder MCP-Server), leeres
Arbeitsverzeichnis, die Texte über stdin, das Ergebnis als JSON nach
`--json-schema`. Nur die Recherche zu einem Thema bekommt Werkzeuge (siehe oben);
weil `--safe-mode` auch MCP-Server abschaltet, läuft sie stattdessen mit
`--setting-sources ""` (keine Einstellungsdateien, Hooks oder Plugins), einem
frischen `CLAUDE_CONFIG_DIR` wie beim Einpflanzen, `--disable-slash-commands`,
`--strict-mcp-config` und den erlaubten Werkzeugen als Liste. Modell unter **Einstellungen → Vorlesen → Folgen**, Standard
`sonnet`, das schont das Abo-Limit. Es entsteht immer nur eine Folge zugleich.

Bezahltes geht nicht verloren: Claudes Skript liegt als `<id>.skript.json`, sobald
es da ist, die schon gesprochenen Abschnitte bleiben in `<id>.mp3.part`. Nach einem
Fehler setzt **Fortsetzen** dort an und bezahlt nur, was fehlt; nach einem Neustart
(Deploy) läuft eine Folge mit Skript von selbst weiter. Nur wenn Claude noch nicht
fertig war, muss Claude noch einmal schreiben, das entscheidet man selbst
(„Erneut versuchen“).

Die Liste zeigt jede Folge als Karte: entstehende mit Schritten (Eingereiht →
Claude schreibt → Stimmen sprechen → Fertig, bei „erst nur Transkript“ Eingereiht →
Claude schreibt → Transkript fertig), Fortschrittsbalken und geschätzter
Restzeit, live über `/lesen/folgen/stand`; reine Transkripte mit „Transkript
lesen“ und „Audio erzeugen“ (`POST /aktion/lesen/folge/sprechen`). Fertige
Folgen und Transkripte bieten **Texte ingesten** (`POST /aktion/lesen/folge/ingest`):
Ingest-Entwürfe für die Texte der Folge, auch wenn sie nach dem Hören schon
„Fertig, weg“ sind. Bei mehreren Texten klappt erst eine Auswahl auf (in der App
ein Blatt): die noch offenen Texte zum Abhaken, keiner vorgewählt, die übrigen
mit ihrem Stand; angestoßen werden nur die gewählten (`doc`, mehrfach, oder
`docs` mit Kommas; ohne Auswahl wie früher alle). Darunter steht der Stand („Ingest: 1 bereit zum Prüfen · 1 im
Wiki“), geprüft wird wie sonst unter Lesen → Ingest; fertige mit großem Abspiel-Knopf
(`/static/lesen-folgen.js`): Stelle, ±15/30 Sekunden, Tempo, gemerkte Stelle je
Folge, Titel und Knöpfe auf dem Sperrbildschirm über die Media Session, bei
Podcast und Report mit „Im Vault“ aufs Transkript. Abgespielt wird im
[Player des Cockpits](#player-beim-seitenwechsel), die Folge läuft also auf
anderen Seiten weiter. In der
iOS-App öffnet der Knopf den nativen Player (`/api/app/folge`, siehe
[ios/README.md](ios/README.md)). Die MP3 kommt mit `Range`
(`/lesen/folgen/audio?id=…`), damit Safari sie spielt und Vorspulen geht; die
Content-Security-Policy der Seiten erlaubt Audio dafür mit `media-src 'self' blob:`.
Beim Zusammensetzen bleiben nur die Audio-Frames: ohne ID3 und ohne den Info-Frame,
den ElevenLabs an den Anfang jedes Stücks schreibt. Der nennt nur die Länge seines
Stücks, und iOS/Safari hielten die ganze Folge sonst für so lang wie das erste.
Ältere Folgen bereinigt der Dienst beim Start einmal; die App lädt sie dann neu.

Kosten: ElevenLabs rechnet nach Zeichen. Ein Text mit 15 Minuten Lesezeit hat
rund 20 000 Zeichen; mit `eleven_multilingual_v2` kostet das 20 000 Credits, mit
`eleven_flash_v2_5` die Hälfte bei etwas weniger natürlicher Betonung. Das Modell
steht unter **Einstellungen → Vorlesen → Stimme und Modell**. Beim Öffnen von
`/lesen/hoeren` holt die Seite schon den ersten Satz, auch ohne Abspielen.

#### Player beim Seitenwechsel

Folgen und „Unterwegs hören“ spielen im Player des Cockpits (`/static/player.js`,
auf jeder Seite vor den Seitenskripten, `window.cockpitPlayer`). Er hält Audio,
Sprachausgabe, Media Session und eine Leiste unten (über der Tableiste, am
Desktop als Karte): Abspielen/Pause, Titel mit Link zurück zur Seite, bei Folgen
Stelle und ±15/30 Sekunden, beim Hören „Das hier merken“ und „Nächster Text“,
dazu Meldungen (etwa „Die Gerätestimme liest weiter“, mit Rückgängig beim
Merken) und Schließen. Die Seiten `/lesen/folgen` und `/lesen/hoeren` zeigen nur
seinen Stand und geben ihre Knöpfe weiter. Es spielt immer nur eins: Eine Folge
löst das Hören ab und umgekehrt, die Stelle der Folge bleibt gemerkt.

Weiter läuft es so: Solange etwas geladen ist, fängt der Player Links,
Formulare und Wechsel aus Scripten (`cockpitWechsel`) im Cockpit ab und macht
die Seite zur Hülle. Die Seiten laden dann in einem Rahmen
(`<iframe name="cockpit-seite">`), Formulare schickt der Browser selbst dorthin
(`target`), Leiste und Ton bleiben im obersten Dokument und spielen ohne Pause.
Die Seitenskripte bleiben, wie sie sind; im Rahmen nehmen sie den Player der
Hülle (gleiche Herkunft). Adresse und Titel folgen dem Rahmen (`replaceState`),
Neuladen öffnet also die Seite, auf der man ist (ohne Ton). Zurück geht durch
die Seiten im Rahmen bis zur Ausgangsseite. Anmelden und Abmelden laufen im
ganzen Fenster (`target="_top"`): Ist die Sitzung abgelaufen, zeigt `/login` im
Rahmen (`Sec-Fetch-Dest: iframe`) statt Pocket ID einen Link zur Anmeldung,
denn Pocket ID lässt sich nicht einrahmen. Externe Links öffnen wie bisher in
einem neuen Tab.

Im Browser geprüft (Chromium): Ton läuft über Navigation, Links und Formulare im
Rahmen, Weiterleitung nach dem Absenden und Zurück. **Ungeprüft** ist das
Verhalten in Safari auf dem iPhone, als Tab wie als Home-Screen-App: ob ein
Tipp im Rahmen das Abspielen in der Hülle freigibt, Sperrbildschirm und ob die
sicheren Ränder (Notch, Home-Indikator) im Rahmen stimmen. Für Hintergrund auf
dem iPhone ist die [iOS-App](ios/README.md) der verlässliche Weg.

**Ingest-Oberfläche** (`src/lesen/ingest-page.js`, nur mit Ingest-Dienst, siehe
[Ingest](#ingest)): In der Unternavigation steht **Ingest** zwischen Stapel und
Folgen, mit der Zahl der bereiten Entwürfe. Die Übersicht `/lesen/ingest` zeigt
bereite Entwürfe als flache Zeilen (Titel, Quelle und Lesezeit, eine Zeile Inhalt
aus der TL;DR, rechts „9 Vorschläge · 4 zu entscheiden“ und „Prüfen“; die ganze
Zeile ist der Link, was genau angeboten wird, steht im Tooltip), darunter **In Arbeit** und
**Fehler** (mit „Erneut entwerfen“) und im Kopf **Ganzen Stapel entwerfen** (für
Texte ohne Entwurf und fehlgeschlagene, wie der Dienst; verworfene nicht). Die
Prüfansicht `/lesen/ingest/doc?id=…` ist zum Bewerten in ein, zwei Minuten gedacht
und hat ab etwa 1000 px zwei Spalten. Links **Verstehen**:
**Das Wichtigste** (Kernaussagen, Neu für dich, Widerspricht mit dem
Hinweis auf `/wiki-lint`, Hinweise; Bestätigt und Dockt an nur für Seiten, zu
denen es keinen Vorschlag zum Abhaken gibt, sonst zählt sie ein Satz), darunter
zum Aufklappen der Text der Source-Page, der Worklog und die Tastenkürzel. Rechts
**Entscheiden**, die Spalte bleibt beim Scrollen stehen: **Zu entscheiden** (alles,
was der Entwurf nicht vorausgewählt hat, meist Synthesen, Fragen und neue Seiten,
als kompakte Karten mit Kennzeichen, Summary, „Warum“ und Text zum Aufklappen;
dazu „Synthese ergänzen“ mit dem Titel der bestehenden Synthese, Öffnen-Symbol und
„Was ergänzt wird“), **Wird übernommen** (das Vorausgewählte, zugeklappt mit
Zählung „5 vorausgewählt: 2 Verknüpfungen · 1 Bestätigung …“, aufgeklappt
gruppiert zum Abwählen: Verknüpfen, Bestätigungen, neue Seiten, Relationen) und die
**Source-Page** als Zeile (Titel, Pfad, Konfidenz); „Bearbeiten“ klappt Titel,
Summary (Zähler bis 80), TL;DR, Slug und Tags auf, zugeklappt werden sie
unverändert mitgesendet. Schmal steht dasselbe in einer Spalte: Digest, Zu
entscheiden, Wird übernommen, Source-Page. Eine
bestehende Seite öffnet das Symbol „↗“ neben dem Häkchen; Wikilinks in Claudes
Text erscheinen mit dem Titel der Seite (aus `links` des Dienstes, sonst aus
Digest und Vorschlägen), unbekannte als lesbarer Text.
**Ins Wiki übernehmen** (am Fuß der rechten Spalte, immer sichtbar, mit der Zahl
der gewählten Elemente; schmal als Leiste unten, auf
dem Handy nur der Knopf) führt zum nächsten bereiten Entwurf, die Meldung
verlinkt die neue Source-Page und nennt Verknüpfungen, Bestätigungen und ergänzte
Synthesen getrennt.
Bereite Entwürfe stehen überall ältester zuerst (nach Entwurfszeit, wie eine
Warteschlange): in der Übersicht, auf der Prüfseite („1 von N“, J/K), unter
„Weiter“ → Prüfen („Ersten prüfen“) und in der App-JSON.
Darunter leise **Neu entwerfen**, **Ohne Wiki erledigen** (gelesen, weg, mit
Rückgängig) und **Entwurf verwerfen** (der Text bleibt auf dem Stapel). Ohne
JavaScript ist alles ein Formular; mit `/static/lesen-ingest.js` gibt es
„alle/keine“ je Gruppe, Tasten (J/K nächster/voriger Entwurf, Leertaste = Häkchen,
Enter zweimal = übernehmen, E = ohne Wiki erledigen) und den Live-Stand über
`/lesen/ingest/stand`. Im Stapel trägt jeder Text ein Abzeichen („Ingest
bereit“, „wird entworfen…“, „Ingest-Fehler“) oder den Knopf **Ingest
entwerfen**. Die Leseansicht zeigt nur das Abzeichen (**Ingest prüfen**); dort
entwirft **Ingest entwerfen** (V) nach dem Lesen. **Ohne Wiki erledigen** lässt einen
schon archivierten Text (etwa nach V) archiviert, statt ihn auf „Weg“ zu setzen.
Was Claude schreibt, gilt als Fremdtext: maskiert, Markdown nur über den
Vorschau-Renderer des Cockpits. Für die App: `/api/lesen/ingest` und
`/api/lesen/ingest/doc?id=…` (ohne Dienst `enabled: false`), `ingest` je Eintrag
in `/api/lesen/stapel` (dazu `ingestAvailable`) und in `/api/lesen/doc`. Claudes
Texte kommen dort zusätzlich als Baum wie in `/api/notiz` (`kern` je Karte, `view`
in der Prüfansicht: Digest, Source-Page mit Sperren, Vorschläge mit Titel,
Kennzeichen und `open` nur für bestehende Seiten, `halted` beim Abbruch), dazu
`error` (roh, auch der Abbruch), `available` und `links`; für einen Text ohne
Entwurf ist `ingest.status` null.

**Wiedersehen** (`/lesen/wiedersehen`, VCP-74) holt Markierungen nach einem
einfachen Leitner-Schema zurück: Box 1 bis 5 mit 1, 3, 7, 21 und 60 Tagen
Abstand, eine neue Markierung ist nach einem Tag dran. Je Karte: **Behalten**
rückt eine Box weiter, **In eigenen Worten** legt Zitat, eigene Worte und Quelle
als Notiz in der Vault-Inbox an und rückt ebenfalls weiter, **Loslassen** nimmt
die Markierung nur aus der Wiederholung (gelöscht wird nichts). Wie im Eingang
gehen Wischen (← Loslassen, → Behalten) und Tasten (L, B oder Enter, W für eigene
Worte). Rückgängig steht in der Meldung und, für die letzte Entscheidung von
heute, dauerhaft auf der Seite (Taste Z); nach „In eigenen Worten“ bleibt die
Notiz in der Inbox liegen, und die Meldung sagt das. Alles geht auch ohne
JavaScript. Höchstens 20 Karten am Tag, der
Rest kommt morgen. Darunter die Woche (`?woche=2026-W43`, aus dem
Wochenrückblick verlinkt): Zahlen, Balken je Thema (ohne Thema je Quelle) und
Export als Markdown. Ist ein Embedding-Server eingestellt, bettet das Cockpit die
Markierungen der Woche ein (nur im Speicher) und zeigt ähnliche aus
verschiedenen Texten als „Querverbindung entdeckt“, mit „Als eigene Notiz
anlegen“. Ohne Embedder oder wenn Ollama nicht antwortet, fehlt der Kasten.

Abhängigkeiten dafür: `@mozilla/readability` und `linkedom` (reines JavaScript,
feste Versionen).

**Nach dem Lesen entscheiden** (VCP-96): In der Leseansicht steht
**Fertig, weg** (Taste E) neben **Ingest entwerfen** (Taste V; ohne
Ingest-Dienst heißt der Knopf **In den Vault**). V schickt
`volltext=1` und `wiki=1`: Notiz mit Volltext, Text archiviert, danach reiht das
Cockpit einen Ingest-Entwurf ein (die Notiz bekommt dann kein `ingest: offen`).
Ein schon bereiter Entwurf (etwa aus dem Nachtlauf) bleibt, außer es gibt seit
ihm neue oder geänderte Markierungen, dann wird neu entworfen; Übernommenes
bleibt. Kann das Cockpit nicht entwerfen (kein Dienst, Claude nicht da), steht
`ingest: offen` für den Skill in der Notiz und die Meldung sagt es. In der
iOS-App macht „Ingest entwerfen“ dasselbe; danach bleibt die Leiste „Wiki“ mit dem
Stand stehen, und ist der Entwurf fertig, öffnet sich die Prüfansicht von selbst (einmal,
nur solange die Leseansicht zu sehen ist). „Nur in den Vault, ohne Wiki“ steht im Menü
„Aktionen“. Ohne `wiki` (etwa **Nur in den Vault** unter „Weiter“ oder ältere
App-Versionen) bleibt es bei der Notiz, und wer `volltext` nicht mitschickt,
bekommt wie bisher keinen. „Fertig, weg“ setzt den Status `weg` mit
Lesedatum (`read_at`) und schreibt nichts in den Vault; eine schon vorhandene
Notiz bleibt unangetastet. Aus der Leseansicht schließt „Fertig, weg“ den
Artikel: Im Web geht es zurück in den Eingang (lag er dort) oder auf den
Stapel, in der App zurück zur vorigen Ansicht; die Meldung mit **Rückgängig**
kommt mit. „Weg“ im Eingang hat kein Lesedatum, das Aufräumen
unterscheidet beides: Stündlich löscht das Cockpit Texte, die seit mehr als
**Verworfenes löschen nach Tagen** (Einstellungen → Lesestapel, Standard 30,
0 = nie) ohne Lesedatum auf „Weg“ stehen; Gehörtes und Texte mit Markierungen
bleiben, Feed-Einträge kommen danach nicht wieder. „In den Vault“ legt die Lesestapel-Notiz an oder
frischt sie auf, auch ohne Markierungen, mit `lesestatus: gelesen`, `gelesen:`
und der Kurzfassung; mit `volltext` kommt der Artikel als Markdown in einen
eigenen generierten Bereich unter „## Text“ (vor „## Eigene Gedanken“) und,
wenn das Cockpit nicht selbst entwirft, `ingest: offen` ins Frontmatter. Der Text ist dann archiviert (`archiv`). Im
Eingang (Knopf, Taste A) und auf dem Stapel (je Eintrag im Menü „⋯“) gibt es
**Im Vault ablegen**: Notiz immer mit Volltext, `lesestatus: ungelesen` und
ohne `gelesen:`; der Text bekommt den Status `abgelegt` und verlässt Eingang
und Stapel. Wer ihn später doch liest und „In den
Vault“ wählt, bekommt `lesestatus: gelesen` und `gelesen:` nachgetragen, der
Volltext bleibt, wie er ist. Notizen von vor VCP-96 ohne Kurzfassung bekommen
sie bei „In den Vault“ und „Im Vault ablegen“ nachgetragen (VCP-98), als eigenen
generierten Bereich `kurzfassung` vor „## Markierungen“, nie in den Text
darüber. Liegt die Notiz inzwischen in einem vertraulichen oder importierten
Ordner, schreibt das Cockpit nichts, meldet das und lässt den Status, wie er
ist (vorher stand der Text dann still im Archiv). Alle drei lassen sich rückgängig machen (Status
zurück, im Eingang auch mit Z); eine schon geschriebene Notiz bleibt dabei
stehen. Ohne Netz gehen die Entscheidungen der Leseansicht in den Puffer und
später raus. Das HTML → Markdown macht `htmlToMarkdown` in
`src/lesen/extract.js` über dieselbe Allowlist wie `sanitizeHtml`: Absätze,
Überschriften (zwei Ebenen tiefer, unter „## Text“), Listen, Zitate, Code,
Links, Hervorhebungen und einfache Tabellen; Zeichen, die in Markdown oder
Obsidian etwas auslösen würden (`#`, `[[`, `$`, `==`, `%%` …), sind maskiert.

**Markierungen im Vault** (VCP-75): Der Vault bleibt Quelle der Wahrheit. Wird
ein Text mit Markierungen archiviert, legt das Cockpit über den Editor eine
Notiz an, Standard `raw/YYYY-MM-DD_<slug>.md` (Ordner änderbar unter
**Einstellungen → Lesestapel**, ein dort gesetzter gilt weiter). Entschieden
mit VCP-96: Fortschritt 1 allein legt keine Notiz mehr an, das entscheidet
„In den Vault“; Archivieren mit Markierungen legt weiterhin eine an. `raw/`
und der Dateiname folgen den Rohquellen des Wikis: Der Skill `wiki-ingest` holt
die Notiz von dort, statt die Adresse noch einmal abzurufen. Das Datum ist der
Tag des Speicherns in der eingestellten Zeitzone (wie `gespeichert`), bei
gleichem Namen kommt eine Kurz-ID dazu. Notizen von früher (etwa in
`30-ressourcen/lesestapel/`) bleiben, wo sie sind. Ihr Frontmatter hat
`type: lesestapel`, `lesestapel_id`, `quelle`, `url`, `gespeichert`,
`lesestatus` (`gelesen`/`ungelesen`), `gelesen` und `themen`, dazu:

- `ingest: offen`, sobald die Notiz den Volltext bekommt (beim Anlegen oder
  nachgetragen), aber nur, wenn das Feld fehlt. Der Skill setzt danach ein
  Datum; das Cockpit überschreibt es nie und setzt es nie zurück. Ein
  ingestierter Text gilt als gelesen. Der Ingest des Cockpits setzt `offen`
  nicht (sonst holte der Skill den Text nach einem Abbruch ein zweites Mal),
  sondern am Ende gleich das Datum.
- `gehoert: YYYY-MM-DD`, der Tag, an dem der Text zuletzt gehört wurde
  (`heard_at` im Lesestapel, gesetzt über `heard` aus
  `src/lesen/vault-export.js`): beim Anlegen, wenn er schon gehört war, und in
  vorhandenen Notizen sofort nachgetragen; ein früherer Tag weicht dem
  neueren.

Jede Markierung steht als Zitat mit eigener Block-ID
(`[[2026-10-20_vom-lesen#^hl-1a2b3c4d]]`), darunter Notiz und Verknüpfungen als
Wikilinks. Zitat und Notiz sind entschärft wie Claudes Text im Wiki (siehe
[Ingest](#ingest-ins-wiki)): `<…>` steht als Text da, statt als HTML zu
verschwinden, Bilder von fremden Servern werden Links, Abfrage-Blöcke laufen nicht.

### Tagesbogen

Ab Werk aus (Einstellungen → Tagesbogen). Der Server (`src/sheet/`) sammelt Aufgaben aus Zunder, Termine und
Notizen, Claude stellt daraus ohne Werkzeuge einen Bogen für Planung oder Abschluss zusammen. Nach dem Absenden
trägt der Server die bestätigten Antworten selbst ein (Zunder, Tagesnotiz, auf Wunsch die Flamme in einen Kalender
von Lichtung), Claude wertet danach aus. Jeder Eintrag lässt sich einzeln zurücknehmen, solange er seitdem
unverändert ist. Bögen liegen in `/data/boegen` und sind Teil der Sicherung. Die App zeigt sie unter „Heute“.

Für die Woche gibt es denselben Weg (`src/sheet/week.js`): Montags entsteht der Rückblick auf die alte Woche, nach
dem Absenden die Planung der neuen. Er legt die Review-Notiz an, schließt die Feuer-Notiz und füllt leere Zellen im
Wochen-Tracker des Feuersturms; die Planung legt Feuer-Notiz, Schritte und Flammen an. Ordner, Name und
Wochennummer kommen aus der Notiz vom Typ `feuersturm`, in deren Zeitraum (`start`, `ende`) die Woche liegt.
Ohne eine solche Notiz wird keine Woche geplant. Vorhandene Notizen werden nie überschrieben.

Auch Feuersturm-Rückblick, Aschezeit und Zyklus-Retro gehen diesen Weg (`src/sheet/ritual.js`). Sie erscheinen, wenn
ein Feuersturm (`type: feuersturm`) oder Zyklus (`type: phönix-zyklus`) laut `ende` zu Ende geht und es noch keine Notiz
dazu gibt. Der Server legt die Notiz an, verlinkt sie, trägt den Stand in die Tabelle des Zyklus oder der Ära ein und setzt den Feuersturm oder Zyklus auf `abgeschlossen`.
Die Aschezeit wird nicht ausgewertet. Archivieren bleibt Handarbeit.

Der Eingang (`src/sheet/inbox.js`) nimmt Gesprochenes und Getipptes aus der App an, sichert es und ordnet es danach
ein: Aufgabe (Zunder), Notiz (Inbox-Ordner), Erlebtes (Tagesnotiz) oder Antwort auf eine Frage im offenen Bogen.
Was Claude nicht sicher zuordnet, bleibt offen. Jeder Eintrag lässt sich umlenken oder zurücknehmen, solange er am
Ziel unverändert ist. Der Text geht an denselben Claude-Zugang wie die Bögen.

### Traum

Ein nächtlicher Lauf (VCP-156, `src/traum/`) konsolidiert das Mycel aus dem
Session-Journal (`_System/journal/{privat,arbeit}/`): Erkenntnisse bestätigen,
ergänzen oder als neue Seite anlegen, Entwürfe befördern, zusammenlegen oder
verblassen lassen, offene Punkte abgleichen, höchstens zwei liegende Ideen wieder
ins Spiel bringen. Der Agent entscheidet ohne Rückfrage; Ruben sieht morgens den
Bericht. Der Auftrag ist der Skill `wiki-traum`
([`src/traum/skills/wiki-traum/SKILL.md`](src/traum/skills/wiki-traum/SKILL.md)).
Die Roadmap-Ausnahme zu „Kein eigenes LLM im Service“ steht in
[`docs/roadmap.md`](docs/roadmap.md), der Entwurf in
[`docs/superpowers/specs/2026-12-18-traum-design.md`](docs/superpowers/specs/2026-12-18-traum-design.md).

**Einstellungen** (Einstellungen → Traum, Standard in Klammern): nachts laufen
(**aus**), Uhrzeit (5), Modell (`sonnet`), Rückstau je Nacht (höchstens 40 alte Journal-
Einträge zusätzlich zu den neuen Tagen, ebenso viele Altbestand-Punkte), höchstens so viele Seiten je Lauf
(`maxPages`, 30) und Widersprüche bearbeiten (**aus**). Widersprüche bleiben aus,
bis der vault-skills-PR gemergt, die Migration gelaufen ist und das Image das neue
`mycel.py` enthält; vorher kennt der Lint „bewusst toleriert“ (`tolerates`) noch nicht. Die Uhr prüft
alle 10 Minuten wie beim Ingest-Nachtlauf (Tag in `/data/traum-nacht.txt`) und
teilt die Agenten-Sperre mit dem Einpflanzen. Manuell startbar auf der Seite
„Träume“.

**Ablauf**:

1. **Sammeln** (deterministisch): neue Journal-Einträge vor heute (Wasserstand je
   Eintrag, geänderte werden erneut verarbeitet) plus Rückstau-Kontingent, älteste
   zuerst. `arbeit/`-Einträge verlieren das Feld Projekt und werden gegen die
   Deny-Begriffe in `_System/traum-policy.md` gefiltert. Dazu die nächsten
   Wiki-Seiten je Erkenntnis (Hybrid-Suche), Entwürfe über 30 Tage, auf Wunsch
   Widersprüche aus `mycel.py lint`, offene Punkte über 14 Tage und liegende Ideen.
2. **Agent** (`claude -p` über einen eigenen MCP-Loopback nur für diesen Lauf, mit
   dem Wächter-Editor dazwischen) entscheidet je Kandidat und schreibt direkt ins
   Wiki.
3. **Nacharbeit** (Cockpit): Deny-Scan über alle geschriebenen Dateien (ein Treffer
   setzt nur diese Datei auf den Vorher-Stand zurück), `updated` der geänderten
   Seiten, Versiegeln des Laufs, dann Eintrag `## [JJJJ-MM-TT] traum (cockpit) | …`
   in `wiki/log.md` und `mycel.py index --write`. Log und Index gibt es nur, wenn
   der Agent ein Ergebnis geliefert hat; in ruhigen Nächten entfallen sie.
4. **Bericht** `_System/traeume/JJJJ-MM-TT.md` (Frontmatter `gesehen: null`; das
   Cockpit schreibt ihn) mit Zahlen, Ideen, offenen Punkten und
   der Liste der Änderungen. Offene Punkte, die schon beim ersten Lauf älter als
   14 Tage waren (Altbestand), stehen allein in `_System/traeume/altbestand-offen.md`;
   der Bericht führt sie nicht auf. Im Cockpit setzt das Öffnen eines Berichts auf der Seite
   „Träume“ `gesehen`. Geplant, nach dem Merge im Vault: `/tages-planung` zeigt
   ungesehene Berichte und setzt `gesehen` ebenfalls.

Bricht ein Lauf ab (Zeitlimit, CLI-Fehler, Neustart), bleiben die bisherigen
Änderungen samt Vorher-Ständen stehen, der Bericht nennt den Abbruch, und der
Wasserstand rückt nur für fertig verarbeitete Einträge vor.

**Grenzen** (der Wächter-Editor `src/traum/guard.js` setzt sie durch, der Prompt
nennt sie zusätzlich):

- Ändern darf der Agent bestehende Seiten unter
  `wiki/{concepts,entities,synthesis,sources,questions,procedures}/`, anlegen nur
  unter `wiki/{concepts,synthesis,procedures}/` mit Pflicht-Frontmatter. Im
  Frontmatter geht `status` (`active`, `draft`, `faded`, `stale`), `confirmed`,
  `supersedes`, `superseded_by`, `decay` und Ergänzen in `sources` und
  `relations`; `type`, `created`, `title` und `updated` bleiben tabu. In Ideen
  unter `00-inbox/Ideen/` hängt er nur unter `## Verbindungen` an (sonst unter
  `## Querverbindungen`, sonst legt der Wächter `## Verbindungen` an).
- Kein Löschen, Verschieben oder Umbenennen; weder `wiki/log.md`, `wiki/index.md`
  und `wiki/.mycel/` noch sonst etwas außerhalb von `wiki/` (Ideen ausgenommen).
- Kein Journal und nichts aus `_System/`: `vault_read`, `vault_search` und
  `vault_list` lehnen den Ordner ab. Das Journal kennt der Agent nur über das
  gefilterte Paket.
- Höchstens `maxPages` Dateien je Lauf. Im Bericht stehen nur Seiten, die sich
  tatsächlich geändert haben; der Abschnitt „💭 Ideen“ zeigt höchstens zwei.

**Rückgängig** auf der Seite **Träume** (`/traeume`): Verlauf der Berichte (ungesehene
markiert), Stand und Worklog des Laufs, je Lauf **Lauf rückgängig machen**. Das
Cockpit stellt alle Dateien des Laufs aus den Vorher-Ständen her und entfernt neu
angelegte. Hat sich eine Datei seitdem geändert, lässt es sie stehen und meldet
sie als „seitdem geändert“. Läufe, die im laufenden Prozess am Zeitlimit oder an
einem CLI-Fehler enden, sind versiegelt und lassen sich rückgängig machen. Nach
einem Neustart mitten im Lauf bleibt der Lauf unversiegelt; Rückgängig überspringt
dann jede Datei mit „Lauf nicht abgeschlossen, Stand unklar“. Blieb ein Lauf nicht
vollständig zurückgesetzt, sperrt eine Markierung neue Läufe; **Sperre lösen**
löscht nur diese Markierung, Vorher-Stände und Rückgängig bleiben.

**Daten**: `/data/traum/` (`runs/<lauf>/vorher/…` mit den Vorher-Ständen,
`state.json` mit den Wasserständen, `laeuft.json` als Lauf-Markierung, `worklog/`
mit den Schritten je Lauf). Nur `runs/` wird nach 90 Tagen bereinigt; danach geht
Rückgängig für diese Läufe nicht mehr.

**Voraussetzung**: `CLAUDE_CODE_OAUTH_TOKEN` (Abo-Token wie bei den Folgen). Ohne
Token läuft die Uhr weiter und der Lauf sammelt. Er schreibt einen Bericht „Traum
braucht Claude-Zugang (CLAUDE_CODE_OAUTH_TOKEN) – N Einträge warten“, markiert
per Policy verworfene Arbeits-Einträge als erledigt und ergänzt den Altbestand.
Agent und Vorher-Stände entfallen, verarbeitbare Einträge bleiben offen. Die
Startzeile lautet dann „Traum       : aus (braucht CLAUDE_CODE_OAUTH_TOKEN)“.

**`vendor/mycel.py`** ist eine gepinnte Kopie aus `vault-skills/tools/mycel.py` (nur
Standardbibliothek, im Image unter `/app/vendor/`). Der Server ruft nur `lint --json`
und `index --write` auf; `heal` läuft weiter außerhalb des Cockpits, im
SessionStart-Hook auf dem Mac. Nach dem Merge des vault-skills-PRs die Datei neu
kopieren und das Image neu bauen.

### Fragen an den Vault

**Fragen** (`/fragen`, unter „Suche“ neben Vault und Wissen): ein Gespräch
mit Claude über den ganzen Vault. Claude sucht wie bei den
[Folgen zu einem Thema](#lesen) über den nur lesenden Vault-Zugang
(`src/lesen/research-mcp.js`, vertrauliche Ordner bleiben zu), auf Wunsch je
Frage auch im Internet, und antwortet mit **Bausteinen** statt Fließtext
(`src/fragen/ui.js`): Text, Notizen als Karten mit einem Satz, warum sie passen,
Tabelle, Checkliste, Zeitleiste, Kennzahlen, Balken, Zitat, Hinweis und
Änderungsvorschlag. Welche, entscheidet Claude je nach Frage. Claude liefert nur
JSON nach festem Schema; das Cockpit prüft jeden Baustein und zeichnet ihn selbst,
kein Text von Claude kommt als HTML auf die Seite (Markdown wie in der
Notizansicht, Balken als SVG, weil die Content-Security-Policy keine Inline-Stile
erlaubt). Wikilinks und Notizkarten zeigen nur auf Notizen, die das Cockpit
zeigen darf.

- **Nachfragen**: Jede Frage bekommt die letzten sechs Fragen und Antworten des
  Gesprächs mit. Unter der letzten Antwort stehen Claudes Vorschläge für die
  nächste Frage als Knöpfe. Gespräche liegen als `<id>.json` unter `FRAGEN_DIR`
  (Standard `/data/fragen`); es läuft immer eine Frage zugleich.
- **Schreiben, gemischt**: Bittest du Claude, etwas festzuhalten, legt es mit
  dem Werkzeug `vault_inbox_note` selbst eine neue Notiz in der Inbox an (wie die
  Schnelleingabe; ein Text mit `!` oder `>` am Anfang wird dabei nicht zur Aufgabe
  oder zum Artikel). Bestehende Notizen ändert Claude nie selbst: Anhängen (auch
  unter einer Überschrift), Ersetzen, Frontmatter setzen und neue Notizen außerhalb
  der Inbox kommen als Vorschlag mit Vorschau, geschrieben wird erst mit
  **Übernehmen**, über den Vault-Editor (vertrauliche Ordner und Readwise gesperrt,
  Ändern während Obsidian Sync schreibt, bricht ab).
- **Weiterverwenden**: **Als Notiz speichern** legt Frage, Antwort (als Markdown)
  und Quellen in der Inbox ab; eine Checkliste wird mit **Als Zunder-Aufgaben
  anlegen** zu Aufgaben (über die `!`-Schnelleingabe, jede Zeile höchstens
  einmal); **Als Folge vertonen** öffnet die [Folge zu einem Thema](#lesen) mit der
  Frage als Thema.

Während Claude antwortet, zeigt die Seite, wie viele Notizen gelesen sind
(`/fragen/stand`), und lädt neu, sobald die Antwort da ist. Unter jeder Antwort
stehen die gelesenen Notizen und Webseiten. Modell wie bei den Folgen
(**Einstellungen → Vorlesen → Folgen**), Abbruch nach 20 Minuten. JSON für die
App: `/api/fragen` (Gespräche) und `/api/fragen?id=…` (ein Gespräch mit
Bausteinen); gefragt wird mit `POST /aktion/fragen/frage` (`frage`, `id` für eine
Nachfrage, `internet=1`).

### Dokumente

Verträge, Versicherungen, Gehaltsnachweise und ähnliche Unterlagen (VCP-154).
Claude liest sie über MCP, schreibt je Dokument eine **Notiz mit den Kerninfos**
in den Vault (Klartext, `type: dokument`, durchsuchbar mit `vault_search`) und
legt Fristen als Zunder-Aufgaben an. Das **Original** liegt danach nur noch
verschlüsselt auf dem Server; öffnen kannst nur du, im Browser mit deinem Passkey.

**So läuft es**

1. Hochladen: im Cockpit unter **Dokumente** (`/dokumente`, Befehlspalette oder
   **Einstellungen → Dokumente**) oder per iOS-Kurzbefehl (unten). Der Upload
   landet im **Eingang**.
2. Claude sagen: „Sortier meine Dokumente ein“. Claude geht mit `dokument_eingang`
   und `dokument_lesen` durch die Uploads und legt jedes mit `dokument_einsortieren`
   ab: Original verschlüsseln (`/data/dokumente/ablage/<id>.vcdok`), Notiz im
   gewählten Ordner (nur eigene Ordner, wie `vault_create`), Fristen nach Zunder
   (`clientRef dokument:<id>:<n>`, Fälligkeit = Datum − Vorlauf, Bereich über den
   Namen, sonst Inbox), Eingang löschen. Ohne Zunder stehen die Fristen nur in der Notiz.
3. Öffnen: Die Notiz verlinkt auf `<PUBLIC_URL>/dokumente#<id>`. Dort **Öffnen**,
   mit dem Passkey bestätigen; das Cockpit lädt das Chiffrat, der Browser
   entschlüsselt es und bietet **Anzeigen** und **Herunterladen** an. Der
   entsperrte Schlüssel bleibt nur im Speicher dieser Seite.

Beim Hochladen im Cockpit gibt es **Ohne Auswertung direkt verschlüsseln** (mit
Titel und Ordner): Die Datei geht nicht in den Eingang, sondern wird sofort
verschlüsselt; die Notiz hat nur Titel und Kategorie `sonstiges`. Erlaubt sind PDF,
JPEG, PNG, HEIC, WebP und Text bis 25 MB.

**Sicherheitsmodell**

- Der Schlüsselbund (`/data/dokumente-schluessel.json`) enthält den öffentlichen
  Schlüssel (ECDH P-256) und den privaten nur **verpackt**: je Passkey mit einem
  Schlüssel aus der WebAuthn-Erweiterung **PRF** (HKDF-SHA-256) und einmal mit dem
  **Wiederherstellungsschlüssel** (PBKDF2-SHA-256, 600 000 Runden). Jedes Original
  ist mit einem frischen Ephemeral-Schlüssel verschlüsselt (ECDH + HKDF + AES-256-GCM),
  auch Dateiname und Typ. Der Server kann also verschlüsseln, aber **nicht
  entschlüsseln**: Wer Server und `/data` hat, kann abgelegte Originale nicht lesen.
  Schlüsselpaar, PRF-Ausgabe und Wiederherstellungsschlüssel entstehen im Browser
  und gehen nie zum Server. Die Krypto steht genau einmal in
  `src/web/static/dokumente-crypto.js` (nur WebCrypto, auch vom Server benutzt).
- **Eingang auf Zeit**: Damit Claude ein Dokument lesen kann, liegt ein Upload bis
  zum Einsortieren mit dem Server-Schlüssel `credentials-key` versiegelt im Eingang.
  Wer Server und `/data` hat, kann offene Uploads lesen. Nach **14 Tagen** löscht
  das Cockpit sie (beim Start und stündlich); die Seite sagt das. Wer das nicht
  will, nimmt „direkt verschlüsseln“.
- Ein Angreifer, der den Server **verändern** kann, könnte künftige Uploads oder
  das ausgelieferte JavaScript manipulieren; das deckt diese Stufe nicht ab (wie
  bei jeder Web-App mit Krypto im Browser). Die Notizen mit Kerninfos sind
  absichtlich Klartext im Vault.
- Endpunkte der Seite: `GET /dokumente/schluessel` (öffentlicher Schlüssel und
  alle Wraps, nur Chiffrate), `POST /dokumente/schluessel` (Einrichten, nur
  solange es keinen Schlüsselbund gibt; ein JWK mit privatem Teil `d` wird
  abgelehnt), `POST /dokumente/schluessel/passkey`, `DELETE /dokumente/schluessel/<id>`
  (nie der letzte Passkey, nie der Wiederherstellungsschlüssel) und
  `GET /dokumente/datei/<id>` (Chiffrat, `cache-control: no-store`). Alle nur mit
  Sitzung, schreibend nur von derselben Herkunft mit dem CSRF-Token der Sitzung
  in `x-csrf-token`.

**Einrichten**

1. `/dokumente` öffnen, Namen für den Passkey eintragen, **Passkey einrichten**.
   Der Passkey muss PRF können: iCloud-Schlüsselbund ab iOS 18 bzw. macOS 15,
   Google-Passwortmanager, aktuelle YubiKeys. Danach **Passkey bestätigen** klicken:
   Jeder Passkey-Dialog braucht einen eigenen Klick, sonst lehnen Chrome und Safari
   ihn ab. Kann der Passkey kein PRF, sagt die Seite das und speichert nichts.
2. Den angezeigten **Wiederherstellungsschlüssel** (32 Zeichen in Vierergruppen)
   ausdrucken oder sicher notieren, bestätigen, **Schlüsselbund speichern**. Er
   wird nur dieses eine Mal angezeigt.
3. Unter **Schlüssel** gleich einen **zweiten Passkey** hinzufügen, etwa einen
   YubiKey. **Passkey hinzufügen** braucht bis zu drei Klicks: mit dem ersten
   Passkey entsperren, den neuen anlegen, ihn bestätigen. Mit dem Wiederherstellungsschlüssel
   lässt sich dort auch ohne Passkey entsperren, etwa um einen neuen anzulegen.

**Sind alle Passkeys und der Wiederherstellungsschlüssel weg, sind die Originale
verloren.** Das Cockpit kann sie dann nicht wiederherstellen; die Notizen mit den
Kerninfos bleiben. Den Schlüsselbund nimmt die Sicherung im Cockpit mit, die
Originale unter `/data/dokumente/ablage` nur das Host-Backup (siehe
[Sicherung von `/data`](#sicherung-von-data)).

**Kurzbefehl**: Unter **Einstellungen → API-Tokens** einen Token mit dem Recht
**Dokumente** anlegen (schließt nichts weiter ein). Im Kurzbefehl die Datei aus dem
Teilen-Menü per „Inhalte von URL abrufen“ senden: `POST <PUBLIC_URL>/dokumente/hochladen?name=<Dateiname>`,
Methode POST, Header `Authorization: Bearer vct_…`, Anfragetext **Datei**. Antwort
`201 {"ok","id","name","type","size","message"}`; `message` ist ein fertiger Satz für
die Mitteilung („Im Eingang: … Sag Claude: „Sortier meine Dokumente ein“.“). Fehler
tragen `status` und `message`: `401` ohne gültigen Token, `403` für einen Token ohne
das Recht **Dokumente**, `413` über 25 MB, `415` bei einem anderen Dateityp.

```markdown
## Markierungen

<!-- cockpit:markierungen:start · aus dem Lesestapel, das Cockpit schreibt bis zum Endmarker neu -->

> Ein Satz, den man sich merkt.

^hl-1a2b3c4d

Meine Notiz dazu.

Verknüpft: [[Synthese Lesen]]

<!-- cockpit:markierungen:ende 5e6f7a8b -->

## Eigene Gedanken
```

Danach schreibt das Cockpit bei jeder Änderung an Markierungen nur diesen
generierten Bereich neu (wie die Flammen in der Feuer-Notiz, mit Prüfsumme),
gebündelt nach 30 Sekunden Ruhe und beim Herunterfahren. Alles andere, vor
allem „Eigene Gedanken“, bleibt unberührt. Gefunden wird die Notiz über
`lesestapel_id` im Index, Umbenennen und Verschieben in Obsidian schaden also
nicht. Ändert der Sync die Notiz gleichzeitig, bricht das Schreiben ab und
wird später wiederholt. Vorgemerktes steht im Lesestapel (`export_pending`) und
übersteht einen Absturz; ein bleibender Fehler wird mit wachsendem Abstand (30 s
bis höchstens stündlich) wiederholt und steht ab dem zweiten Fehlversuch als
„Lesestapel → Vault“ auf `/zustand`. Wer im Bereich von Hand schreibt, hält das Cockpit davon
ab, ihn zu überschreiben. In vertraulichen, ausgeschlossenen oder
Readwise-Ordnern legt es nichts an, und eine dorthin verschobene Notiz fasst es
nicht mehr an. Wikilinks zu einer Markierung schreibt `addLink` aus
`src/lesen/vault-export.js` (für „Verknüpfen“). Sie stehen in der Zeile
„Verknüpft:“ und bleiben beim Neuschreiben erhalten.

**Querverbindungen** (VCP-73): „Verbinden“ (Taste L) zu einer Markierung oder
einer noch nicht gespeicherten Auswahl zeigt in der Seitenleiste der
Leseansicht, auf dem iPhone als Blatt von unten, passende Stellen aus anderen
Quellen: Markierungen anderer Texte aus dem Lesestapel und Synthesen und
Konzepte (`type: synthesis` oder `concept`) mit ihrem ähnlichsten Abschnitt,
je höchstens sechs und nur ab einem Kosinus von 0,55 (bge-m3, am echten Vault
gemessen: Passendes liegt darüber, der beste Treffer zu Unpassendem um 0,5).
Die Auswahl wird dafür sofort eingebettet, nicht erst beim nächsten Indexlauf;
die Embeddings der Markierungen liegen nur im Speicher und teilen sich
Wiedersehen und Querverbindungen (`src/lesen/embed-cache.js`). Die eigene
Lesestapel-Notiz des Textes fehlt, vertrauliche und ausgeschlossene Notizen auch
(wie „Ähnlich“ in `/notiz`). **Verknüpfen** schreibt `[[Ziel]]` bzw.
`[[Ziel#Abschnitt]]` in die Zeile „Verknüpft:“ unter der Markierung in ihrer
Lesestapel-Notiz, nie in die Zielnotiz; eine Auswahl wird vorher markiert. Ist
das Ziel eine Markierung, verweist der Link auf deren Block
(`[[anderer-text#^hl-…]]`) und das Cockpit legt die Notiz zum anderen Text an,
falls es sie noch nicht gibt. Schon Verknüpftes steht als „Schon verknüpft“ da.
Rückgängig in der Meldung nimmt den Link wieder heraus
(`POST /aktion/lesen/verbinden/loesen`); eine dafür angelegte Notiz bleibt.
Ohne Embedder oder wenn Ollama nicht antwortet, sucht es mit Hinweis nur im
Volltext (dann auch in den Lesestapel-Notizen). Als JSON:
`GET /api/lesen/verbindungen?markierung=<id>` oder `?doc=<id>&text=<Auswahl>`
(angemeldet, sonst 401); verknüpft wird mit `POST /aktion/lesen/verbinden`
(`markierung` und `pfad` mit optionalem `abschnitt` oder `zu` für eine andere
Markierung). Ohne JavaScript bleibt ein Hinweis.

**Feeds** (`/lesen/feeds`, VCP-78): Eine Feed-Adresse abonnieren oder einfach die
Website, das Cockpit findet den Feed dann über `<link rel="alternate">`. Gelesen
werden RSS 2.0 (auch 1.0), Atom und JSON Feed. Je Feed lässt sich einstellen:
pausieren, „direkt auf den Stapel“ statt in den Eingang, **Nur lesen**, ein Stichwort-Filter
(durch Komma getrennt, eins davon muss in Titel oder Text stehen) und der Abstand
(Standard 30 Minuten, 5 bis 1440). **Nur lesen** (auch für eine ganze Gruppe
oder per Auswahl für viele Feeds) ist für Quellen, die man liest und dann
vergisst: Ihre Einträge bekommen keinen Ingest (weder Knopf noch Nachtlauf noch
„Alle entwerfen“), kein „In den Vault“ und kein „Im Vault ablegen“; nach dem
Lesen ist „Fertig, weg“ der Hauptknopf, unter „Wie weiter?“ der einzige. Die
Einstellung gilt sofort auch für schon geholte Einträge, solange der Feed
besteht. Ein Hintergrundlauf sieht jede Minute nach,
welche Feeds dran sind, und holt sie mit `ETag`/`Last-Modified`, höchstens drei
gleichzeitig. Jeder neue Eintrag (erkannt an der GUID, sonst an der Adresse) wird
genau einmal ein Dokument mit Herkunft `feed:<id>`; der erste Abruf eines neuen
Feeds holt nur die letzten fünf. Ist der Text im Feed lang genug (ab 150 Wörtern),
wird er genommen, sonst holt das Cockpit die Seite und extrahiert den Artikel wie
beim Speichern; klappt das nicht, bleibt der Feed-Text. Alles geht durch
`sanitizeHtml` und den SSRF-geschützten Abruf (5 MB, 15 Sekunden). XML liest
`linkedom`, das keine Entitäten aus einer DTD auflöst (kein XXE). Scheitert ein
Abruf, wartet der Feed doppelt so lange wie üblich, nach jedem weiteren Fehler
wieder doppelt so lange (höchstens einen Tag); die anderen Feeds laufen weiter,
und auf `/zustand` steht der Fehler beim Feed. Nach zehn Fehlern hintereinander
(gut fünf Tage) pausiert der Feed von selbst und steht als „nach 10 Fehlern
pausiert“ da; wieder eingeschaltet ist er gleich dran, die alten Fehler zählen
nicht mehr. Ändert sich der Stichwort-Filter, prüft der nächste Abruf die
aussortierten Einträge neu, soweit sie noch im Feed stehen. Atom geht auch mit
Präfix (`<atom:feed xmlns:atom="…">`). Icons werden geholt und als
`data:`-Adresse gespeichert, weil die Content-Security-Policy keine fremden Bilder
lädt; findet sich keins, sucht das Cockpit nach einer Woche noch einmal. Unten auf der Seite: OPML importieren (Datei aus einem anderen Reader,
Ordner werden flach übernommen) und exportieren.

**Private Feeds** mit Zugangsdaten (HTTP Basic Auth) gehen über die Adresse
(`https://name:passwort@host/feed`, auch im OPML-Import) oder die Felder
Benutzername und Passwort in den Einstellungen des Feeds. Das Cockpit löst sie
aus der Adresse und speichert sie getrennt, mit AES-256-GCM verschlüsselt und an
den Feed gebunden (`src/cockpit/secret-box.js`, Schlüssel `credentials-key`
unter `/data`, keine neue Umgebungsvariable). Die Seite, die App-JSON und der
OPML-Export zeigen nur, dass es welche gibt. Gesendet werden sie an den Feed und
an Seiten, Icons und Weiterleitungen auf demselben Host, nie an einen anderen
Host und nie von https zurück auf http.

#### Ingest ins Wiki

Texte aus dem Stapel kommen auf Wunsch ins Mycel-Wiki (`wiki/`), nach den
Konventionen der Skills `wiki` und `wiki-ingest`. Nichts landet ohne Bestätigung
im Wiki: Claude schreibt nur einen **Entwurf**, den man unter **Lesen → Ingest**
prüft und abhakt. Bis dahin bleibt der Text im Stapel.

**Entwerfen** (`src/lesen/ingest.js`), per Knopf je Text, für den ganzen Stapel
oder nachts: Claude bekommt den Volltext als Markdown (gekürzt auf 60 000 Zeichen),
die Markierungen mit Notizen (das stärkste Signal) und bis zu 25 Kandidaten aus
`wiki/` mit Pfad, Typ, Titel und `summary`, gefunden über die hybride Suche nach
Titel, Auszug und Markierungen. Dazu sucht der Dienst gezielt je einmal nach
Synthesen und nach Source-Pages (Typfilter `synthesis` bzw. `source`): Von bis zu
acht je Typ bekommt Claude zusätzlich einen Textauszug (Body ohne Frontmatter, gut
700 Zeichen, gekürzt an einer Absatz- oder Satzgrenze; zusammen höchstens 12 000
Zeichen) in einem eigenen Block, damit es den Text ausdrücklich gegen andere
Quellen und bestehende Synthesen prüfen kann (Synthese-Schritt: Querverbindung,
Vergleich, Widerspruch). Zurück kommt JSON nach Schema: Kernaussagen, was
neu ist, was bestätigt, widerspricht oder andockt, die Source-Page (Slug, Titel,
Summary, Confidence, Tags, Body als Destillation mit Wikilinks), Vorschläge und
Ergänzungen bestehender Synthesen.
Danach prüft das Cockpit deterministisch: Pfade nur auf Kandidaten, also Seiten,
die Claude gezeigt wurden (Unbekanntes fällt weg), Source-Pages nie zum Verknüpfen
oder Bestätigen (in deren `sources` stehen Rohquellen; Bezüge zwischen Quellen nur
als Wikilink oder Relation), Slugs kebab-case ohne Umlaute, ein „neuer“ Slug, den es
im Wiki schon gibt, wird zum Verknüpfen (vorgewählt nur bei einem Kandidaten), einer,
den es sonst im Vault gibt (auch vertraulich), fällt mit Hinweis weg, Wikilinks nur
auf Kandidaten, vorhandene Wiki-Seiten oder vorgeschlagene neue Seiten (der Rest wird
Text), nichts in vertraulichen, ausgeschlossenen oder Readwise-Ordnern. Eine neue
Synthese braucht unter `beteiligte` mindestens eine andere Quelle oder Synthese aus
den Kandidaten (sonst fällt sie weg, bloße Themennähe trägt keine), höchstens zwei
je Entwurf; eine Ergänzung nur an eine Synthese unter den Kandidaten, höchstens
zwei, Überschriften in ihrem Text werden fett. Claudes
Markdown wird entschärft (`src/lesen/wiki-markdown.js`), denn ein Text kann per
Prompt-Injection Anweisungen enthalten: Bilder von fremden Servern (die beim Öffnen
in Obsidian Inhalte über die Adresse verraten könnten) werden Links, rohes HTML wird
Text, Templater-Tags (`<% … %>`, auch im Frontmatter) sind getrennt, Code-Blöcke
`dataviewjs`, `dataview`, `query` und `tasks` heißen `text`, Dataview-Inline-Abfragen
laufen nicht. Steht in der Rohquelle schon `ingest: <Datum>` oder `übersprungen` (der
Skill war schneller), entsteht kein Entwurf: Der Text gilt als verworfen, mit dem
Grund als Meldung, und Claude wird nicht gefragt. Jeder Vorschlag hat eine
feste ID: `v` verknüpfen, `n` neue Entity oder neues Konzept, `s` Synthese, `q`
Frage, `e` bestehende Synthese ergänzen, `b` Bestätigung, `r` Relation. Verknüpfen, Bestätigen und Relationen sind
vorausgewählt, alles Neue ist abgewählt. Der Entwurf liegt in der Tabelle `ingests`
von `lesestapel.db` (also in der Sicherung). Es entsteht immer nur ein Entwurf
zugleich; nach einem Neustart werden angefangene wieder eingereiht.

**Übernehmen** schreibt in festen Schritten über den Editor, jeder für sich
wiederholbar; der Fortschritt steht in der Datenbank. Bricht ein Schritt ab
(etwa weil der Sync eine Seite gleichzeitig ändert), bleibt der Entwurf bereit,
die Prüfansicht nennt den Abbruch (steht die Source-Page schon, sind ihre Felder
dann fest), und der nächste Versuch setzt dort fort, ohne etwas doppelt zu schreiben:

1. **Rohquelle**: die Lesestapel-Notiz über den Exporter, mit Volltext und
   `lesestatus: gelesen` (wie „In den Vault“ mit Volltext, aber ohne `ingest: offen`).
2. **Source-Page** `wiki/sources/<slug>.md` (gibt es den Dateinamen schon irgendwo
   im Vault, auch vertraulich, mit angehängter Kurz-ID; liegt am gemerkten Pfad
   nach einem Abbruch inzwischen eine fremde Seite, ebenso): `type: source`, `title`, `summary`, `created`, `updated`,
   `sources` (Pfad der Rohquelle), `url`, `tags`, `status: active`, `confidence`
   und `relations` aus den gewählten Relationen (`"uses [[ziel]]"`). Im Body die
   Destillation, unter „## Markiert“ jede Markierung mit Link auf ihren Block in der
   Rohquelle (`[[<rohquelle>#^hl-…]]`), unter „## Verknüpft“ gewählte Seiten, auf die
   der Body noch nicht verweist, unter „## Quelle“ Rohquelle und Original. Links auf
   abgewählte oder weggelassene neue Seiten werden Text; Links auf den Slug aus dem
   Entwurf zeigen auf den tatsächlichen, wenn er sich geändert hat.
3. **Neue Seiten** (gewählt) in `wiki/entities/`, `wiki/concepts/`,
   `wiki/synthesis/` oder `wiki/questions/`, mit `sources: ["[[<source-slug>]]"]`,
   `entity-type` bzw. `art` und „## Quellen“. Ist der Pfad inzwischen belegt, wird
   die Seite verknüpft statt überschrieben; gibt es den Namen inzwischen anderswo,
   wird die beschreibbare Wiki-Seite dieses Namens verknüpft (keine Source-Page),
   sonst fällt die neue Seite weg.
4. **Synthesen ergänzen** (gewählt): ein Abschnitt
   `### Aus [[<source-slug>]] (YYYY-MM-DD)` mit Claudes Text (entschärft, Links wie in
   der Source-Page) unter „## Ergänzungen“ (gefunden wie „Quellen“; fehlt die
   Überschrift oder gibt es sie mehrfach, kommt sie neu ans Ende), dazu wie beim
   Verknüpfen `sources`, `updated` und `confirmed` auf heute, `faded` → `active` und
   die Zeile unter „## Quellen“. Steht der Abschnitt schon da (zweiter Versuch), wird
   er nicht noch einmal angehängt.
5. **Verknüpfen und Bestätigen** an bestehenden Seiten: `[[<source-slug>]]` in
   `sources` (ohne Doppelte), `updated` bzw. `confirmed` auf heute, `status: faded`
   wird wieder `active` (Fragen `open`), und eine Zeile `- [[<source-slug>]]` unter
   „## Quellen“, gefunden wie vom Editor (jede Ebene, nicht in Code-Blöcken); fehlt
   die Überschrift oder gibt es sie mehrfach, kommt die Zeile ans Ende.
6. **Log**: ein Eintrag `## [YYYY-MM-DD] ingest (cockpit) | <Titel>` mit Source-Page,
   Rohquelle, Neu, Verknüpft und Bestätigt (und, falls welche, „Synthese ergänzt“)
   am Ende von `wiki/log.md`. Schließt die
   Policy das Log aus dem Index aus (wie in `policy.example.json`), hängt das
   Cockpit direkt an die Datei an, nie über einen Symlink hinaus (geöffnet mit
   `O_NOFOLLOW`, gelesen und geschrieben über denselben Deskriptor).
7. **Rohquelle**: `ingest: <heute>`, `wiki_source: "[[<source-slug>]]"`,
   `lesestatus: gelesen` ins Frontmatter.
8. **Archiv**: Der Text ist gelesen (`archiv` mit Lesedatum).

Das Ergebnis nennt `source`, `raw`, `written` (neu angelegt), `linked`
(verknüpft), `confirmed` (bestätigt; nur Bestätigtes zählt nicht als
verknüpft) und `extended` (ergänzte Synthesen), wie der Log-Eintrag. Hat der Skill die Rohquelle inzwischen
ingestiert (`ingest: <Datum>` oder `übersprungen`, bevor Schritt 7 lief), lehnt
Übernehmen mit 409 ab.

**Einpflanzen** (`src/lesen/einpflanzen.js`): Nach dem Übernehmen startet das
Cockpit einen Claude-Agenten, der die Quelle einarbeitet, statt dass man das von
Hand nachholt. Sein Auftrag ist der Skill `wiki-einpflanzen`
([`src/lesen/skills/wiki-einpflanzen/SKILL.md`](src/lesen/skills/wiki-einpflanzen/SKILL.md)):
die Erkenntnisse in die Seiten schreiben, an die die Quelle andockt (1–3 Sätze an
der passenden Stelle, mit Beleg `([[source-slug]])`), Bestätigungen an die
bestätigte Aussage hängen, Widersprüche unter „## Spannungen“ festhalten (mit
`contradicts [[ziel]]` in den `relations` der Source-Page; aufgelöst wird weiter
von Hand per `/wiki-lint`) und neue Seiten in `wiki/index.md` eintragen. Er bekommt
den Digest des Entwurfs und weiß, was das Übernehmen schon geschrieben hat.

Der Agent ist die Claude Code CLI wie beim Entwerfen, aber mit Werkzeugen: nur
die Vault-Werkzeuge des Cockpits, über einen eigenen MCP-Server, der nur für
diesen Lauf an `127.0.0.1` auf einem zufälligen Port lauscht und ein Token nur für
diesen Lauf annimmt (`--tools ""`, `--strict-mcp-config`, `--allowedTools` mit den
Lese- und Bearbeitungswerkzeugen, eigener `CLAUDE_CONFIG_DIR`, leeres
Arbeitsverzeichnis). Was er darf, prüft das Cockpit, nicht der Prompt: lesen wie
über den Connector, aber nie vertrauliche Ordner (auch nicht mit
`allow_sensitive`); schreiben nur in bestehende Seiten unter `wiki/` außer dem Log,
höchstens 15 je Lauf; nur ergänzen (`vault_edit` nur, wenn der neue Text den alten
unverändert enthält, im Frontmatter nur `relations` und nur so, dass alle
bisherigen Einträge bleiben); kein Anlegen, Verschieben oder Capture. Ein Text mit
Prompt-Injection kann so im schlimmsten Fall Unsinn anfügen, aber nichts löschen.
Danach setzt das Cockpit `updated` der geänderten Seiten auf heute und hängt
`## [YYYY-MM-DD] einpflanzen (cockpit) | <Titel>` mit Source-Page, eingepflanzten
Seiten und Offenem an `wiki/log.md`. Welche Seiten sich geändert haben, weiß das
Cockpit selbst; Claudes Bericht liefert nur die Beschreibung dazu.

Der Stand steht in `applied.plant` des Ingests (`wartet`, `laeuft`, `fertig`,
`fehler`, mit Zusammenfassung, geänderten Seiten und dem, was offen bleibt). Die
Übersicht unter **Lesen → Ingest** zeigt ihn unter **Einpflanzen** (laufende und
fehlgeschlagene, fertige drei Tage lang), live über `/lesen/ingest/stand` (Feld
`plant`); die Prüfansicht eines übernommenen Textes zeigt Zusammenfassung,
Seiten und Offenes, mit **Erneut einpflanzen** bzw. **Jetzt einpflanzen** für
ältere Ingests (`POST /aktion/lesen/ingest/einpflanzen`). Die Meldung nach dem
Übernehmen endet mit „Claude pflanzt es jetzt ein“. Für die App: `plant` je
Eintrag in `/api/lesen/ingest` und `/api/lesen/ingest/doc`, dazu `planting`,
`plantAvailable` und `actions.plant`. Immer nur ein Lauf zugleich; nach einem
Neustart gehen wartende und angefangene wieder in die Warteschlange.

Den Skill kann man auch in den Vault kopieren
(`.claude/skills/wiki-einpflanzen/SKILL.md`) und in Claude Code von Hand aufrufen,
`/wiki-einpflanzen [[source-slug]]`, etwa für Ingests von vor dieser Funktion.
Obsidian Sync überträgt `.claude/` nicht; das Cockpit liest den Skill deshalb aus
seinem eigenen Code.

Verwerfen löscht nur den Entwurf, der Text bleibt im Stapel und wird nachts nicht
noch einmal entworfen; „ohne Wiki erledigen“ setzt ihn dazu auf „weg“ mit
Lesedatum. Ist Übernehmen angefangen, gehen weder Verwerfen noch ein neuer
Entwurf (409, erst fortsetzen); Übernommenes wird nie neu entworfen.

**Nachtlauf**: Alle 10 Minuten sieht der Dienst nach, ob es in der Zeitzone der
Einstellungen die eingestellte Stunde ist und der Lauf heute noch fehlt (der Tag
steht in `/data/ingest-nacht.txt`, und im Speicher, falls die Datei nicht
schreibbar ist). Gibt es die Stunde wegen der Zeitumstellung nicht, läuft er in
der Stunde danach. Dann reiht er Stapel-Texte ohne Entwurf ein,
älteste zuerst; fehlgeschlagene kommen noch einmal dran, verworfene nicht.

**Einstellungen → Lesestapel → Ingest ins Wiki**: nachts entwerfen (Standard an),
Uhrzeit (Standard 3), Claude-Modell (Standard `sonnet`, schont das Abo, gilt auch
fürs Einpflanzen), höchstens so viele Texte je Nacht (Standard 20) und danach
einpflanzen (Standard an). Claude läuft wie bei den Folgen
über die CLI mit `CLAUDE_CODE_OAUTH_TOKEN`; ohne Token ist Ingest aus.

Grenzen: Supersession und Widersprüche löst das Cockpit nicht auf; sie stehen als
Hinweis im Entwurf und nach dem Einpflanzen als Spannung auf der Seite, aufgelöst
wird per `/wiki-lint`. Relationen gehen nur von
der Source-Page zu schon vorhandenen Seiten. Abweichung vom Mycel-Grundsatz „raw
nie editieren“: Die Rohquelle ist die Lesestapel-Notiz, und die pflegt das Cockpit
weiter (Frontmatter, die generierten Bereiche „Markierungen“ und „Text“).

#### Von außen speichern

Artikel kommen über dieselben Wege wie Notizen in den Eingang (VCP-69):

| Weg | So geht's |
|---|---|
| iOS-Kurzbefehl | Unter **Einstellungen → API-Tokens** einen Token mit dem Recht **Lesestapel** anlegen, „Zum Lesestapel“ unter **Einstellungen → Kurzbefehle** laden, importieren und beim Import den Token eintragen. Dann in Safari teilen → „Zum Lesestapel“; die Mitteilung nennt den Titel. Ein in Safari geöffnetes PDF geht genauso, gespeichert wird sein Text. |
| Schnelleingabe | `> https://…` (nur die Adresse nach `>`) wird ein Artikel statt einer Notiz, die Vorschau zeigt „Artikel · Lesestapel“. Ein Markdown-Zitat wie `> Ein kluger Satz` bleibt eine Notiz. Ohne Netz puffert das Cockpit den Eintrag wie jede Schnelleingabe und sendet ihn mit derselben ID nach; doppelt kommt er nicht an. |
| Mail | An die Capture-Adresse (siehe [Capture](#capture), gleicher Ordner) von einem freigegebenen Absender mit `[lesen]` irgendwo im Betreff (auch nach „Fwd:“) oder `>` vorn. Steht in der Mail nur eine Adresse, wird der Artikel geholt. Sonst wird die Mail selbst ein Dokument der Art `newsletter`: HTML gesäubert wie Artikel (kein Skript, Zählpixel fallen weg, Bilder werden Links), ohne HTML der Text in Absätzen; die Adresse ist `mid:<Message-ID>`, Titel der Betreff ohne Kürzel. Newsletter lassen sich direkt mit der Adresse abonnieren: Mails fremder Absender gehen immer in den Lesestapel, nie in Notizen oder Aufgaben. Lässt sich die eine Adresse nicht holen, wird die Mail mit dem Link gespeichert, statt bei jedem Abruf liegen zu bleiben. Lange Newsletter, die JMAP über 500 KB abschneidet, holt der Abruf als Blob ganz nach (bis 5 MB). |
| PDF | Im Cockpit unter `/lesen/hinzufuegen` hochladen (dort auch eine Adresse speichern), oder an den Endpunkt mit `Content-Type: application/pdf` (Felder dann als Query: `?title=…&id=…`). Höchstens 20 MB. Das Cockpit zieht den Text heraus und macht daraus Absätze als Lesetext mit Lesezeit; die Datei selbst wird nicht gespeichert. Titel aus den PDF-Metadaten, sonst Dateiname oder erste Zeile. Dieselbe Datei liegt nur einmal im Stapel (Adresse `pdf:sha256-…`). Gescannte PDFs ohne Text werden abgelehnt. |

`POST <PUBLIC_URL>/lesestapel/speichern` mit Header `Authorization: Bearer vct_…`
nimmt die Adresse als Text (die erste `http(s)`-Adresse darin) oder JSON
`{"url", "title"?, "source"?, "id"?}`; `source` ist `kurzbefehl` (Standard) oder
`import`. Mit `id` ist das Speichern idempotent wie bei `/capture`, ohne `id`
greift die Adresse. Antworten: `201 {"ok","id","title","url","kind","duplicate","message"}`,
`200` für ein schon gespeichertes Dokument, `400` bei falscher oder lokaler
Adresse, `401` ohne gültigen Token, `403` für einen Token ohne das Recht
**Lesestapel** (ein Capture-Token bekommt es nicht automatisch), `413` über 16 KB
Body. Fehler tragen wie bei `/capture` `status` und `message` im Body. Geholt wird
über denselben SSRF-geschützten Abruf wie im Formular.

PDF-Text liest `unpdf` (reines JavaScript, bündelt pdf.js, feste Version, ohne das
optionale native Canvas-Modul).

Der Kurzbefehl muss wie die anderen auf einem Mac signiert werden
(`node scripts/kurzbefehle/build.js`, dann `scripts/kurzbefehle/sign.sh`, siehe
[Capture](#capture)); bis dahin fehlt er unter **Einstellungen → Kurzbefehle**.

### iOS-App: Login und App-API

Die iOS-App (`dev.rubeen.cockpit`, Ordner `ios/`) zeigt das ganze Cockpit nativ in
SwiftUI (docs/ios-nativ.md). Sie meldet sich über das Login-Blatt des Systems an
(`ASWebAuthenticationSession`, damit Passkeys gehen; Callback über den Universal
Link `<PUBLIC_URL>/app/angemeldet`) und bekommt danach einen **Geräte-Token**, mit
dem sie alle JSON-Endpunkte unter `/api/…`, die Aktionen unter `/aktion/…`,
Einstellungen, API-Tokens und Sicherung nutzt, dazu Share Extension und
Vorlese-Player (VCP-91, Code in `src/web/app-access.js`). Dafür muss das Web-Cockpit eingerichtet sein
(`WEB_CLIENT_ID`); in Pocket ID ändert sich nichts, der Callback bleibt
`<PUBLIC_URL>/auth/callback`.

**Ablauf**

1. Die App erzeugt `verifier` (43–128 Zeichen aus `A–Z a–z 0–9 - . _ ~`, z. B.
   32 Zufallsbytes base64url), `challenge = base64url(sha256(verifier))` ohne
   `=` (genau 43 Zeichen) und einen zufälligen `state` (8–128 Zeichen, gleicher
   Zeichenvorrat).
2. Login-Blatt öffnen: `GET <PUBLIC_URL>/login?app=1&state=…&challenge=…`.
   Das läuft wie der Web-Login über Pocket ID (nur `ALLOWED_SUBJECTS`), aber mit
   `prompt=login`: Pocket ID (ab v2.6) fragt jedes Mal neu nach dem Passkey, auch
   wenn es im Safari-Speicher noch angemeldet ist. So kann keine fremde App still
   einen Login starten. Der Ablauf endet
   mit `303` auf `<PUBLIC_URL>/app/angemeldet?code=…&state=…`. Bei Abbruch oder
   abgelehntem Konto `…/app/angemeldet?error=access_denied&state=…`. Fehlen
   `state` oder `challenge` oder passen sie nicht, `400` (HTML). Das Ziel ist
   fest, kein Parameter ändert es; im Login-Blatt entsteht keine Sitzung. Das
   Login-Blatt fängt den Link ab (`callback: .https(host:path:)`); iOS lässt das
   nur für die App zu, die in `GET /.well-known/apple-app-site-association`
   steht (`applinks` für `/app/angemeldet*` und `webcredentials`, App-ID aus
   `APP_TEAM_ID` und `APP_BUNDLE_ID`, ohne Anmeldung, `application/json`). Wer
   `/app/angemeldet` im Browser öffnet, sieht nur „Zurück zur App …“; der Code
   darin wird dort nicht verarbeitet.

   Nur für einen lokalen Entwicklungsserver: Ist `PUBLIC_URL` nicht `https://`
   und `NODE_ENV` nicht `production` (das Image setzt es), geht der Redirect
   stattdessen auf `cockpit://login?…`, weil es ohne https keine Universal
   Links gibt. Die App nimmt das Schema nur in Debug-Builds an
   (siehe `ios/README.md`), ein Release-Build kennt es nicht.
3. `state` prüfen, dann innerhalb von 60 Sekunden einlösen:

```http
POST /api/app/einloesen
Content-Type: application/json

{"code": "…", "verifier": "…", "device": "Rubens iPhone", "replaces": "vct_…"}
```

```json
{
  "ok": true,
  "token": { "token": "vct_…", "id": "…", "name": "Rubens iPhone", "scopes": ["app", "lesestapel"] }
}
```

Der Code gilt für genau einen Versuch: Auch ein falscher Verifier verbraucht ihn.
Ungültig, abgelaufen oder schon eingelöst gibt `400` mit `"error": "invalid_code"`
(dann den ganzen Login neu starten, nie mit demselben Code wiederholen), ein
leerer oder zu langer Gerätename (höchstens 80 Zeichen) und mehr als 20 Tokens
`400` mit `"error": "bad_request"`. Mehr als 10 Versuche pro Minute vom selben
Absender (hinter dem Reverse Proxy der letzte Eintrag aus `X-Forwarded-For`) geben
`429`. Ein Token je Gerät: `replaces` ist der bisherige Token des Geräts (die App
schickt ihn mit, wenn sie noch einen hat), der Server widerruft ihn vor dem
Anlegen des neuen. Ist er unbekannt, schon widerrufen oder kein App-Token, ändert
sich nichts. Übrig gebliebene widerruft man unter **Einstellungen → API-Tokens**.

Ein Sitzungs-Cookie gibt es beim Einlösen nicht: Die native App arbeitet nur mit
dem Geräte-Token, so liegt auf dem Gerät keine Kopie einer Web-Sitzung (die ist
zustandslos signiert und gälte bis zum Ablauf, vgl. VCP-65). Lehnt der Server den
Geräte-Token ab (`401`, z. B. widerrufen), startet die App den Login oben neu,
auch wenn erst das Nachsenden von Geteiltem oder Fortschritt darauf stößt.

Den Geräte-Token legt die App sicher ab (Keychain, mit der Share Extension
geteilt). Er steht unter **Einstellungen → API-Tokens** mit dem Recht **App**
und dem Gerätenamen und lässt sich dort widerrufen; danach gibt jeder Endpunkt
sofort `401`. Er darf alles, was **Lesestapel** darf: Die Share Extension
speichert über `POST /lesestapel/speichern` (siehe oben). Abmelden in der App
widerruft ihn selbst (`POST /api/app/abmelden`) und löscht Website-Daten
früherer Versionen und den Keychain-Eintrag.

**App-API** (Header `Authorization: Bearer vct_…`, kein Cookie, kein CSRF):

| Route | Antwort |
|---|---|
| `GET /api/app/ich` | `{"ok", "name", "scopes": ["app","lesestapel"], "version": "0.1.0"}` — Token prüfen |
| `GET /api/app/stapel?zeit=15` | `{"ok", "zeit", "stimme", "items": [{"id","title","url","site","kind","minutes","remaining","progress"}]}` — Wiedergabeliste wie `/lesen/hoeren` (`zeit` 5, 15, 30 oder 60, sonst 15); `stimme` ist der Anbieter der Stimme vom Server (`"ElevenLabs"`) oder `null` |
| `GET /api/app/audio?id=…&von=…&bis=…` | MP3 (`audio/mpeg`) des Stücks `von`–`bis` (Zeichen wie `sentences`) von der Stimme auf dem Server; `404` ohne Stimme oder Artikel, `400` bei falscher Stelle, `502` mit `message`, wenn der Anbieter ablehnt |
| `GET /api/app/text?id=…` | `{"ok", "id", "title", "text", "sentences": [[start, end], …], "progress", "anchor"}` wie `/lesen/hoeren/text`; `404` ohne Artikel |
| `POST /api/app/fortschritt` | Body `{"id", "fortschritt": 0.42, "anker": 1234}` (Anker = Zeichen im Text, optional) → `{"ok", "progress"}` |
| `POST /api/app/abmelden` | Body `{}` → `{"ok": true}`; widerruft genau diesen Geräte-Token (Abmelden in der App), danach `401` |
| `POST /api/app/markierung` | Body `{"id", "quote", "prefix"?, "suffix"?, "start"?, "cid"?}` → `201 {"ok", "id", "duplicate": false, "message"}`; dieselbe `cid` noch einmal → `200` mit `"duplicate": true` |

Fehler: `{"error", "status", "message"}` mit `400` (fehlendes oder falsches
Feld, kein JSON), `401` (kein, unbekannter oder widerrufener Token), `403`
(gültiger Token ohne Recht **App**), `404`, `405` (falsche Methode), `409`
(`cid` gehört zu einem anderen Artikel), `413` (Body über 16 KB).
Fortschritt und Markierungen laufen durch dieselben Aktionen wie im Browser,
samt Lesestapel-Notiz im Vault.

### Semantische Suche und Graph

Das Cockpit bettet alle eigenen Notizen (ohne Readwise-Importe) abschnittsweise mit
**bge-m3** ein, einem mehrsprachigen Modell, das lokal in einem eigenen
Ollama-Container läuft (`ollama` in `docker-compose.example.yml`). Die Vektoren
liegen in `/data/vectors.db` neben dem Index; neu eingebettet wird nur, was sich geändert
hat. Der erste Lauf über den ganzen Vault dauert auf der CPU eine Weile, den Stand
zeigt `vault_stats` unter `semantic`. Bis dahin und wenn Ollama ausfällt, sucht
`vault_search` per Volltext weiter und sagt das im Feld `degraded`.

- **Hybride Suche** (`vault_search`, Standard): Volltext, Embeddings und
  Link-Nachbarschaft der besten Treffer, zusammengeführt per Reciprocal Rank
  Fusion. Findet auch Notizen, die dasselbe mit anderen Worten sagen. `mode: "text"`
  ist die bisherige UND-Volltextsuche, `mode: "semantic"` nur die Bedeutung.
- **Ähnliche Notizen** (`vault_similar`): Kandidaten für Querverbindungen, mit
  `unlinked_only` nur die noch nicht verlinkten.
- **Graph** (`vault_graph`, Seite `<PUBLIC_URL>/graph`): Wikilinks, semantische Kanten
  („ähnlich, aber nicht verlinkt“, gestrichelt), Zunder-Aufgaben aus Links in der
  Notiz (Status aus Zunder) und bei Tagesnotizen die Termine des Tages. Die Seite
  `/graph` ist zugleich die Suche des Web-Cockpits, mit Treffern beim Tippen
  (`/api/suche?q=…`); ein Treffer öffnet die Notiz, der Graph steht als Link daneben. Im Browser ist der Graph interaktiv (sigma.js mit
  ForceAtlas2-Physik): zoomen, Knoten ziehen, Klick klappt die Nachbarn einer
  Notiz auf, Doppelklick macht sie zur Mitte, Filter nach Art, und „Verlinken“
  hängt `- [[Ziel]]` an eine ähnliche Notiz an. Ohne JavaScript bleibt das
  SVG-Bild mit Links. Als JSON unter `/api/graph?pfad=…`.
- **Ganzer Vault** (Seite `<PUBLIC_URL>/graph/alles`): alle eigenen Notizen mit ihren
  Wikilinks in einem Bild, gefärbt nach oberstem Ordner oder Frontmatter-`type`.
  Vertrauliche, ausgeschlossene und Readwise-Notizen fehlen, ebenso Notizen unter
  `graphExclude` der Policy (etwa `wiki/index.md`, der sonst alles zu einem Stern
  um sich zieht; im Index und für Claude bleibt er). Das Layout rechnet der
  Server mit ForceAtlas2 in einem Worker-Thread, beim Start und gebündelt nach
  Änderungen am Index; die Positionen liegen neben dem Index in
  `graph-layout.json`, damit ein Neustart sofort ein Bild hat und neue Notizen sich
  ins bekannte Bild einfügen. Der Browser zeichnet nur (sigma.js): Beschriftungen
  beim Hineinzoomen, die Suche oben springt zur Notiz, ein Klick zeigt Weg zur
  Nachbarschaft und zur Notiz. JSON unter `/api/graph/alles` (gzip, ETag).

  Die Graph-Bibliothek liegt gebündelt unter `src/web/static/vendor/graph-lib.js`
  (eingecheckt, kein Build im Betrieb). Nach einem Versionswechsel von sigma,
  graphology oder ForceAtlas2 in `package.json`: `npm run vendor`.

Einrichtung: Dienst `ollama` wie im Compose-Beispiel, dann im Web-Cockpit unter
**Einstellungen → Embeddings** die Adresse `http://ollama:11434` eintragen; das
Modell lädt das Cockpit beim ersten Lauf selbst. Ein anderes Modell bettet den
Vault neu ein. Vertrauliche Notizen werden mit
eingebettet (das Modell läuft lokal), aber wie beim Volltext nur auf ausdrückliche
Anforderung ausgeliefert.

`mycel.py` (vault-skills) bleibt für Lebenszyklus, Lint und Supersession des
Mycel-Wikis zuständig; einen zweiten Embedding-Index baut es nicht auf (siehe
[docs/roadmap.md](docs/roadmap.md)).

Tests, ohne laufenden Container:
```bash
npm ci && npm test
```

## Aufbau

- `src/oauth/` — Token-Prüfung (RFC 9068, Audience-Bindung), Principal-Cache
- `src/vault/` — Markdown-Parser, SQLite-FTS5-Index, Link-Graph, Policy, Capture, Bearbeiten
- `src/mcp/` — MCP-Werkzeuge auf Basis von `@modelcontextprotocol/server` v2
- `src/http/` — HTTP-Schicht, Protected Resource Metadata, Host-Prüfung
- `src/sync/` — Sync-Adapter: Dateibeobachtung, inkrementeller Reindex, Sync-Status; `server/` ist der eigene Sync (Journal, Protokoll `/sync/v1`, 3-Wege-Merge)
- `obsidian-plugin/` — Obsidian-Plugin „Cockpit Sync“, der Client des eigenen Syncs (eine Datei, kein Build)
- `src/capture/` — Capture von außen: Endpunkte, Mail-Abruf, Zunder-Weiterleitung und -Brücke
- `src/cockpit/` — Wochenmodell: ISO-Wochen, Feuer-Notiz (mit Flammen aus Zunder), Kalender (iCal mit Serienauflösung, CalDAV), Einstellungen, Zusammenstellung aus Zunder
- `src/semantic/` — Embeddings (Ollama), Abschnitte, Vektorspeicher, hybride Suche
- `src/search/` — lesender Such-Endpunkt `/api/search` mit eigenem Token
- `src/graph/` — Graph um eine Notiz mit Aufgaben- und Termin-Knoten, Graph über den ganzen Vault mit vorberechnetem Layout (`whole.js`)
- `src/health/` — Zustand der Hintergrunddienste für `/zustand` und `/health`, Maskieren von Fehlertexten
- `src/lesen/` — Lesestapel: SQLite-Speicher (`store.js`), SSRF-sicheres Holen (`fetch.js`), Readability und Säubern (`extract.js`), Seiten und Routen (`pages.js`, `http.js`), Leseansicht und Markierungen (`doc.js`, `highlights.js`, Textanker in `anchor.js`), Wiedersehen (Planung und Clustering in `review.js`, Seite in `review-page.js`), Querverbindungen (`connections.js`, Embeddings der Markierungen in `embed-cache.js`)
- `src/fragen/` — Fragen an den Vault: Gespräche und Claudes Lauf (`chat.js`), Bausteine der Antworten mit Schema, Prüfung und HTML (`ui.js`), Seiten und Aktionen (`page.js`)
- `src/web/` — Web-Cockpit: OIDC-Login mit PKCE, signiertes Sitzungs-Cookie, HTML der Wochenansicht, Einstellungen, Suche und Graph
- `sync/` — Image des Sidecars `vault-sync` (Obsidian Headless mit Status-Wrapper)

## Sicherheitsentscheidungen

- **Bearbeiten nur lokal und nur mit eigenem Scope:** Es gibt kein „Datei komplett
  überschreiben“ — nur Textstelle ersetzen (muss eindeutig sein), anhängen und
  einzelne Frontmatter-Felder setzen. Bearbeitbar ist nur, was im Index steht:
  ausgeschlossene Pfade, vertrauliche Ordner, Readwise-Importe und alles außer
  `.md` bleiben gesperrt. Ändert Obsidian Sync die Datei zwischen Lesen und
  Schreiben, wird abgebrochen statt überschrieben.
- **Schreibgrenze wählbar über den Mount:** Zum Bearbeiten ist der Vault
  beschreibbar gemountet; die frühere Garantie „ein Code-Fehler kann keine
  bestehende Notiz verändern“ gilt damit nicht mehr. Wer sie zurück will, mountet
  den Vault wieder `:ro` (siehe `docker-compose.example.yml`) — die
  Bearbeitungswerkzeuge melden dann den Schreibschutz, Capture funktioniert weiter.
  Als Netz bleibt die Versionshistorie von Obsidian Sync.
- **Vertrauliche Ordner** werden indexiert, aber nur auf ausdrückliche Anforderung
  ausgeliefert. Welche das sind, steht in der Policy-Datei auf dem Server, nicht
  im Code.
- **Audience-Bindung:** Akzeptiert werden nur Tokens, deren `aud` exakt
  `<PUBLIC_URL>/mcp` enthält. Ein reines Login-Token kommt damit nicht durch —
  der von der MCP-Spec geforderte Schutz gegen Token-Passthrough.
- **Kein eigener Authorization Server:** Login, Consent, Refresh und Widerruf
  liegen vollständig bei Pocket ID.
- **Web-Login getrennt von MCP:** Das Web-Cockpit hat einen eigenen OIDC-Client
  und prüft das ID-Token (Signatur, `iss`, `aud` = Client-ID, `nonce`, PKCE,
  Subject). Das Sitzungs-Cookie ist `HttpOnly`, `Secure`, `SameSite=Lax` und gilt
  nicht für `/mcp`; das Subject wird bei jedem Request erneut gegen
  `ALLOWED_SUBJECTS` geprüft, „Überall abmelden“ widerruft alle Sitzungen. Die Content-Security-Policy erlaubt nur eigene Dateien
  (Stylesheet und `/static/cockpit.js`, kein Inline-Script). Einrahmen dürfen die Seiten nur
  sich selbst (`frame-src 'self'`, `frame-ancestors 'self'`), für den
  [Player beim Seitenwechsel](#player-beim-seitenwechsel); fremde Seiten können das Cockpit
  weiterhin nicht einrahmen (Clickjacking). Schreibende Aktionen
  (`/aktion/…`) brauchen Sitzung, gleiche Herkunft und ein CSRF-Token, das an das
  Sitzungs-Cookie gebunden ist; die Schnelleingabe schreibt nie in einen
  vertraulichen oder ausgeschlossenen Ordner der Policy.
- **App-Login mit Einmal-Code:** Die iOS-App bekommt nach Pocket ID
  nur einen Code auf den festen Universal Link `<PUBLIC_URL>/app/angemeldet`,
  60 Sekunden gültig, nur im Speicher, einmal einlösbar und an ihre Challenge
  gebunden (wie PKCE). Den Link bekommt nur die App mit der App-ID aus der
  `apple-app-site-association`; eine fremde App kann keinen eigenen Login
  starten und den Code abholen, wie es mit einem eigenen Schema ginge. Das
  Schema `cockpit://` gibt es nur bei `PUBLIC_URL` ohne https außerhalb von
  `NODE_ENV=production` (lokale Entwicklung) und nur in Debug-Builds der App. Der Geräte-Token ist ein
  normaler API-Token (nur Hash gespeichert, widerrufbar), das Einlösen ist
  begrenzt.
- **Readwise-Importe** sind eine eigene Indexklasse und standardmäßig aus der Suche
  ausgenommen, damit importierte Fremdtexte die eigenen Notizen nicht verdrängen.

Hintergrund und Entscheidungen: `docs/design.md`.
