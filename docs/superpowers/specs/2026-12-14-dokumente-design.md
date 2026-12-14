# Dokumente: Ablage mit verschlüsselten Originalen (VCP-154)

## Problem

Verträge, Versicherungen, Gehaltsnachweise und ähnliche Unterlagen liegen verstreut. Fragen wie
„Wie ist mein Dienstwagen geregelt?“ oder „Wie viele Kilometer hat der Leasingvertrag?“ kann
Claude über den Vault nicht beantworten. Fristen (Kündigung, Ablauf, jährliche Prüfung) gehen unter.

## Ziel

1. Dokumente hochladen (Web-Cockpit, iOS-Kurzbefehl).
2. Claude liest sie über MCP, sortiert ein und schreibt eine **Kerninfo-Notiz** in den Vault
   (Klartext, durchsuchbar über `vault_search`).
3. Das **Original** liegt danach nur verschlüsselt auf dem Server. Wer Zugriff auf den Server hat,
   kann es nicht öffnen. Ruben öffnet es im Browser mit seinem Passkey.
4. **Fristen** werden zu Zunder-Aufgaben und stehen in der Notiz.

## Entscheidungen

| # | Entscheidung | Grund |
|---|---|---|
| E1 | Schlüssel über **Passkey (WebAuthn PRF)**, entschieden von Ruben am 14.12.2026 | Schlüssel bleibt auf dem Gerät, Entschlüsseln im Browser möglich |
| E2 | **Öffentlicher Schlüssel auf dem Server**, privater nur verpackt (ECDH P-256 + HKDF-SHA-256 + AES-256-GCM, je Dokument ein frischer Ephemeral-Schlüssel) | Server kann verschlüsseln (auch Uploads von Claude, Kurzbefehl), aber nicht entschlüsseln |
| E3 | Privater Schlüssel liegt mehrfach verpackt im Schlüsselbund: je Passkey (HKDF aus PRF-Ausgabe) und einmal mit einem **Wiederherstellungsschlüssel** (PBKDF2-SHA-256, 600 000 Runden) | Passkey weg ≠ Dokumente weg; weitere Passkeys (YubiKey) ohne Neuverschlüsselung |
| E4 | **Eingang** mit Klartext auf Zeit: Ein Upload landet zuerst im Eingang (Original mit dem Server-Secret versiegelt, `secret-box`), bis Claude ihn einsortiert oder er verworfen wird, höchstens 14 Tage | Claude muss den Inhalt lesen können; im Cockpit gibt es kein eigenes LLM (Roadmap). Das Zeitfenster ist die bewusste Ausnahme und steht so in der Oberfläche |
| E5 | Option „ohne Auswertung direkt verschlüsseln“ beim Upload: kein Eingang, nur Titel, Notiz ohne Kerninfos | Für Dokumente, die nie im Klartext auf dem Server liegen sollen |
| E6 | MCP-Werkzeuge laufen unter dem vorhandenen Scope **`vault:edit`** | Kein neuer Scope in Pocket ID, kein Neuverbinden des Connectors |
| E7 | Originale liegen unter `/data/dokumente/ablage/`, nicht im Vault; der Schlüsselbund als `/data/dokumente-schluessel.json` geht in die Cockpit-Sicherung, die Originale nur ins Host-Backup | Obsidian kann die Dateien ohnehin nicht öffnen; Sicherung ist auf 32 MB begrenzt |
| E8 | Eine Notiz je Dokument, `type: dokument` im Frontmatter. Ein Nachfolger (neuer Gehaltsnachweis, Nachtrag) wird eine neue Notiz mit `ersetzt: [[…]]` | Einfach, nachvollziehbar, durchsuchbar |
| E9 | Der Skill `rechnung-einsortieren` bleibt vorerst, wie er ist (Follow-up) | Umfang |

## Architektur

