# Träume-Seite: verstehen, was passiert ist (Design, kurz)

Stand 18.12.2026, Folge aus VCP-156. Ruben hat den Entwurf im Chat freigegeben („Ja, das passt so“).

## Absicht

Nach einem Lauf soll Ruben auf einen Blick verstehen, was der Traum getan hat. Er soll auch prüfen können, ob die Arbeit gut ist, solange er dem Traum noch nicht vertraut. Die Seite muss außerdem ohne bekannte Adresse erreichbar sein.

Heute:
- Die Seite ist nur über die Suchpalette erreichbar.
- Die Liste zeigt Lauf-IDs, Dateizahlen und einen Worklog mit Werkzeugschritten.
- Der Inhalt steht erst im Bericht, und dessen `[[…]]`-Links sind nicht anklickbar.

## Ziele

1. **Kopfzeile:** Eigener Eintrag „Träume“ zwischen „Lesen“ und „Suche“ (`src/web/layout.js`, `NAV`). Die Zahl der ungesehenen Berichte steht dahinter, nur solange sie größer als 0 ist.
2. **Karte „neuester Traum“:** oben auf `/traeume`, gebaut aus dem Bericht des neuesten Laufs. Inhalt:
   - Datum, Pill „ungesehen“, Zusammenfassung (das Zitat aus dem Bericht)
   - Zahlen als Chips, Warnungen (Abbruch, Secret-Scan, Rücksetzer)
   - „Was sich geändert hat“ mit Art und Seite, jede Seite als Link auf `/notiz?pfad=…`
   - 💭 Ideen, ⏳ Offen über 14 Tage
   - eingeklappt: „Verworfen (n)“ und „Technisches“ (der Worklog)
   - „Lauf rückgängig machen“ in der Karte
3. **Vorher/Nachher je Seite:** „Änderung ansehen“ klappt einen Zeilenvergleich auf. Verglichen wird der Vorher-Stand aus dem Snapshot des Laufs mit dem Stand jetzt; neue Seiten zeigen nur den Inhalt.
   - Hat sich die Datei seit dem Lauf geändert (Hash ≠ `after`), steht das als Hinweis darüber.
   - Nach „rückgängig“ gibt es keinen Vergleich mehr, dafür den Vermerk „rückgängig gemacht“.
4. **Frühere Träume:** kompakte Liste darunter (Datum, Zahlenzeile, ungesehen). Ein Klick öffnet dieselbe Karte als Einzelseite `/traeume/<name>`.
5. **„gesehen“:** Die Karte für einen ungesehenen Bericht anzuzeigen zählt als Öffnen, wie heute die Einzelseite. Ausnahme bleibt HEAD.

## Nicht-Ziele

- Änderungen am Berichtsformat in `_System/traeume/` (die Vault-Notiz bleibt, `/tages-planung` liest sie).
- Einzelne Seiten zurücksetzen (Rückgängig bleibt je Lauf).
- Ein Hinweis auf der Wochenseite; das macht `/tages-planung`.

## Anti-Ziele

- Vorher/Nachher umgeht die Policy: Inhalte aus Ordnern, die der Index ausschließt oder als vertraulich führt, erscheinen nicht. Maskierte Namen bleiben maskiert.
- Die Karte wird so lang, dass man sie überspringt: Verworfenes und Worklog bleiben eingeklappt, Vergleiche öffnen erst auf Klick.

## Ansätze

- **A (gewählt): Karte aus dem vorhandenen Bericht plus Snapshot-Vergleich.**
  - Der Bericht hat ein festes Format, das das Cockpit selbst schreibt (`src/traum/report.js`). Die Seite liest ihn und baut die Karte.
  - Den Zuordnungsschlüssel für den Vergleich liefert das Manifest des Laufs.
  - Keine neuen Daten, keine Migration.
- **B: Strukturierte Laufdaten zusätzlich als JSON speichern** und die Karte daraus bauen. Das ist robuster als Parsen. Es hilft aber erst künftigen Läufen und verdoppelt die Wahrheit.
- **C: Nur Kopfzeile plus anklickbare Links im bestehenden Bericht.** Das ist am kleinsten, beantwortet aber „was genau hat er geschrieben?“ nicht.

Ruben wollte das Vorher/Nachher, daher A.

## Rahmen

- Bestehende Bausteine nutzen:
  - `appHeader`/`NAV` für die Kopfzeile
  - `createLinkResolver` bzw. die Notizseite für Links
  - `worklogHtml`
  - `snapshots` für Vorher-Stände
  - Bei Bedarf einen Zeilenvergleich aus `src/sync/` (sonst ein kleiner LCS-Vergleich)
- Serverseitig gerendert, ohne neues Framework; das Aufklappen per `<details>`.
- Deutsch mit echten Umlauten in der Oberfläche, Code auf Englisch.
- Pfade nur über die bestehenden Prüfungen (`safeFile`, Realpath im Vault, kein Symlink).

## Dem Builder überlassen

- Wie der Bericht geparst wird (Abschnitte nach Überschrift, Zeilenmuster `- <art> [[slug]] — grund`) und wie ein Slug über das Manifest auf seinen Pfad abgebildet wird.
- Die Darstellung des Vergleichs: Kontextzeilen, Kürzen langer unveränderter Blöcke.
- Wo die Zahl der ungesehenen Berichte für die Kopfzeile herkommt, ohne jede Seite teuer zu machen.
