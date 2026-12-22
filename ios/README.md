# Cockpit für iOS

Native Hülle ums Cockpit (Epic VCP-89). Das Xcode-Projekt entsteht aus `project.yml` mit
[xcodegen](https://github.com/yonaskolb/XcodeGen) und wird nicht eingecheckt.

## Bauen und testen

```sh
brew install xcodegen
cd ios
make project   # erzeugt Cockpit.xcodeproj
make build     # Simulator-Build ohne Signieren
make test      # Unit-Tests auf dem neuesten verfügbaren iPhone-Simulator (die App braucht iOS 26.1)
make mac       # macOS-App (Mac Catalyst) ohne Signieren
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
  die Reiter **Heute · Sichten · Lesen · Weiter** und die **Suche** als eigener Reiter rechts in der
  Tableiste, alle nativ; es gibt keinen WKWebView mehr. Die App
  beginnt mit dem Blatt, die Woche liegt auf dessen Stapel (`AppModel.todayPath`). Mindest-iOS ist 26.1:
  Tableiste, Leisten und Knöpfe sind Liquid Glass, die Tableiste zieht sich beim Scrollen zusammen
  (`tabBarMinimizeBehavior`). Jeder Lese-Reiter hat seinen eigenen Stapel (`inboxPath`,
  `libraryPath`, `weiterPath`; `AppModel.readingPath` ist der des sichtbaren Reiters). Die
  Bildschirme nehmen die Stores aus `CockpitShared` (`CockpitSession`: API mit dem Geräte-Token,
  Zwischenspeicher, Meldungen); 401 von der API startet den nativen Login und kehrt danach zum
  Reiter zurück. Links aus nativen Inhalten (Notiz, Leseansicht, `redirect` einer Aktion) gehen
  über `NavigationDecision` (`Cockpit/Native/Links.swift`): `/` wechselt zu Heute, `/planen` in die Woche,
  `/rueckblick` legt den Rückblick auf deren Stapel, Seiten des Lesens wählen Reiter bzw. Bereich
  (`AppModel.show(_:)`); Notiz, Graph, ganzer Vault, Suche aus einem Link, Zustand und die
  **Einstellungen** kommen als Blatt mit eigenem Stapel (`AppModel.pageSheet`, Links darin legen
  die nächste Seite obendrauf, ein Abschnitt der Einstellungen liegt auf ihrer Übersicht).
  „Hinzufügen“ (+) und die Einstellungen (Zahnrad) stehen oben rechts auf jeder Wurzel.
  Fremde Hosts öffnen sich im `SFSafariViewController`, `mailto:` und `obsidian://` im System.
- **Bausteine** (`Cockpit/Native/Glass.swift`, `Theme.swift`): Der Inhalt bleibt Papier in den
  Farben aus cockpit.css; alles, was darüber schwebt, ist Glas (`GlassIconButtonStyle`,
  `GlassCapsuleButtonStyle`, `glassPanel()`, Chips und stille Knöpfe in `LesenComponents.swift`,
  Meldungen). Dazu `ProgressRing`, `SourceMonogram` (Kürzel einer Quelle, Farbe aus dem Namen) und
  die Federn in `Motion`. Mit „Bewegung reduzieren“ wird nur übergeblendet.
- **Sichten** (`Cockpit/Native/Lesen/EingangScreen.swift`, `EingangCard.swift`, `InboxStore`): der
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
  Im Simulator gegen einen lokalen Server: `-DeviceToken vct_… -DictationDemo "Text"` (Debug-Build).
- **Woche** (`Cockpit/Native/WeekScreen.swift` und Nachbarn), nicht neu gestaltet: zeigt sofort den gespeicherten
  Stand („Stand von …“), Abhaken ändert die Zeile vor der Antwort des Servers, Menü ⋯ als Blatt,
  Schnelleingabe unten mit Vorschau und Puffer ohne Netz, Meldungen mit „Rückgängig“ und Haptik;
  oben rechts führen das Balken-Symbol zum Rückblick der gezeigten Woche und das Zahnrad zu den Einstellungen.
  Farben aus den Tokens von cockpit.css (`Theme.swift`, hell und dunkel).
- **Rückblick** (`Cockpit/Native/ReviewScreen.swift`, auf dem Stapel der Woche): Kennzahlen, je Lebensbereich die Balken
  erledigt/geplant und Flammen-Zeit (wachsen beim Erscheinen herein), offen Gebliebenes zum
  Aufklappen, Flammen; „Markierungen dieser Woche wiedersehen“ öffnet den Reiter Lesen. Gespeicherter
  Stand und Blättern wie in der Woche (`WeekPaging.swift`).
- **Woche planen** (`Cockpit/Native/PlanScreen.swift`, `PlanSections.swift`), aus der Woche
  geschoben: Suche mit Bereich, „Holen“ als Phönix-Schritt oder an einem Tag, „Als Flamme“,
  Vorschläge aus den Bereichen, „Flamme einplanen“ und „In KW n“. „Holen“ und „Aus der Woche“ zeigen
  das Ergebnis sofort (`PlanStore.pending`), danach lädt die Seite neu.
- **Reiter „Lesen“** (`Cockpit/Native/Lesen/LesenScreen.swift`, `LesenSectionBar`): der Stapel und,
  über Glas-Chips darüber, Folgen, Markiert, Wiedersehen, Ingest (mit der Zahl bereiter Entwürfe,
  nur wenn der Server ihn kennt), Wissen und Feeds (`LesenSection.library`,
  `AppModel.readingSection`). Eingang und Weiter sind eigene Reiter; `/lesen` führt zu „Weiter“,
  dessen Reiter die Zahl bereiter Entwürfe als Abzeichen trägt.
- **Leseansicht** (`ReaderScreen.swift`, `ReaderScreenPanels.swift`, `ReaderScreenText.swift`): Der
  Text läuft bis unter die Leisten, die Tableiste ist dort weg. Oben schweben nur Zurück und das
  Menü, unten eine Glas-Leiste (`ReaderControlBar`): Markierungen mit Zahl, Fortschritt als Ring
  mit „noch n min“ (antippen springt zur gespeicherten Lesestelle), Darstellung (Schriftgröße,
  ohne Serifen, System · Hell · Nacht nur für die Leseansicht). Mit einer Auswahl wird sie zur
  Auswahl-Leiste, am Ende des Texts zu „Gelesen“ mit „Fertig, weg“ und „Ingest entwerfen“; danach zeigt die Leiste
  „Wiki“ den Stand, und der fertige Entwurf öffnet sich in der Prüfansicht.
- **Weiter** (`Cockpit/Native/Lesen/WeiterScreen.swift`, `WeiterStore`, `GET /api/lesen/weiter`), ein eigener Reiter:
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
  Fehler, zeigt der Kopf der Woche den roten Hinweis „Störung“ (`alert` in `/api/woche`), ein Tipp
  öffnet den Zustand.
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

## macOS-App (Mac Catalyst)

Dieselbe App läuft als macOS-App über Mac Catalyst („an iPad angepasst“), ab macOS 14.4 (wie
iOS 17.4 für den Login mit https-Callback). Dafür unterstützt das Target auch das iPad
(`TARGETED_DEVICE_FAMILY` `1,2`, Catalyst setzt die iPad-Familie voraus). Die Bundle-ID ist auf
dem Mac dieselbe (`DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER: NO`): eine App in App Store
Connect, und die `apple-app-site-association` des Servers gilt unverändert, der Server braucht
nichts Neues.

- **Entitlements:** Auf dem Mac gelten `Cockpit/Cockpit-macOS.entitlements` und
  `ShareExtension/ShareExtension-macOS.entitlements` (`CODE_SIGN_ENTITLEMENTS[sdk=macosx*]`, für
  die App über `COCKPIT_MAC_ENTITLEMENTS`): wie auf iOS, dazu App Sandbox, Netzwerk und
  Dateiauswahl. Der Direktvertrieb nimmt `Cockpit/Cockpit-macOS-direct.entitlements` (ohne
  Sandbox, siehe unten). Diese Dateien pflegt xcodegen nicht; ändern sich App Group,
  Keychain-Gruppe oder Domains, auch dort nachtragen.
- **Unterschiede im Code** (`#if targetEnvironment(macCatalyst)`): Links nach außen öffnen im
  Standardbrowser statt im `SFSafariViewController` (`ExternalLink.present`), der Gerätename des
  Tokens heißt „Mac · Mac15,3 · …“ (`hw.model`), das Fenster ist mindestens 420 × 640 groß
  (`MacWindow`). Haptik (`sensoryFeedback`) bleibt auf dem Mac stumm.
- **Ein Fenster:** `UIApplicationSupportsMultipleScenes` ist `false`, weil `AppModel` für die ganze
  App gilt.
- **Teilen:** Die Share Extension „Zum Lesestapel“ steht auf dem Mac im Teilen-Menü (Safari,
  Vorschau usw.).
- **CI:** `ios-test` baut nach den Tests auch `make mac`. Für TestFlight siehe unten
  (`PLATFORM=mac`, Repo-Variable `TESTFLIGHT_MAC`).
- **Vertrieb:** über TestFlight (App Store Connect) oder direkt als DMG von GitHub mit
  Selbst-Update (nächster Abschnitt). Beide haben dieselbe Bundle-ID; auf einem Mac nur einen
  der beiden Wege nutzen.

## macOS-App direkt: DMG und Selbst-Update

Ohne App Store: Jeder Push auf `main`, der die App ändert (`ios/` ohne Markdown), gibt eine neue
Version (Workflow „macOS-Release“, `.github/workflows/mac-release.yml`) im Release
[`macos-0.0.0`](https://github.com/rubenvitt/vault-cockpit/releases/tag/macos-0.0.0) mit

- `Cockpit.dmg` zum Installieren: öffnen, Cockpit in „Programme“ ziehen. Fester Link auf die
  neueste: <https://github.com/rubenvitt/vault-cockpit/releases/download/macos-0.0.0/Cockpit.dmg>,
- `Cockpit-mac-X.Y.Z.zip` für das Update in der App.

**Ein mitlaufendes Release** statt eines Releases je Version: Jede neue Version ersetzt Dateien,
Titel („Cockpit für macOS X.Y.Z“) und Notizen, in dieser Reihenfolge: neues Archiv hochladen,
Titel ändern, dann erst das alte Archiv löschen. Bricht ein Lauf dazwischen ab, passen Titel und
Archiv trotzdem zusammen; die Versionen selbst stehen als Git-Tags
`mac/vX.Y.Z` (ohne Release). Grund ist BRAT, das das Obsidian-Plugin aus den Releases desselben
Repos holt: Es liest die Version aus jedem Release-Tag (`semver.coerce`) und nimmt die höchste,
ein Release `mac/v1.0.0` schlüge also das Plugin-Release `0.1.0` (und BRAT fände dort kein
`manifest.json`). Der Tag `macos-0.0.0` ergibt bei BRAT die Version 0.0.0 und liegt damit hinter
jeder Plugin-Version; als Vorabversion nimmt BRAT ihn ohne Beta-Modus gar nicht. Ein Tag ganz ohne
Ziffern (`macos`) reicht nicht: BRAT 2.0.x sortiert ihn dann nach Datum und nähme das neuere
Mac-Release. Ältere DMGs
gibt es dadurch nicht mehr zum Download.

**Version** wie bei semantic-release aus den Conventional Commits seit dem letzten Tag `mac/v…`,
nur Commits unter `ios/` (`ios/scripts/mac-release.js`, Tests in `test/mac-release.test.js`):
`feat` → Minor, `!` oder `BREAKING CHANGE:` → Major, alles andere → Patch. Ein Push nur auf den
Server gibt kein Release. Die erste Version ist `1.0.0`. Manuell gestartet (Actions →
„macOS-Release“ → Run workflow, nur von `main`) gibt es auch ohne neue Commits ein Patch-Release. Der Tag
`mac/vX.Y.Z` entsteht nach dem Bauen, aber vor dem Veröffentlichen, so hängt jede Version an
genau einem Commit. Scheitert der Build, gibt es keinen Tag, und der nächste Lauf nimmt dieselbe
Version. Scheitert erst das Veröffentlichen, setzt „Re-run failed jobs“ es mit demselben Commit
fort. Die Release-Notizen sind die
Commit-Betreffe ohne Präfix, nach „Neu“, „Behoben“ und „Sonst“ gruppiert.

**Bauen** (`ios/scripts/mac-direct.sh`, lokal mit `VERSION=1.2.3 ASC_KEY_ID=… ASC_ISSUER_ID=…`):
archiviert mit `MARKETING_VERSION=X.Y.Z`, Hardened Runtime, ohne Sandbox
(`COCKPIT_MAC_ENTITLEMENTS`) und mit `COCKPIT_SELF_UPDATE=YES`. Danach exportiert es mit Developer
ID (`method developer-id`, automatisch signiert), notarisiert mit dem API-Key (`notarytool`),
heftet das Ticket an App und DMG (`stapler`) und prüft mit `spctl`. Ergebnis unter
`ios/build/mac-direct/`.

**Update in der App** (`Cockpit/MacUpdater.swift`, nur Mac Catalyst und nur mit
`CockpitSelfUpdate = YES`; TestFlight und App Store bleiben unberührt): Kurz nach dem Start und
dann alle 6 Stunden liest die App das Release `macos-0.0.0` (öffentlich, kein Token) und vergleicht die
Version im Titel mit der eigenen (`MacUpdateFeed` in `CockpitShared`). Ist sie neuer, zeigt sie die Notizen mit „Jetzt aktualisieren“, „Auf GitHub ansehen“ und „Später“.
„Später“ gilt bis zum nächsten Start. Von Hand: Menü „Cockpit“ → „Nach Updates suchen …“ oder
Einstellungen → „Diese App“.

Beim Aktualisieren lädt die App `Cockpit-mac-X.Y.Z.zip` (Version aus dem Titel) und prüft vor dem Einspielen:

1. den SHA-256 aus GitHub,
2. Bundle-ID und Version,
3. die Signatur gegen das eigene Team (`codesign -R`, Team aus der Keychain-Gruppe),
4. Gatekeeper (`spctl`, also Developer ID und notarisiert).

Danach startet sie ein kleines Skript in eigener Sitzung (`posix_spawn`, unter Catalyst gibt es
kein `Process`) und beendet sich. Das Skript tauscht das Bundle aus und öffnet die neue App;
klappt der Tausch nicht, legt es die alte zurück. Das geht nur aus einem beschreibbaren Ordner.
Läuft Cockpit von der DMG oder aus „Downloads“ (App Translocation), bietet der Dialog die DMG
zum Herunterladen an. Sparkle kommt nicht in Frage, weil es AppKit braucht und unter Mac Catalyst
nicht läuft. Ohne Sandbox kann die App sich selbst ersetzen; die Share Extension behält ihre
Sandbox.

Einmal einrichten:

- Repo-Secrets wie für TestFlight (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8_BASE64`,
  `APPLE_TEAM_ID`). Für Developer ID und das Notarisieren braucht der API-Key die Rolle „Admin“.
- Zertifikat „Developer ID Application“: Ohne weiteres signiert der Export mit dem von Apple
  verwalteten Zertifikat (Cloud-Signing; legt der Account Holder bzw. ein Admin mit Zugriff auf
  Cloud-verwaltete Zertifikate an). Scheitert das, das Zertifikat im Developer-Portal anlegen,
  als `.p12` exportieren und als `DEVELOPER_ID_P12_BASE64` (base64) und
  `DEVELOPER_ID_P12_PASSWORD` hinterlegen. Dann signiert der Export manuell: Mit dem API-Key
  sucht das automatische Signieren nur das Cloud-Zertifikat. `scripts/developer-id-profiles.js`
  holt deshalb die Developer-ID-Profile für App und Share Extension (oder legt sie an). Das
  Skript signiert dann auch die DMG.
- Die App-ID `dev.rubeen.cockpit` hat App Groups, Associated Domains und Keychain Sharing
  schon; die Profile übernehmen diese Fähigkeiten.

## TestFlight

Lokal, mit API-Key unter `~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8`:

```sh
ASC_KEY_ID=… ASC_ISSUER_ID=… ios/scripts/testflight.sh
```

Das Skript erzeugt das Projekt, archiviert signiert (automatisch, `-allowProvisioningUpdates`)
und lädt hoch. Die Build-Nummer ist ein UTC-Zeitstempel (`JJJJMMTT.HHMM`) und steigt so von
selbst. `EXPORT_DESTINATION=export` signiert nur und legt die `.ipa` unter
`ios/build/testflight/export` ab, ohne Upload. `PLATFORM=mac` archiviert die macOS-App (Mac
Catalyst) und lädt sie als `.pkg` hoch (Export unter `ios/build/testflight-mac/export`). Weitere
Variablen stehen im Kopf des Skripts.

Für die macOS-App braucht die App in App Store Connect einmalig die Plattform macOS (App →
„Plattform hinzufügen“ → macOS, gleiche Version wie iOS). Danach im Repo die Variable
`TESTFLIGHT_MAC=true` setzen: Der Workflow lädt dann bei jedem Lauf nach dem iOS-Build dieselbe
Nummer als macOS-Build hoch und verteilt ihn an dieselben Gruppen (`PLATFORM=MAC_OS` in
`testflight-distribute.js`). Scheitert nur der Mac-Upload, geht der iOS-Build trotzdem raus; der
Schritt ist dann im Lauf rot markiert. Auf dem Mac kommt der Build über die TestFlight-App.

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

## Widget und Aufnahmeknopf

`Widgets/` (`dev.rubeen.cockpit.widgets`, nur iPhone und iPad) zeigt Wochenziel, erste Aufgabe und
nächsten Termin auf Start- und Sperrbildschirm, ohne Netz den letzten Stand mit Uhrzeit. „Sprechen“
gibt es im mittleren Widget und als Steuerung fürs Kontrollzentrum. Die Aufnahme startet nur über
`SpeakIntent`, nie über einen Link: Den könnte jede Webseite aufrufen.
