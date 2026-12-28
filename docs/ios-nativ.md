# iOS-App nativ

Ziel: Die iOS-App kann alles, was das Web-Cockpit kann, in SwiftUI statt im WKWebView. Das
Web-Cockpit bleibt für Desktop und Browser; beide sprechen mit demselben Server.

**Stand:** erreicht (Phasen 0 bis 4). Jede Seite des Cockpits hat einen nativen Bildschirm, die
App enthält keinen WKWebView mehr. Nur der Login läuft im Login-Blatt des Systems
(`ASWebAuthenticationSession`, wegen Pocket ID und Passkeys).

## Warum

In der Web-Hülle ist jeder Tipp ein Seitenwechsel zum Server, und die Wochenseite wartet bei jedem
Aufruf auf Zunder und den Kalender. Nativ zeigt die App sofort den letzten Stand (lokal gespeichert)
und holt im Hintergrund den neuen; Abhaken und Menüs ändern die Ansicht sofort und senden danach.

## Bauweise

- **Server**: Die App meldet sich mit ihrem Geräte-Token (`Authorization: Bearer vct_…`, Recht
  `app`) an. Damit gelten alle JSON-Endpunkte unter `/api/…`, alle Aktionen unter `/aktion/…` (ohne
  CSRF, mit `Accept: application/json`), `/notiz/bild` und `/kurzbefehle/*.shortcut`
  (src/web/http.js, `appSessionOf`). Entscheidung: Der Geräte-Token darf auch Einstellungen,
  API-Tokens und Sicherung (`/api/einstellungen…`); er ist auf dem Gerät so vertrauenswürdig wie
  das Sitzungs-Cookie. Geheimnisse gibt der Server nie zurück (leeres Feld = unverändert).
- **`CockpitShared`** (ios/Shared): alles ohne Oberfläche, nur Foundation und Observation, baut
  und testet auch unter Linux (`swift build`, `swift test`): Modelle, `CockpitAPI`, Zwischenspeicher
  (`SnapshotStore`), die Stores der Bildschirme mit optimistischen Änderungen und Rückgängig.
- **App** (ios/Cockpit): SwiftUI-Ansichten auf diesen Stores, je Bereich ein Ordner unter
  `Cockpit/Native/`. Links aus nativen Inhalten (Notiz, Leseansicht, `redirect`) entscheidet
  `NavigationDecision` (`Links.swift`): Reiter wechseln, Bereich im Lesen wählen, Abschnitt der
  Einstellungen öffnen oder Notiz, Graph, Suche und Zustand als Blatt mit eigenem Stapel zeigen.
- **Sofort statt warten**: Jeder Store zeigt zuerst den gespeicherten Stand (mit „Stand von …“,
  wenn er alt ist), lädt dann neu. Ohne Netz bleibt der gespeicherte Stand; Schnelleingabe und
  Leseansicht puffern Schreibendes (wie `offline.js` im Web), andere Aktionen melden „Keine
  Verbindung zum Cockpit. Nichts gespeichert.“ und lassen die Ansicht, wie sie war.

## Phasen

Jede Phase ist ein eigener PR; `ios-test` (macOS) baut und testet, `swift test` die Logik.

| Phase | Inhalt | Server | Stand |
|---|---|---|---|
| 0 | Fundament: Geräte-Token für `/api` und `/aktion`, Linux-Build von `CockpitShared`, App-Rahmen mit Reitern, **Woche nativ** (Feuer, Flammen, Big Rocks, Termine, Aufgaben, Inbox, Menüs, Schnelleingabe mit Vorschau, laufende Flamme, Rückgängig), **Rückblick** und **Planen** nativ | `appSessionOf`, `/api/rueckblick`, `/api/planen` | fertig |
| 1 | Lesen I: Eingang (Karten wischen), Stapel, Folgen-Liste und „Neue Folge“, Player eingebunden, Hinzufügen | JSON für Eingang, Stapel, Folgen, Kosten der neuen Folge | fertig |
| 2 | Lesen II: Leseansicht mit Markierungen, Notizen, Fortschritt, Verbinden; Markiert; Wiedersehen | JSON für Dokument, Markierungen, Wiedersehen | fertig |
| 3 | Feeds und Gruppen, OPML; Suche, Wissen, Notiz (Markdown nativ), Graph | JSON für Feeds, Notiz (als Blöcke), Wissen, Suche, Graph mit Listen | fertig |
| 4 | Einstellungen (alle Abschnitte, Kalender), API-Tokens, Kurzbefehle, Sicherung, Zustand mit „Störung“ in der Woche, natives Abmelden; WKWebView entfällt | `/api/einstellungen…` mit Geräte-Token, `/api/zustand`, `alert` in `/api/woche` | fertig |

Seit Dezember 2026 gibt es Folgen, Vorlesen, Markieren und Wiedersehen in App und Server nicht mehr.

Die Bestandsaufnahme der Funktionen je Bereich (Felder, Aktionen, Meldungen) ist die Prüfliste für
„gleiche Funktionen“.

## Was wo nativ ist

| Web | App |
|---|---|
| `/lesen/eingang`, `/lesen/stapel`, `/lesen`, `/lesen/weiter`, `/lesen/ingest`, `/lesen/feeds` | Reiter **Lesen** (`LesenScreen`), Bereiche als Glas-Chips |
| `/wissen` | Reiter **Lesen**, ohne Chip, nur über Links |
| `/lesen/folgen`, `/lesen/markiert`, `/lesen/wiedersehen` | entfallen, alte Links landen unter „Weiter“ |
| `/lesen/doc?id=`, `/lesen/ingest/doc?id=` | auf dem Stapel des Reiters Lesen (`ReaderScreen`, `IngestReviewScreen`) |
| `/fragen`, `/fragen?id=` | Reiter **Fragen** (`AskScreen`, `AskThreadScreen`) mit einem Eingabefeld, Gesprächen und Vorschlägen |
| `/heute`, `/heute/bogen` (seit Dezember 2026 auch im Web), `/`, `/planen`, `/rueckblick` der laufenden Woche | Reiter **Heute** (`TodayScreen`, `SheetScreen`) mit den Bögen für Tag und Woche; Hinweis „Störung“ oben |
| andere Wochen, `/planen` mit `q`, `bereich` oder `aus` | Web-Seite im `SFSafariViewController` |
| `/graph?q=` | Blatt (`SearchScreen`), Lupe im Lesen, Menü auf Heute |
| `/notiz?pfad=`, `/graph?pfad=`, `/graph/alles?pfad=` | Blatt bzw. Stapel (`NoteScreen`, `GraphScreen`, `WholeGraphScreen`) |
| `/einstellungen#abschnitt`, `/zustand` | Blatt (`SettingsScreen`, `SettingsSectionScreen`, `HealthScreen`), Zahnrad im Lesen, Menü auf Heute |
| `POST /logout` | Einstellungen → Diese App → Abmelden (widerruft den Geräte-Token) |

## Redesign (VCP-153)

Seit November 2026 ist die App ums Lesen gebaut und setzt iOS 26.1 voraus: Liquid Glass für alles,
was über dem Inhalt schwebt, der Inhalt selbst bleibt Papier. Eingang und Leseansicht sind neu
gebaut, die übrigen Lese-Bildschirme haben die neuen Bausteine übernommen. Die alten Ansichten für
Woche, Planen und Rückblick sind entfallen, seit die Bögen auf Heute stehen. Einzelheiten stehen
in `ios/README.md`. Für den Kartenstapel liefert `/api/lesen/eingang` die nächsten Karten mit
(`next`, `vaultEnabled`).