```
Browser/Kurzbefehl ──upload──▶ Eingang (/data/dokumente/eingang, secret-box)
                                     │  MCP: dokument_eingang, dokument_lesen
                                     ▼
Claude ──dokument_einsortieren──▶ Cockpit:
   1. Original mit öffentlichem Schlüssel verschlüsseln → /data/dokumente/ablage/<id>.vcdok
   2. Notiz mit Frontmatter + Kerninfos in den Vault (editor.create)
   3. Fristen → Zunder-Aufgaben (createTask, clientRef = dokument:<id>:<n>)
   4. Eingang löschen
Browser /dokumente ──GET Chiffrat──▶ Passkey (PRF) → privaten Schlüssel entpacken → entschlüsseln → anzeigen
```

### Krypto-Modul (isomorph)

`src/web/static/dokumente-crypto.js`: ein Skript ohne Importe, nur WebCrypto (`globalThis.crypto.subtle`),
das `globalThis.VcDokumente` setzt. Der Browser lädt es als normales Skript, Node importiert es für
Server und Tests (`import '../web/static/dokumente-crypto.js'`). So gibt es den Code genau einmal.

- `generateKeyPair()` → `{ publicJwk, privatePkcs8 }` (ECDH P-256).
- `encryptFor(publicJwk, bytes, meta)` → Umschlag-Bytes. Format: Magic `VCDOK1`, dann JSON-Kopf
  (Länge 4 Byte) mit `epk` (JWK), `salt`, `iv`, danach das Chiffrat. Klartext = JSON-Meta
  (`name`, `type`, `size`) mit Längenpräfix + Dateibytes; Dateiname und Typ sind also auch verschlüsselt.
  AAD = Magic + Kopf.
- `decryptWith(privatePkcs8, envelope)` → `{ meta, bytes }`.
- `wrapWithPrf(privatePkcs8, prfOutput)` / `unwrapWithPrf(wrap, prfOutput)` (HKDF, Info `vc-dokumente-passkey`).
- `wrapWithRecovery(privatePkcs8, code)` / `unwrapWithRecovery(wrap, code)` (PBKDF2 600 000).
- `newRecoveryCode()` → 32 Zeichen Crockford-Base32 in Vierergruppen (160 Bit).

### Schlüsselbund

`/data/dokumente-schluessel.json`, geschrieben mit `writePrivate`:

```json
{ "version": 1, "created": "…", "publicKey": { JWK },
  "wraps": [
    { "id": "…", "kind": "passkey", "label": "iPhone", "credentialId": "b64url", "prfSalt": "b64url", "iv": "…", "ct": "…", "created": "…" },
    { "id": "…", "kind": "recovery", "salt": "…", "iterations": 600000, "iv": "…", "ct": "…", "created": "…" } ] }
```

Der Server prüft beim Speichern nur die Form (JWK P-256 öffentlich, keine `d`-Komponente, mindestens ein
Passkey- und genau ein Recovery-Wrap). Einrichten geht nur, solange es keinen Schlüsselbund gibt;
weitere Passkeys anhängen und einzelne entfernen (nie den letzten Passkey, nie den Recovery-Wrap) geht danach.

### Eingang und Ablage (`src/dokumente/store.js`)

- `eingang/<id>.meta.json`: `{ id, name, type, size, uploaded, source }` (Auflisten liest nur das),
  `eingang/<id>.json`: `{ id, sealed }`, `sealed` = secret-box mit Kontext `dokument:<id>`. Text wird beim Lesen extrahiert (PDF über `unpdf`, wie `src/lesen/pdf.js`).
- `ablage/<id>.vcdok`: Umschlag aus dem Krypto-Modul.
- Aufräumen: Eingang älter als 14 Tage wird beim Start und stündlich gelöscht.
- Grenzen: 25 MB je Datei; erlaubt sind PDF, JPEG, PNG, HEIC, WebP, Text.

### MCP-Werkzeuge (Scope `vault:edit`)

| Werkzeug | Zweck |
|---|---|
| `dokument_eingang` | Offene Uploads auflisten (id, Name, Typ, Größe, Alter) und ob ein Schlüsselbund eingerichtet ist |
| `dokument_lesen` | Inhalt eines Uploads: Text (PDF-Textebene, mit `offset` für lange Dokumente) oder das Bild als MCP-Bildinhalt; gescannte PDFs ohne Textebene: Hinweis |
| `dokument_einsortieren` | Titel, Ordner, Kategorie, Felder, Kerninfos (Markdown), Fristen, Tags, optional `ersetzt` → verschlüsseln, Notiz, Zunder, Eingang löschen |
| `dokument_verwerfen` | Upload aus dem Eingang löschen |
| `dokument_fristen` | Kommende Fristen aus allen `type: dokument`-Notizen, sortiert, optional bis Datum |

