# Laterne für iOS

Native App zum Server (technisch weiter `Cockpit`, Epic VCP-89). Das Xcode-Projekt entsteht aus `project.yml` mit
[xcodegen](https://github.com/yonaskolb/XcodeGen) und wird nicht eingecheckt.

## Bauen und testen

```sh
brew install xcodegen
cd ios
make project   # erzeugt Cockpit.xcodeproj
make build     # Simulator-Build ohne Signieren
make test      # Unit-Tests auf dem neuesten verfügbaren iPhone-Simulator (die App braucht iOS 26.1)
```

- `DESTINATION='platform=iOS Simulator,name=iPhone 17'` wählt einen anderen Simulator.
- `BUILD_NUMBER=…` setzt die Build-Nummer (`CURRENT_PROJECT_VERSION`).
- Server-URL: Release nutzt `https://vault.rubeen.dev` (`COCKPIT_SERVER_URL` in `project.yml`,
  dazu der Host in `COCKPIT_SERVER_HOST` für Associated Domains und App-Bound Domains).
  Für Debug `Config/Local.xcconfig.example` nach `Config/Local.xcconfig` kopieren und anpassen
  (gilt für App und Share Extension).

## Aufbau der App

- **Login** (`Login.swift`, `AppModel.swift`): Login-Blatt des Systems
  (`ASWebAuthenticationSession`, `prefersEphemeralWebBrowserSession = false`, damit Pocket ID
  angemeldet bleibt und Passkeys greifen) auf `/login?app=1&state&challenge` mit PKCE. Der Callback
  ist der Universal Link `https://<Host>/app/angemeldet` (`callback: .https(host:path:)`, ab
  iOS 17.4). Dafür stehen `applinks:` und `webcredentials:` des Hosts in den Entitlements, und der
  Server liefert `/.well-known/apple-app-site-association` (siehe README im Repo, „iOS-App: Login
  und App-API“). Danach `POST /api/app/einloesen`: der Geräte-Token kommt in die geteilte
  Keychain-Gruppe; ein noch vorhandener alter Token geht als `replaces` mit und wird dabei
  widerrufen (ein Token je Gerät). Gerätename: „iPhone · iPhone17,1 · 23.10.2026“ (`UIDevice.name` ist nur „iPhone“).
- **Rahmen** (`Cockpit/Native/MainView.swift`, `AppModel.swift`, docs/ios-nativ.md): nach dem Login
  die Reiter **Heute · Lesen**, beide nativ; es gibt keinen WKWebView mehr. Die App beginnt mit dem
  Blatt. Mindest-iOS ist 26.1: Tableiste, Leisten und Knöpfe sind Liquid Glass, die Tableiste zieht
  sich beim Scrollen zusammen (`tabBarMinimizeBehavior`). Jeder Reiter hat einen Stapel
  (`AppModel.todayPath`, `AppModel.libraryPath`). Die
  Bildschirme nehmen die Stores aus `CockpitShared` (`CockpitSession`: API mit dem Geräte-Token,
  Zwischenspeicher, Meldungen); 401 von der API startet den nativen Login und kehrt danach zum
  Reiter zurück. Links aus nativen Inhalten (Notiz, Leseansicht, `redirect` einer Aktion) gehen
  über `NavigationDecision` (`Cockpit/Native/Links.swift`): `/`, `/planen` und `/rueckblick` der
  laufenden Woche führen zu Heute (`NativeRoute`), andere Wochen und Planen mit Vorbelegung
  (`q`, `bereich`, `aus`) öffnen die Web-Seite im `SFSafariViewController`. Seiten des Lesens wählen
  den Bereich (`AppModel.show(_:)`); Notiz, Graph, ganzer Vault, die Suche, Zustand und die
  **Einstellungen** kommen als Blatt mit eigenem Stapel (`AppModel.pageSheet`, Links darin legen
  die nächste Seite obendrauf, ein Abschnitt der Einstellungen liegt auf ihrer Übersicht).
  Suche (Lupe), „Hinzufügen“ (+) und die Einstellungen (Zahnrad) stehen im Lesen oben rechts, auf Heute im Menü ⋯.
  Fremde Hosts öffnen sich im `SFSafariViewController`, `mailto:` und `obsidian://` im System.
- **Bausteine** (`Cockpit/Native/Glass.swift`, `Theme.swift`): Der Inhalt bleibt Papier in den
  Farben aus cockpit.css; alles, was darüber schwebt, ist Glas (`GlassIconButtonStyle`,
  `GlassCapsuleButtonStyle`, `glassPanel()`, Chips und stille Knöpfe in `LesenComponents.swift`,
  Meldungen). Dazu `ProgressRing`, `SourceMonogram` (Kürzel einer Quelle, Farbe aus dem Namen) und
  die Federn in `Motion`. Mit „Bewegung reduzieren“ wird nur übergeblendet.
- **Eingang** (`Cockpit/Native/Lesen/EingangScreen.swift`, `EingangCard.swift`, `InboxStore`): der
  Eingang als Kartenstapel. `GET /api/lesen/eingang` bringt die oberste Karte und die nächsten acht
  (`next`); nach einer Entscheidung liegt die nächste sofort oben, gesendet wird der Reihe nach, und
  erst wenn alles angekommen ist, lädt der Eingang neu. Scheitert eine Entscheidung, kommen sie und
  alle noch nicht gesendeten zurück. Wischen: links weg, rechts lesen, unten Stapel, oben in den
  Vault (nur wo „Ablegen“ geht); die Richtung steht nach 14 pt fest, ausgelöst wird ab 28 % der
  Kartenbreite bzw. 110 pt, ein Schwung reicht (`EingangSwipe`). Beim Ziehen zeigen Stempel,
  Farbschein und der passende Knopf, wohin es geht; an der Schwelle, beim Loslassen und beim
  Rückgängig gibt es Haptik. Die Karte trägt den Vorschlag der Vorsortierung (`InboxSuggestion`:
  Wahl, Anteil, Verteilung als Balken), der vorgeschlagene Knopf einen Ring. Ein Tipp auf die Karte
  öffnet den Text zum Reinlesen, ohne zu entscheiden. Glas-Leiste: Rückgängig, Weg, Stapel, Lesen,
  Ablegen; mit Tastatur Pfeile, Z und A. Oben der Gruppenfilter als Menü und „x von y heute“ als
  Ring. Weg, Stapel und Lesen zeigen keine Meldung mehr.
- **Heute** (`Cockpit/Native/Blatt/`, Stores `SheetStore` und `DictationStore`): Tagesplanung und Tagesabschluss,
  von Claude auf dem Server vorbereitet (`src/sheet/`, `/api/blatt`), dazu Aufgaben und Termine. Vorschläge sind
  gestrichelt und zählen erst bestätigt. Entwürfe liegen in `Application Support/Boegen` und gehen mit fester
  Sendungs-ID raus, sobald Netz da ist; Aufnahmen in `Application Support/Aufnahmen` werden erst gelöscht, wenn
  ihr Text gesichert ist. Erkannt wird auf dem Gerät (`SpeechEngine`). `dev.rubeen.cockpit://heute` öffnet das Blatt.
  Ist der Tagesbogen am Server aus (`/api/blatt` antwortet 503), steht dort der Weg in die Einstellungen
  (Lesestapel → Tagesbogen), darunter Aufgaben und Termine von heute aus `GET /api/woche` (`WeekStore`,
  `WeekModel.todayTasks`). Nur in Zunder für heute Eingeplantes ohne Fälligkeit fehlt dann.
  Im Simulator gegen einen lokalen Server: `-DeviceToken vct_… -DictationDemo "Text"` (Debug-Build).
- **Reiter „Lesen“** (`Cockpit/Native/Lesen/LesenScreen.swift`, `LesenSectionBar`): über Glas-Chips
  Sichten (mit der Zahl zu sichtender Texte), Stapel, Weiter, Ingest (mit der Zahl bereiter Entwürfe,
  nur wenn der Server ihn kennt) und Feeds (`LesenSection.library`, `AppModel.readingSection`).
  Folgen, Markiert, Wiedersehen und Wissen haben keinen Chip; Links öffnen sie weiter in diesem Reiter.
- **Leseansicht** (`ReaderScreen.swift`, `ReaderScreenPanels.swift`, `ReaderScreenText.swift`): Der
  Text läuft bis unter die Leisten, die Tableiste ist dort weg. Oben schweben nur Zurück und das
  Menü, unten eine Glas-Leiste (`ReaderControlBar`): Markierungen mit Zahl, Fortschritt als Ring
  mit „noch n min“ (antippen springt zur gespeicherten Lesestelle), Darstellung (Schriftgröße,
  ohne Serifen, System · Hell · Nacht nur für die Leseansicht). Mit einer Auswahl wird sie zur
  Auswahl-Leiste, am Ende des Texts zu „Gelesen“ mit „Fertig, weg“ und „Ingest entwerfen“; danach zeigt die Leiste
  „Wiki“ den Stand, und der fertige Entwurf öffnet sich in der Prüfansicht.
- **Weiter** (`Cockpit/Native/Lesen/WeiterScreen.swift`, `WeiterStore`, `GET /api/lesen/weiter`):
  oben „Als Nächstes“ (ein Knopf: Prüfen, Anhören spielt die Folge im nativen Player, „Alle
  entwerfen lassen“ oder Sprung auf eine Stufe), darunter Prüfen · Anhören · Entscheiden · Fehler ·
  Weiterlesen · Läuft mit der Spur je Text (Gelesen/Gehört · Entwurf · Im Wiki · Eingepflanzt) und
  den Knöpfen der Stufe (Ins Wiki: entwerfen, Nur in den Vault, Fertig, weg, Als gehört markieren,
  Erneut entwerfen bzw. einpflanzen). „Fertig, weg“, „Nur in den Vault“ und „Als gehört markieren“
  nehmen den Eintrag sofort heraus (bei Ablehnung zurück, Meldung mit „Rückgängig“). Läuft etwas,
  lädt der Bildschirm alle 5 s neu. Der Stapel zeigt oben „n Texte sind gelesen oder gehört – wie
  weiter?“ (`decide`). Fixtures: `lesen-weiter*.json`, `lesen-folgen-gehoert.json`,
  `lesen-stapel-weiter.json`, erzeugt aus src/lesen/weiter.js und folgen-page.js.
- **Folgen gehört** (`FolgenScreen.swift`, `EpisodesStore`, `EpisodePlayer.swift`): Gruppen Zum Hören
  (angefangene zuerst) · Entsteht · Nur Transkript · Gehört (eingeklappt, kleinere Karten), je fertiger
  Folge „angefangen, bei 3:05“ bzw. „gehört am …“ und „Als gehört markieren“ / „Doch nicht gehört“
  (mit Rückgängig), je Transkript „Als erledigt markieren“ / „Doch nicht erledigt“. Der native Player
  meldet die Stelle (`APIClient.reportListening`, höchstens alle 30 s, beim Anhalten und am Ende); kurz
  vor Schluss vermerkt der Server die Folge als gehört. Ein
  Transkript (Podcast, Report) hat „Einmal-Link“: `/aktion/lesen/folge/teilen` liefert eine Adresse,
  die 15 Minuten lang einmal das Gesprochene als Markdown zurückgibt; sie geht gleich ins Teilen-Blatt.
- **Ingest** (`Cockpit/Native/Lesen/IngestScreen.swift`, `IngestReviewScreen.swift`,
  `IngestReviewFocus.swift`, `IngestReviewScreenParts.swift`; Stores `IngestStore`,
  `IngestReviewStore` in `CockpitShared`): Bereich „Ingest“ im Lesen mit der Zahl bereiter
  Entwürfe (nur, wenn der Server ihn kennt), oben „Durcharbeiten“, die bereiten Entwürfe als
  Karten (Quelle, Titel, das erste Neue, Pillen aus `digest`: „2 neu“, „1 Widerspruch“, „3 zu
  entscheiden“ oder „nur Routine“), dazu „In Arbeit“, „Fehler“ und „Ganzen Stapel entwerfen“.
  Die Prüfansicht liegt auf dem Stapel des Lesens und zeigt zuerst das Relevante: Fortschritt
  („1 von 4“), Titel und Pillen, „Neu für dich“ als nummerierte Karten (ohne Neues die ersten drei
  Kernaussagen), „Berührt dein Wiki“ (Widerspricht, Bestätigt, Dockt an, die Seite als Link),
  „Du entscheidest“ (die nicht vorausgewählten Vorschläge als Karten mit „Weglassen“/„Aufnehmen“,
  „noch n offen“; `kind`/`action` sind Text, unbekannte Werte brechen nichts) und „Läuft
  automatisch mit“ (das Vorausgewählte zum Abwählen, die Source-Page mit Titel, Summary, Slug und
  Tags, alle Kernaussagen, der Text der Source-Page; zugeklappt). Unten fest „Ohne Wiki“ und
  „Übernehmen & weiter“, danach der nächste Entwurf; die Meldung nennt auch ergänzte Synthesen
  (`extended`). „Neu entwerfen“, „Entwurf verwerfen“, „Text lesen“ und „Original“ stehen im Menü.
  Claudes Text kommt vom Server schon als Baum (`view`), die App parst kein Markdown. Der Stapel
  zeigt das Abzeichen („Ingest bereit“ öffnet die Prüfansicht) oder „Ingest entwerfen“, die
  Leseansicht nur das Abzeichen: Dort entwirft „Ingest entwerfen“ nach dem Lesen (`wiki=1`, Notiz
  mit Volltext), „Nur in den Vault, ohne Wiki“ steht im Menü. Solange ein Entwurf
  entsteht und ein Bildschirm zuschaut, fragt `IngestStore` alle 3 s nach. Ohne Netz meldet jede
  Aktion „Keine Verbindung …“, gepuffert wird nichts. Fixtures: `COCKPIT_FIXTURES=<Ordner> node
  --test test/lesen-ingest-web.test.js` schreibt `lesen-ingest-*.json` (neue Dokument-IDs; die
  Tests erwarten die bisherigen, also nach dem Erzeugen nach Titel zurück abbilden).
- **Einstellungen** (`Cockpit/Native/Einstellungen/SettingsScreen.swift` und Nachbarn): je
  Abschnitt eine Zeile mit dem Stand als farbigem Punkt wie die Navigation im Web; ein Abschnitt
  ist ein Formular mit den Feldern, die `GET /api/einstellungen` beschreibt (Text, Zahl, Liste,
  Auswahl, Geheimnis), Untergruppen aufklappbar. „Speichern“ schickt nur diesen Abschnitt;
  Geheimnisse kommen nie zurück (leer = unverändert, Häkchen „eigenen … löschen“), abgelehnte
  Felder zeigen die Meldung des Servers darunter. Kalender als Liste mit dem Ergebnis der Prüfung,
  Bearbeiten und „Neuer Kalender“ im Blatt (Art, Adresse, Mit Anmeldung, Benutzer, Passwort, Nur
  diese Kalender), Wischen entfernt. Anmeldung mit „Überall abmelden“ (Browser-Sitzungen; der
  Geräte-Token bleibt). **API-Tokens**: Liste, „Widerrufen“ mit Rückfrage (der eigene Token meldet
  die App ab), „Neuer Token“ mit Recht, Klartext nur einmal mit „Kopieren“. **Kurzbefehle**: lädt
  die `.shortcut`-Datei mit dem Geräte-Token und gibt sie ins Teilen-Blatt. **Sicherung**: welche
  Dateien dazugehören, „Sicherung erstellen“ (Passphrase zweimal, die Datei geht ins Teilen-Blatt),
  „Wiederherstellen“ aus einer `.json`-Datei mit „Vorhandenes ersetzen“; danach startet das
  Cockpit neu.
- **Zustand** (`Cockpit/Native/Einstellungen/HealthScreen.swift`): je Dienst Pille, Zusammenfassung,
  Angaben, „Letzter Erfolg“, Fehlerkasten (rot, solange er gilt, sonst grau) und Unterliste;
  „Neu prüfen“ lädt neu, der Server prüft Zunder und Kalender dabei frisch. Meldet ein Dienst einen
  Fehler, zeigt Heute oben „Störung“ (`alert` in `/api/woche`), ein Tipp öffnet den Zustand.
- **Abmelden** (Einstellungen → Diese App, mit Rückfrage): `POST /api/app/abmelden` widerruft den
  Geräte-Token auf dem Server, dann werden Website-Daten früherer Versionen mit Web-Hülle (Cookies,
  Service Worker, Offline-Puffer), die gespeicherten Stände und der Token in der Keychain
  gelöscht. Ohne Netz wird lokal trotzdem gelöscht, und der Login-Bildschirm sagt, dass man den
  Token unter Einstellungen → API-Tokens widerrufen soll.
- **Haptik**: Die Stores melden Auswahl, Erfolg und Fehler (`ToastCenter.signal`), `MainView` gibt
  das passende `sensoryFeedback`.

## Läuft gerade: Player über den Reitern

Beide Player gehören der App, nicht ihrem Blatt (`AppModel.nowPlaying`, `Cockpit/NowPlaying.swift`).
„Unterwegs hören“ oder „Abspielen“ an einer Folge startet ihn und zeigt ihn groß
(`AppModel.showsPlayer`). „Fertig“ oder Wischen schließt nur das Blatt: Es spielt weiter, im
Hintergrund wie bisher (Hintergrundmodus `audio`) und in der App als Zubehör der Tableiste
(`NowPlayingAccessory`, `tabViewBottomAccessory`): Titel, bei Folgen Stelle und Fortschritt,
Abspielen/Pause, Tippen öffnet wieder den großen Player, × beendet. Zieht sich die Tableiste beim
Scrollen zusammen, rückt das Zubehör neben sie. „Beenden“ im großen Player und Abmelden halten
ebenso an. Es läuft immer nur einer: Eine Folge löst das Hören ab und umgekehrt (der alte hält an
und meldet sich beim System ab). Derselbe Wunsch noch einmal (gleiche Folge, gleiches Zeitfenster)
zeigt nur den großen Player, statt neu anzufangen. Tests: `NowPlayingTests`, mit
`AppModel.PlayerFactory.silent` ohne Netz und Ton.

## Player „Unterwegs hören“ (VCP-94)

`speechSynthesis` in der PWA stoppt beim Sperren des Bildschirms, der native Player nicht
(Hintergrundmodus `audio`). Er öffnet sich mit „Unterwegs hören“ im Stapel (oder einem Link auf
`/lesen/hoeren`) und spielt gleich los.

- **Ablauf** wie `src/web/static/lesen-hoeren.js`: Wiedergabeliste aus `GET /api/app/stapel`
  (5/15/30/60 Min., Start mit `zeit` der Seite), je Text `GET /api/app/text`, satzweise ab dem
  ersten Satz mit `start >= anchor`. Texte ohne Sätze und gelöschte (404) überspringt er.
- **Bedienung:** Abspielen/Pause, Satz zurück, nächster Satz, nächster Text, Tempo 0,8–1,8
  (`UserDefaults`, Schlüssel `player.tempo`), Liste mit Restzeit, „Das hier merken“. Pause bricht
  den Satz ab, Weiterhören beginnt ihn neu (auch nach Anruf oder abgezogenem Kopfhörer).
- **Stimme:** Nennt `GET /api/app/stapel` eine `stimme` (ElevenLabs, im Cockpit unter
  Einstellungen → Vorlesen), holt `ServerSpeech` jeden Satz als MP3 von `GET /api/app/audio`
  (`von`/`bis` = Satzgrenzen in UTF-16) und spielt ihn mit `AVAudioPlayer` (`enableRate` für das
  Tempo); den nächsten Satz lädt er schon während des laufenden, das Laden läuft als
  Hintergrund-Task. Lehnt der Server ab oder fehlt das Netz, zeigt der Player den Grund und liest
  bis zum Schließen mit der Gerätestimme weiter. Gerätestimme: beste installierte `de-DE`-Stimme
  (Premium vor Enhanced, ohne Spaß- und eigene Stimme), sonst die Standardstimme. `AVAudioSession` `.playback`/`.spokenAudio`, aktiv ab dem
  ersten Satz; bei Pause bleibt sie aktiv, damit Sperrbildschirm und AirPods bei der App bleiben.
- **Offline:** Je Text in der Liste ein Knopf (Pfeil nach unten) lädt den Text auf das Gerät
  (`OfflineStore`, Application Support/Offline, nicht im Backup), mit Stimme vom Server auch jeden
  Satz als MP3; weil das den ganzen Text auf einmal kostet, fragt die App vorher. Wischen löscht
  die Kopie. `OfflineListenService` fragt erst den Server und nimmt ohne Netz (oder bei 5xx) die
  Kopien: Wiedergabeliste aus den nicht fertigen Kopien, Text samt mitgeführter Lesestelle, Audio
  gespeicherter Sätze immer von der Platte. Ein abgelehnter Token (401) bleibt ein Fehler.
- **Sperrbildschirm:** `MPNowPlayingInfoCenter` mit Titel, Quelle, Dauer und Stelle als Schätzung
  und Tempo. Die Schätzung beginnt bei 15 Zeichen pro Sekunde (Tempo 1) und lernt aus jedem zu Ende
  gesprochenen Satz ab 20 Zeichen nach (`SpeechRate`, `UserDefaults` `player.zeichenProSekunde`). `MPRemoteCommandCenter`: Play, Pause, Umschalten,
  nächster Titel = nächster Text, vorheriger Titel = Satz zurück (einen vorigen Text gibt es nicht),
  `skipBackward`/`skipForward` = Satz zurück/vor, `changePlaybackRate`, `like` und `bookmark` =
  merken. Mit Skip-Befehlen zeigt der Sperrbildschirm Skip-Knöpfe statt Titel-Knöpfen.
  AirPods schicken Play/Pause, Doppeltipp (nächster Titel) und Dreifachtipp (vorheriger Titel);
  `like`/`bookmark` kommen von AirPods nicht, ob Sperrbildschirm oder CarPlay sie anbieten, ist
  auf dem Gerät noch zu prüfen: Jeder empfangene Befehl steht im Log (Subsystem
  `dev.rubeen.cockpit`, Kategorie `player`, „Fernbedienung: …“), am Mac in der Konsole.
- **Fortschritt:** nach jedem Satz `POST /api/app/fortschritt`, Anker = Anfang des nächsten
  Satzes, Fortschritt nie sinkend (der Server nimmt jeden Wert), nach dem letzten Satz 1.
- **Merken:** markiert den laufenden Satz, Anker wie `anchorAt` in `src/lesen/anchor.js`
  (`quote`, je 32 Zeichen `prefix`/`suffix`, `start`), `cid` = UUID. Sätze über 4000 Zeichen
  (`MAX_QUOTE` in `src/lesen/highlights.js`) werden gekürzt. Lehnt der Server ab, zeigt der Player
  „Nicht gemerkt: …“ mit der Meldung des Servers.
- **Ohne Netz:** Fortschritt (nur der letzte Stand je Text) und Markierungen (höchstens 100) kommen
  in einen Puffer in den `UserDefaults` der App Group (`player.pending`) und gehen raus, sobald
  `NWPathMonitor` wieder Netz meldet, beim nächsten Öffnen des Players (vor dem Laden von Liste und Text, damit
  sie den nachgesendeten Stand zeigen), nach dem nächsten Satz und, auch ohne offenen Player, wenn
  die App in den Vordergrund kommt (`AppModel.sendPendingListening`).
  Andere 4xx-Antworten als 401/429 verwirft der Puffer; 401 bleibt liegen und startet den Login.
  Den nächsten Text der Liste lädt der Player vor, während der laufende spielt: Der Wechsel klappt
  so auch gesperrt und ohne Netz (mit Stimme vom Server liest dann die Gerätestimme).
- **Zeichen:** Server und Leseansicht zählen in UTF-16 (JS-Strings). `SpeechText` rechnet deshalb
  über `String.UTF16View`; fällt eine Kontextgrenze mitten in ein Emoji, rückt sie nach innen.

Code in `Cockpit/Player/`: `SpeechText` (Sätze, Anker, Fortschritt), `PlayerMachine`
(Zustandsmaschine: Ereignisse rein, Wirkungen raus), `PendingListening` (Puffer) sind reine
Typen mit Tests in `CockpitTests/PlayerTests.swift`. `SpeechOutput` kapselt `AVSpeechSynthesizer`,
`ListenService` den Server (`APIClient`), `Player` verbindet alles mit dem System.

Im Simulator ohne Anmeldung vorführen (Debug-Build, fester Text statt Server):

```sh
make build
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/Cockpit.app
xcrun simctl launch booted dev.rubeen.cockpit -PlayerDemo
```

Der erste Satz braucht im Simulator einige Sekunden, bis die Sprachausgabe geladen ist.
Nur auf dem Gerät prüfbar: gesperrter Bildschirm, AirPods-Gesten, CarPlay-Audio, Premium-Stimme
(Einstellungen → Bedienungshilfen → Gesprochene Inhalte → Stimmen → Deutsch laden).

## Player für Folgen

`EpisodePlayerView` mit `Cockpit/Player/EpisodePlayer.swift`: lädt die fertige MP3 einmal über
`GET /api/app/folge?id=…` (Geräte-Token) nach `Caches/Folgen/<id>.mp3` und spielt sie mit
`AVPlayer`, danach auch ohne Netz. Sperrbildschirm und Kontrollzentrum zeigen Titel, Art, Länge
und Stelle; Fernbedienung mit Abspielen/Pause, ±15/30 Sekunden, Stelle ziehen und Tempo. Anrufe
unterbrechen und setzen fort, Kopfhörer ab hält an, AirPlay über `AVRoutePickerView`. Die Stelle
je Folge bleibt in den UserDefaults der App Group.

## `CockpitShared` für Share Extension (VCP-93) und Player (VCP-94)

```swift
let config = AppConfiguration()
guard let token = try KeychainStore(accessGroup: config.keychainGroup).token() else {
    // nicht angemeldet: „Bitte in der Cockpit-App anmelden“
}
let api = APIClient(baseURL: config.serverURL, token: token)
let saved = try await api.saveToReadingList(url: link, title: title)  // saved.message anzeigen
```

- `KeychainStore`: `token()`, `save(token:)`, `deleteToken()`; Eintrag `dev.rubeen.cockpit` /
  `device-token`, lesbar nach dem ersten Entsperren, nur auf diesem Gerät.
- `APIClient`: `me()`, `queue(minutes:)`, `text(id:)`, `saveProgress(id:progress:anchor:)`,
  `addHighlight(_:)`, `saveToReadingList(url:title:id:)`, `saveToReadingList(pdfFile:title:id:)`
  (Body als Stream aus der Datei), statisch `redeem(…)`. Fehler kommen als
  `APIError` (`status`, `code`, `message`); `isUnauthorized` heißt neu anmelden.
- Modelle: `Me`, `Queue`/`QueueItem`, `ListenText`, `NewHighlight`, `HighlightResult`,
  `SavedDocument`, `Redemption` (`DeviceToken`).
- `SharedContent.detect(urls:texts:hasPDF:)`: Inhaltserkennung der Share Extension (rein, getestet).
- `PendingShares`: Puffer im App-Group-Container (`init(appGroup:)`), `add`, `all`, `remove`,
  `send`, `flush(using:)`.

Tests (`CockpitTests`): API-Client und Einlösen über einen `URLProtocol`-Mock, Keychain über
`KeychainBackend` gemockt, dazu PKCE (Testvektor aus RFC 7636), Callback-Prüfung,
Navigationsregeln (`RoutingTests`: Links, Reiter, Blatt mit Seiten), Player über den Reitern (`NowPlayingTests`). `ShareTests`: Inhaltserkennung, PDF-Upload (Body, Query, Header)
und Offline-Puffer in einem temporären Verzeichnis.

## Share Extension „Zum Lesestapel“ (VCP-93)

Target `ShareExtension` (`dev.rubeen.cockpit.share`), eingebettet unter `Cockpit.app/PlugIns`.
`ShareViewController` zeigt eine kleine SwiftUI-Ansicht.

- **Aktivierung** (`NSExtensionActivationRule` als Prädikat): Web-Adresse, Text oder PDF-Datei;
  andere Dateien (`public.file-url` ohne PDF) nicht.
- **Erkennung** (`SharedContent.detect`):
  - Eine PDF-Datei (`UTType.pdf`, aus Dateien oder Mail) hat Vorrang.
  - Danach kommt eine http(s)-Adresse.
  - Zuletzt der erste Link in einem Text. Bei „Titel — https://…“ wird der Rest des Textes zum
    Titel.
- **Senden**:
  - Jedes Teilen bekommt eine UUID als `id`. Die Anfrage liegt zuerst in `PendingShares`, beim
    PDF als kopierte Datei (höchstens 20 MB, vorher geprüft).
  - Danach geht sie mit dem Token aus der geteilten Keychain an `POST /lesestapel/speichern`;
    das PDF wird als Datei-Stream hochgeladen.
  - Nach Erfolg wird der Eintrag gelöscht. Die Ansicht zeigt „Im Eingang: <Titel>“ bzw.
    „Schon im Lesestapel“ und schließt sich nach 1,5 s.
- **Fehler**:
  - Alle Fehler zeigen „Erneut versuchen“ mit derselben `id`.
  - Ohne Token: „Bitte zuerst in der Cockpit-App anmelden“. Bei 401: „Anmeldung abgelaufen …“.
  - Ohne Netz und bei 5xx bleibt der Eintrag liegen.
  - Andere Fehler (z. B. ungültige Adresse) verwirft „Schließen“.
- **Nachsenden**: Die App ruft `AppModel.sendPendingShares()` auf, sobald sie aktiv und angemeldet
  ist, also beim Start, im Vordergrund und nach dem Login. Vom Server Abgelehntes wird gelöscht und
  geloggt. Wird die Extension mitten im Upload beendet, sendet die App ebenfalls nach; die `id`
  verhindert Doppeltes.
- **Kein Umschalter „Direkt auf den Stapel“**: Der Server kennt nur `source`
  (`kurzbefehl`/`import`, nur als Herkunft im Eingang angezeigt), aber keinen Status. Geteiltes
  landet immer im Eingang.
- Ohne Signieren (Simulator) fehlen App Group und Keychain-Gruppe. Die Extension zeigt dann
  „Bitte zuerst in der Cockpit-App anmelden“ und puffert im eigenen temporären Verzeichnis.

## Lokal testen

Gegen einen lokalen Server (`PUBLIC_URL=http://localhost:3000`) gibt es keine Universal Links,
dafür fehlt https. Der Server schickt deshalb nur bei `PUBLIC_URL` ohne https (und ohne
`NODE_ENV=production`) auf `cockpit://login`, und nur ein Debug-Build nimmt bei einer http-Server-URL das Schema an
(`.customScheme("cockpit")`, ohne Eintrag in `CFBundleURLTypes`). Ein Release-Build kennt das
Schema nicht.

1. `cp Config/Local.xcconfig.example Config/Local.xcconfig` (Server `http://localhost:3000`).
2. Server lokal mit `PUBLIC_URL=http://localhost:3000` starten.
3. App in Xcode auf einem Simulator starten. Mit Signieren (Team eingetragen) gibt es die
   Keychain-Gruppe; der Simulator-Build aus `make build` hat keine Entitlements, dort scheitert das
   Speichern des Tokens (wird geloggt; die Bildschirme laufen mit dem Token aus der Antwort trotzdem,
   Share Extension und Player nicht).

Nur mit signiertem Build auf dem Gerät (oder einem signierten Simulator-Build) prüfbar: der
Universal-Link-Callback gegen den echten Server (Apple holt die AASA über sein CDN, das dauert nach
dem ersten Deploy etwas), Associated Domains und Keychain-Gruppe. Ohne Signieren bricht das
Login-Blatt mit https-Callback sofort ab, ebenso ohne erreichbare AASA (Server ohne App-Login,
Antwort 404). iOS meldet das wie „Abbrechen“; kommt es in unter einer Sekunde (oder liefert `start()`
`false`), zeigt die App „Anmeldung konnte nicht starten …“ mit „Erneut versuchen“ und loggt
Fehler-Domain, Code und Host (Kategorie `login`).

Ohne Netz zeigt jeder Bildschirm den zuletzt gespeicherten Stand („Offline, Stand von …“);
Schreibendes aus Schnelleingabe und Leseansicht wartet in deren Puffern.

## TestFlight

Lokal, mit API-Key unter `~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8`:

```sh
ASC_KEY_ID=… ASC_ISSUER_ID=… ios/scripts/testflight.sh
```

Das Skript erzeugt das Projekt, archiviert signiert (automatisch, `-allowProvisioningUpdates`)
und lädt hoch. Die Build-Nummer ist ein UTC-Zeitstempel (`JJJJMMTT.HHMM`) und steigt so von
selbst. `EXPORT_DESTINATION=export` signiert nur und legt die `.ipa` unter
`ios/build/testflight/export` ab, ohne Upload.  Weitere
Variablen stehen im Kopf des Skripts.

Auf diesem Mac (Xcode 27) scheitert das automatische Signieren mit dem API-Key an
„Authentication failed … bearer token“, obwohl der Key mit der API funktioniert. Lokal deshalb
mit dem in Xcode angemeldeten Account (Settings → Accounts):

```sh
XCODE_ACCOUNT=1 ios/scripts/testflight.sh
```

Per GitHub: Jeder Push auf `main`, der `ios/` ändert, lädt automatisch zu TestFlight hoch. Sonst den Workflow „iOS TestFlight“ manuell starten oder einen Tag `ios/v…` pushen (z. B. `git tag ios/v1.0-1 && git push origin ios/v1.0-1`). Mit einer Xcode-Beta lädt App Store Connect nichts an, lokal geht dann nur `EXPORT_DESTINATION=export`. Er braucht die Repo-Secrets
`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64` (Inhalt der `.p8`, base64) und `APPLE_TEAM_ID`.

Der frische Mac jedes Laufs hat kein Zertifikat, also legt das automatische Signieren mit dem
API-Key jedes Mal ein neues „Apple Development“-Zertifikat an. Damit Apples Höchstzahl nicht
erreicht wird, widerruft `ios/scripts/certificates-cleanup.js` vor und nach dem Archivieren die
Entwicklungszertifikate „Created via API“; die eigenen aus Xcode und das Distributionszertifikat
bleiben. Nur auflisten: `DRY_RUN=1 node ios/scripts/certificates-cleanup.js`.

### An Testgruppen verteilen

Nach dem Upload verteilt der Job `distribute` den Build an die Gruppen aus der Repo-Variable
`TESTFLIGHT_GROUPS` (Settings → Secrets and variables → Actions → Variables, kommagetrennt, z. B.
`Extern`). Ohne die Variable bleibt es beim Upload. Der Job wartet, bis App Store Connect den
Build verarbeitet hat, setzt „Was testen“ aus den Commit-Betreffs seit dem letzten Push, hängt
den Build an die Gruppen und reicht ihn zur Beta-Prüfung ein, sobald eine externe Gruppe dabei
ist. Lokal: `BUILD_NUMBER=… TESTFLIGHT_GROUPS=Extern ios/scripts/testflight-distribute.js`.

Einmal von Hand in App Store Connect (TestFlight):

- Die Gruppe anlegen; der Name muss genau zu `TESTFLIGHT_GROUPS` passen.
- „Testinformationen“ ausfüllen: Beschreibung, Feedback-E-Mail und die Angaben zur Beta-Prüfung
  (Kontakt, Demo-Zugang). Ohne sie lehnt Apple das Einreichen ab.
- Der API-Key braucht die Rolle „App Manager“ oder „Admin“; mit „Developer“ darf er hochladen,
  aber keine Gruppen und keine Beta-Prüfung verwalten.

Den ersten Build einer Version prüft Apple (meist unter einem Tag), weitere Builds derselben
`MARKETING_VERSION` gibt Apple meist sofort frei.

## Wohin mit neuem Code

| Ordner | Inhalt |
| --- | --- |
| `Cockpit/` | App-Target: SwiftUI, Login, Player (VCP-94, `Cockpit/Player/`), native Bildschirme (`Cockpit/Native/`, je Bereich ein Ordner: `Lesen/`, `Notiz/`, `Suche/`, `Feeds/`, `Einstellungen/`) |
| `Shared/` | Lokales Swift Package `CockpitShared`: Konfiguration, Keychain, API-Client. Alles, was App und Extension teilen |
| `CockpitTests/` | Unit-Tests (laufen in der App als Host) |
| `ShareExtension/` | Share Extension „Zum Lesestapel“ (VCP-93) |

Neue Dateien in diesen Ordnern nimmt `make project` automatisch auf. `Cockpit/Info.plist` und
`Cockpit/Cockpit.entitlements` schreibt xcodegen bei jedem Lauf neu: Änderungen gehören unter
`info.properties` bzw. `entitlements.properties` in `project.yml`, nicht direkt in die Dateien. Ein neues Target kommt als
Eintrag unter `targets:` in `project.yml`; Muster für eine Extension ist `ShareExtension` (eigene
Info.plist mit den `Cockpit*`- und Versions-Schlüsseln, Entitlements, in der App unter
`dependencies: - target: …` eingebettet).

App Group `group.dev.rubeen.cockpit` und Keychain-Gruppe
`$(AppIdentifierPrefix)dev.rubeen.cockpit.shared` sind in den Entitlements der App eingetragen.
`AppConfiguration` liefert beide Namen. Ohne Signieren (Simulator-CI) fehlt das Team-Präfix,
und Keychain-Zugriffe mit Zugriffsgruppe scheitern. Keychain-Code daher nicht in den CI-Tests
gegen die echte Keychain prüfen.

## Zählung für die Probewoche

Das Menü auf „Heute“ zeigt, an wie vielen der letzten sieben Tage die App offen war und ein Tag oder eine Woche auf
diesem Gerät geplant wurde (`UsageDays`). Die Zahlen bleiben auf dem Gerät. Das Widget zählt nicht mit.

## Widget und Aufnahmeknopf

> Noch nicht in der ausgelieferten App: Das automatische Anlegen der App-ID scheitert mit dem API-Key
> („Authentication failed“). Einmalig im
> Developer-Portal unter „Identifiers“ `dev.rubeen.cockpit.widgets` anlegen, „App Groups“ einschalten und
> `group.dev.rubeen.cockpit` zuordnen. Dann in `project.yml` die Abhängigkeit `Widgets` wieder einschalten.

`Widgets/` (`dev.rubeen.cockpit.widgets`, nur iPhone und iPad) zeigt Wochenziel, erste Aufgabe und
nächsten Termin auf Start- und Sperrbildschirm, ohne Netz den letzten Stand mit Uhrzeit. „Sprechen“
gibt es im mittleren Widget und als Steuerung fürs Kontrollzentrum. Die Aufnahme startet nur über
`SpeakIntent`, nie über einen Link: Den könnte jede Webseite aufrufen.