Notiz (Ordner von Claude gewählt, nur `core`-Ordner laut Policy, wie `vault_create`):

```markdown
---
type: dokument
title: Leasingvertrag Dienstwagen
dokument_id: <id>
kategorie: vertrag
bereich: Arbeitnehmer
vertragspartner: …
gueltig_ab: 2025-04-01
gueltig_bis: 2028-03-31
fristen:
  - datum: 2027-12-31
    titel: Kündigungsfrist Leasing
    aufgabe: VCP-…
ersetzt: "[[…]]"
tags: [dokument]
erfasst: 2026-12-14
---

# Leasingvertrag Dienstwagen

<Kerninfos von Claude>

## Original
Verschlüsselt abgelegt. Öffnen im Cockpit: <PUBLIC_URL>/dokumente#<id>
```

Freie Felder kommen als flache Schlüssel ins Frontmatter (nur `[a-z0-9_]`, Werte String/Zahl/Bool).

Fristen → Zunder: `createTask({ title: "<Frist> – <Titel>", due: datum − vorlauf_tage, description mit Link
zur Notiz, vaultLinks: [notiz], location })`, `location` über den Bereichsnamen (`listStructure`), sonst Inbox.
`wiederholung: jaehrlich|monatlich` setzt `recurrence` (`from: due`). Ohne Zunder-Konfiguration: Fristen nur in
der Notiz, Hinweis im Ergebnis.

### Web-Cockpit `/dokumente`

- Ohne Schlüsselbund: Einrichten (Passkey mit PRF anlegen, Schlüsselpaar im Browser erzeugen,
  Wiederherstellungsschlüssel einmal anzeigen, Bestätigung „notiert“ vor dem Speichern).
  Kein PRF verfügbar → klare Meldung, nichts wird gespeichert.
  Vor dem Speichern (auch beim Hinzufügen eines Passkeys) ein `get` mit demselben PRF-Salt; gilt die
  PRF-Ausgabe daraus, und beide Wraps (Passkey, Wiederherstellung) müssen sich zum privaten Schlüssel
  zurück öffnen lassen, sonst Meldung und nichts gespeichert.
- Upload-Formular (Datei, optional „ohne Auswertung direkt verschlüsseln“ + Titel).
- Eingang mit Hinweis auf das Zeitfenster, „Verwerfen“.
- Ablage: Liste aus dem Index (`type: dokument`), nächste Frist, Link zur Notiz, „Öffnen“ (Passkey,
  entsperrter Schlüssel bleibt nur im Speicher der Seite).
- Schlüssel: Passkeys auflisten, weiteren Passkey hinzufügen, entfernen, mit Wiederherstellungsschlüssel entsperren.
- Erreichbar über die Befehlspalette und einen Link unter Einstellungen.

### Kurzbefehl

`POST /dokumente/hochladen?name=…` mit Rohdaten, Token-Recht `dokumente` (schließt nichts weiter ein),
Antwort mit `message` wie bei Capture.

## Sicherheit

- Ruhende Originale nach dem Einsortieren: ohne Passkey oder Wiederherstellungsschlüssel nicht lesbar.
- Eingang: Wer den Server und `/data/credentials-key` hat, kann offene Uploads lesen. Zeitfenster
  ≤ 14 Tage, in der Oberfläche benannt; E5 umgeht es.
- Ein aktiver Angreifer auf dem Server könnte künftige Uploads oder das ausgelieferte JavaScript
  verändern. Das deckt diese Stufe nicht ab (wie bei jeder Web-App mit Browser-Krypto).
- Notizen mit Kerninfos sind Klartext im Vault, so gewollt.

## Nicht in diesem Schritt

OCR für gescannte PDFs auf dem Server, Ablösung von `rechnung-einsortieren`, Anzeige in der iOS-App,
Verschlüsseln im Browser schon vor dem Upload für E5 (der Server sieht die Datei bei E5 kurz im Speicher).
