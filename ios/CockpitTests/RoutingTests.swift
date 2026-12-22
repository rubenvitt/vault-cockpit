@testable import Cockpit
import CockpitShared
import XCTest

/// Links aus nativen Bildschirmen (`NavigationDecision`, `AppModel.open(path:)`): jede Seite des
/// Cockpits hat einen nativen Bildschirm, es gibt keinen WKWebView mehr.
final class RoutingTests: XCTestCase {
    private let server = URL(string: "https://vault.test")!

    private func decide(_ url: String) -> NavigationDecision {
        NavigationDecision.decide(URL(string: url)!, server: server)
    }

    @MainActor
    private func app() -> AppModel {
        let model = AppModel(config: AppConfiguration(info: ["CockpitServerURL": "https://vault.test"]))
        // `/lesen/hoeren` startet den Player; hier ohne Netz und Ton.
        model.players = .silent
        return model
    }

    func testOwnPagesOpenNatively() {
        XCTAssertEqual(decide("https://vault.test/lesen/feeds"), .page(.feeds))
        XCTAssertEqual(decide("https://vault.test/wissen?q=lesen"), .page(.wissen(WissenQuery(q: "lesen"))))
        XCTAssertEqual(decide("https://vault.test/einstellungen"), .page(.settings(section: nil)))
        XCTAssertEqual(decide("https://vault.test/einstellungen#tokens"), .page(.settings(section: "tokens")))
        XCTAssertEqual(decide("https://vault.test/zustand"), .page(.health))
        XCTAssertEqual(decide("https://vault.test/notiz?pfad=inbox%2Fa.md#h-idee"), .page(.note(path: "inbox/a.md", anchor: "h-idee")))
        XCTAssertEqual(decide("https://vault.test/graph?pfad=a.md"), .page(.graph(path: "a.md")))
        XCTAssertEqual(decide("https://vault.test/graph?q=Hund"), .page(.search("Hund")))
        XCTAssertEqual(decide("https://VAULT.test/zustand"), .page(.health), "Host ohne Groß und klein")
        // Ohne nativen Bildschirm: im SFSafariViewController.
        XCTAssertEqual(decide("https://vault.test/static/app.css"), .browser(URL(string: "https://vault.test/static/app.css")!))
        XCTAssertEqual(decide("https://vault.test/notiz"), .browser(URL(string: "https://vault.test/notiz")!), "Notiz ohne Pfad")
    }

    func testForeignHostsLeaveTheApp() {
        XCTAssertEqual(decide("https://blatt.test/a"), .external(URL(string: "https://blatt.test/a")!))
        XCTAssertEqual(decide("https://vault.test.evil/zustand"), .external(URL(string: "https://vault.test.evil/zustand")!))
        XCTAssertEqual(decide("mailto:ich@example.org"), .system(URL(string: "mailto:ich@example.org")!))
        XCTAssertEqual(decide("obsidian://open?vault=V&file=a"), .system(URL(string: "obsidian://open?vault=V&file=a")!))
        let local = URL(string: "http://localhost:3000")!
        XCTAssertEqual(NavigationDecision.decide(URL(string: "http://localhost:3000/zustand")!, server: local), .page(.health))
        XCTAssertEqual(NavigationDecision.decide(URL(string: "http://localhost:8080/")!, server: local), .external(URL(string: "http://localhost:8080/")!))
    }

    func testNativePagesSwitchTabs() {
        XCTAssertEqual(decide("https://vault.test/"), .native(.week(nil)))
        XCTAssertEqual(decide("https://vault.test"), .native(.week(nil)))
        XCTAssertEqual(decide("https://vault.test/?woche=2026-W42"), .native(.week("2026-W42")))
        XCTAssertEqual(decide("https://vault.test/rueckblick?woche=2026-W41"), .native(.review("2026-W41")))
        XCTAssertEqual(decide("https://vault.test/planen?woche=2026-W42&aus=t1#flamme"), .native(.plan("2026-W42", PlanQuery(from: "t1"))))
    }

    func testReadingPagesOpenNatively() {
        XCTAssertEqual(decide("https://vault.test/lesen/eingang"), .reading(.inbox(group: nil)))
        XCTAssertEqual(decide("https://vault.test/lesen/eingang?gruppe=ohne"), .reading(.inbox(group: "ohne")))
        XCTAssertEqual(decide("https://vault.test/lesen/stapel?zeit=15"), .reading(.stack(StackQuery(zeit: 15))))
        XCTAssertEqual(decide("https://vault.test/lesen/stapel?sort=kurz&gruppe=g1"), .reading(.stack(StackQuery(sort: "kurz", group: "g1"))))
        XCTAssertEqual(decide("https://vault.test/lesen/doc?id=d1#weiter"), .reading(.reader(id: "d1", highlight: nil, resume: true)))
        XCTAssertEqual(decide("https://vault.test/lesen/doc?id=d1#h-m7"), .reading(.reader(id: "d1", highlight: "m7", resume: false)))
        XCTAssertEqual(decide("https://vault.test/lesen/markiert?quelle=Blatt"), .reading(.highlights(HighlightQuery(site: "Blatt"))))
        XCTAssertEqual(decide("https://vault.test/lesen/wiedersehen?woche=2026-W43"), .reading(.review(week: "2026-W43")))
        XCTAssertEqual(decide("https://vault.test/lesen/folgen"), .reading(.episodes))
        XCTAssertEqual(decide("https://vault.test/lesen/folgen/neu?zeit=15"), .reading(.newEpisode(zeit: 15)))
        XCTAssertEqual(decide("https://vault.test/lesen/hinzufuegen"), .reading(.add))
        XCTAssertEqual(decide("https://vault.test/lesen/hoeren?zeit=30"), .reading(.listen(zeit: 30)))
        XCTAssertEqual(decide("https://vault.test/lesen/ingest"), .reading(.ingest))
        XCTAssertEqual(decide("https://vault.test/lesen/weiter"), .reading(.weiter))
        XCTAssertEqual(decide("https://vault.test/lesen"), .reading(.weiter))
        XCTAssertEqual(decide("https://vault.test/lesen/ingest/doc?id=d1"), .reading(.ingestReview(id: "d1")))
        XCTAssertEqual(decide("https://blatt.test/lesen/stapel"), .external(URL(string: "https://blatt.test/lesen/stapel")!))
    }

    func testPaths() {
        XCTAssertEqual(NavigationDecision.decide(path: "/notiz?pfad=00-inbox%2FIdee.md", server: server), .page(.note(path: "00-inbox/Idee.md", anchor: nil)))
        XCTAssertEqual(NavigationDecision.decide(path: "/planen?woche=2026-W42", server: server), .native(.plan("2026-W42", PlanQuery())))
        XCTAssertEqual(NavigationDecision.decide(path: "/static/x", server: server), .browser(URL(string: "https://vault.test/static/x")!))
        XCTAssertNil(NavigationDecision.decide(path: "//evil.test/notiz", server: server), "nur eigene Pfade")
        XCTAssertNil(NavigationDecision.decide(path: "https://evil.test/", server: server))
    }

    // async wie in den Shared-Tests: @MainActor-Tests nie synchron, sonst baut die unter Linux
    // erzeugte Testliste nicht (VCP-142).
    @MainActor
    func testReadingLinksSwitchToTheReadingTab() async {
        let model = app()
        XCTAssertEqual(model.tab, .today, "die App beginnt mit dem Blatt")
        model.open(path: "/lesen/stapel?zeit=15")
        XCTAssertEqual(model.tab, .reading)
        XCTAssertEqual(model.readingSection, .stapel)
        XCTAssertEqual(model.readingPath, [])

        model.open(path: "/lesen/doc?id=d1#weiter")
        XCTAssertEqual(model.readingPath, [.reader(id: "d1", highlight: nil, resume: true)])
        XCTAssertEqual(model.libraryPath, model.readingPath, "der Stapel des Reiters „Lesen“")
        model.open(path: "/lesen/doc?id=d2")
        XCTAssertEqual(model.readingPath.count, 2, "aus dem Lesen heraus obendrauf")
        model.open(path: "/lesen/doc?id=d2")
        XCTAssertEqual(model.readingPath.count, 2, "derselbe Text nicht zweimal")

        model.openReading(path: "/lesen/wiedersehen?woche=2026-W43")
        XCTAssertEqual(model.readingSection, .wiedersehen)
        XCTAssertEqual(model.reviewWeek, "2026-W43")
        XCTAssertEqual(model.readingPath, [], "Bereich wechseln schließt die Leseansicht")

        model.tab = .today
        model.open(path: "/lesen/doc?id=d3#h-m1")
        XCTAssertEqual(model.tab, .reading)
        XCTAssertEqual(model.readingPath, [.reader(id: "d3", highlight: "m1", resume: false)], "aus einem anderen Reiter frisch")

        model.open(path: "/lesen/hoeren?zeit=30")
        XCTAssertEqual(model.listening?.minutes, 30)
        XCTAssertEqual(model.tab, .reading, "der Player lässt den Reiter stehen")
        model.open(path: "/lesen/hinzufuegen")
        XCTAssertTrue(model.showsAdd)
        model.open(path: "/lesen/feeds")
        XCTAssertEqual(model.readingSection, .feeds, "Feeds als Bereich des Lesens")
        XCTAssertNil(model.pageSheet)
        model.open(path: "/wissen?q=Lesen&lesen=1")
        XCTAssertEqual(model.readingSection, .wissen)
        XCTAssertEqual(model.wissenQuery, WissenQuery(q: "Lesen", lesen: true))
        model.open(path: "/lesen/folgen/neu?zeit=15")
        XCTAssertEqual(model.newEpisodeZeit, 15)
        XCTAssertEqual(model.readingPath.last, .newEpisode(zeit: 15))
        model.open(path: "/lesen/markiert?thema=Technik")
        XCTAssertEqual(model.readingSection, .markiert)
        XCTAssertEqual(model.highlightQuery, HighlightQuery(topic: "Technik"))
        model.open(path: "/lesen/ingest")
        XCTAssertEqual(model.readingSection, .ingest)
        XCTAssertEqual(model.readingPath, [])
        model.open(path: "/lesen/ingest/doc?id=d4")
        XCTAssertEqual(model.readingPath, [.ingestReview(id: "d4")], "Prüfansicht auf den Stapel des Lesens")
    }

    @MainActor
    func testInboxAndWeiterAreTabsWithTheirOwnStack() async {
        let model = app()
        model.tab = .inbox
        model.open(path: "/lesen/doc?id=d1")
        XCTAssertEqual(model.tab, .inbox, "aus dem Sichten heraus auf dessen Stapel")
        XCTAssertEqual(model.inboxPath, [.reader(id: "d1", highlight: nil, resume: false)])
        XCTAssertEqual(model.libraryPath, [])

        model.open(path: "/lesen")
        XCTAssertEqual(model.tab, .weiter, "/lesen führt zu „Weiter“")
        XCTAssertEqual(model.readingPath, [])
        model.open(path: "/lesen/doc?id=d2")
        XCTAssertEqual(model.weiterPath, [.reader(id: "d2", highlight: nil, resume: false)])
        XCTAssertEqual(model.inboxPath.count, 1, "jeder Reiter behält seinen Stapel")

        model.open(path: "/lesen/eingang?gruppe=ohne")
        XCTAssertEqual(model.tab, .inbox)
        XCTAssertEqual(model.inboxPath, [], "der Link zeigt den Eingang selbst")

        model.show(.stapel)
        XCTAssertEqual(model.tab, .reading)
        XCTAssertEqual(model.readingSection, .stapel)
        model.tab = .search
        model.open(path: "/lesen/hinzufuegen")
        XCTAssertEqual(model.tab, .inbox, "Gespeichertes landet im Eingang")
        XCTAssertTrue(model.showsAdd)
    }

    @MainActor
    func testPagesOpenAsSheetWithOwnStack() async {
        let model = app()
        model.open(path: "/notiz?pfad=inbox%2Fa.md")
        XCTAssertEqual(model.pageSheet?.root, .note(path: "inbox/a.md", anchor: nil))
        XCTAssertEqual(model.pageSheetPath, [])
        model.open(path: "/graph?pfad=b.md")
        XCTAssertEqual(model.pageSheetPath, [.graph(path: "b.md")], "im offenen Blatt obendrauf")
        model.open(path: "/graph?pfad=b.md")
        XCTAssertEqual(model.pageSheetPath.count, 1, "dieselbe Seite nicht zweimal")
        model.open(path: "/zustand")
        XCTAssertEqual(model.pageSheetPath.last, .health)

        model.open(path: "/")
        XCTAssertNil(model.pageSheet, "ein Reiter schließt das Blatt")
        XCTAssertEqual(model.pageSheetPath, [])
        XCTAssertEqual(model.tab, .today)

        model.open(path: "/rueckblick?woche=2026-W41")
        XCTAssertEqual(model.tab, .today)
        XCTAssertEqual(model.todayPath, [.week, .review], "der Rückblick liegt auf dem Stapel der Woche")
        model.openReviewOfShownWeek()
        XCTAssertEqual(model.todayPath, [.week, .review], "nicht zweimal")
        model.open(path: "/")
        XCTAssertEqual(model.todayPath, [])

        model.open(page: .health)
        XCTAssertEqual(model.pageSheet?.root, .health, "Störung aus der Woche: Zustand als Blatt")
        model.closePageSheet()
        XCTAssertNil(model.pageSheet)

        model.open(page: .search(""))
        XCTAssertEqual(model.pageSheet?.root, .search(""), "Suche aus einem Link als Blatt")
        XCTAssertEqual(model.tab, .today)
    }

    @MainActor
    func testSettingsLinks() async {
        let model = app()
        model.open(path: "/einstellungen#tokens")
        XCTAssertEqual(model.tab, .today, "die Einstellungen sind ein Blatt, der Reiter bleibt")
        XCTAssertEqual(model.pageSheet?.root, .settings(section: nil))
        XCTAssertEqual(model.pageSheetPath, [.settings(section: "tokens")])
        model.open(page: .health)
        XCTAssertEqual(model.pageSheetPath, [.settings(section: "tokens"), .health], "auf dem Stapel des Blatts")
        model.open(page: .health)
        XCTAssertEqual(model.pageSheetPath.count, 2)
        let sheet = model.pageSheet?.id
        model.open(path: "/einstellungen")
        XCTAssertEqual(model.pageSheetPath, [], "zurück zur Übersicht")
        XCTAssertEqual(model.pageSheet?.id, sheet, "dasselbe Blatt")

        model.closePageSheet()
        model.open(path: "/notiz?pfad=a.md")
        XCTAssertEqual(model.pageSheet?.root, .note(path: "a.md", anchor: nil))
        model.open(path: "/einstellungen#sicherung")
        XCTAssertEqual(model.pageSheet?.root, .settings(section: nil), "die Einstellungen lösen das Blatt ab")
        XCTAssertEqual(model.pageSheetPath, [.settings(section: "sicherung")])
    }

    func testReadingSections() {
        XCTAssertEqual(LesenSection.library.map(\.label), ["Stapel", "Folgen", "Markiert", "Wiedersehen", "Ingest", "Wissen", "Feeds"])
        XCTAssertEqual(Set(LesenSection.library + [.eingang, .weiter]), Set(LesenSection.allCases), "jeder Bereich hat einen Platz")
        XCTAssertTrue(AppTab.inbox.isReading && AppTab.reading.isReading && AppTab.weiter.isReading)
        XCTAssertFalse(AppTab.today.isReading || AppTab.search.isReading)
    }

    func testInboxSwipe() {
        let card = CGSize(width: 300, height: 400)
        var swipe = EingangSwipe(startX: 100, width: 390)
        swipe.update(CGSize(width: 8, height: 2))
        XCTAssertEqual(swipe.offset, .zero, "erst ab 14 pt steht die Richtung fest")
        XCTAssertNil(swipe.leaning)
        swipe.update(CGSize(width: 60, height: 10))
        XCTAssertEqual(swipe.axis, .horizontal)
        XCTAssertEqual(swipe.offset, CGSize(width: 60, height: 0), "nur entlang der Achse")
        XCTAssertEqual(swipe.leaning, .lesen)
        XCTAssertEqual(swipe.progress(card: card), 60.0 / 84, accuracy: 0.001)
        XCTAssertNil(swipe.target(card: card), "unter 28 % der Breite")
        XCTAssertEqual(swipe.release(card: card, predicted: CGSize(width: 400, height: 0)), .lesen, "ein Schwung reicht")
        XCTAssertNil(swipe.release(card: card, predicted: CGSize(width: 90, height: 0)))
        swipe.update(CGSize(width: 95, height: 40))
        XCTAssertEqual(swipe.target(card: card), .lesen)
        XCTAssertEqual(swipe.rotation, 95.0 / 24, accuracy: 0.001)
        swipe.update(CGSize(width: -95, height: 0))
        XCTAssertEqual(swipe.target(card: card), .weg)
        swipe.update(CGSize(width: -900, height: 0))
        XCTAssertEqual(swipe.rotation, -14, "höchstens 14 Grad")

        var down = EingangSwipe(startX: 100, width: 390)
        down.update(CGSize(width: 5, height: 40))
        XCTAssertEqual(down.axis, .vertical)
        down.update(CGSize(width: 5, height: 130))
        XCTAssertEqual(down.target(card: card), .stapel)
        down.update(CGSize(width: 0, height: -50))
        XCTAssertEqual(down.offset, .zero, "ohne Ablegen bleibt die Karte nach oben liegen")

        var up = EingangSwipe(startX: 100, width: 390, allowsUp: true)
        up.update(CGSize(width: 0, height: -40))
        XCTAssertEqual(up.leaning, .vault)
        XCTAssertNil(up.target(card: card))
        up.update(CGSize(width: 0, height: -120))
        XCTAssertEqual(up.target(card: card), .vault)
        var noUp = EingangSwipe(startX: 100, width: 390)
        noUp.update(CGSize(width: 0, height: -40))
        XCTAssertTrue(noUp.isRejected, "nach oben nur, wo Ablegen geht")

        var diagonal = EingangSwipe(startX: 100, width: 390)
        diagonal.update(CGSize(width: 30, height: 30))
        XCTAssertTrue(diagonal.isRejected, "schräg zählt nicht")
        diagonal.update(CGSize(width: 200, height: 0))
        XCTAssertEqual(diagonal.offset, .zero)
        XCTAssertNil(diagonal.target(card: card))

        XCTAssertTrue(EingangSwipe(startX: 10, width: 390).isRejected, "Rand gehört der Zurück-Geste")
        XCTAssertTrue(EingangSwipe(startX: 380, width: 390).isRejected)

        XCTAssertEqual(TriageMove.allCases.compactMap(\.decision), [.weg, .stapel, .lesen])
        XCTAssertEqual(SourceMonogram.letter("www.beispiel.org"), "B")
        XCTAssertEqual(SourceMonogram.index("Feldnotizen"), SourceMonogram.index("feldnotizen"), "dieselbe Quelle, dieselbe Farbe")
    }

    func testHealthFacts() {
        let now = Date(timeIntervalSince1970: 1_761_380_000)
        let berlin = TimeZone(identifier: "Europe/Berlin")!
        let json = """
        {"id":"kalender","name":"Kalender","state":"error","summary":"1 von 2","lastOkAt":"2025-10-25T08:00:00.000Z","lastErrorAt":"2025-10-25T08:10:00.000Z","lastError":"401",
         "facts":[{"label":"Kalender","value":2},{"label":"Letzter Abruf","at":"2025-10-25T08:00:00.000Z"}]}
        """
        let service = try! JSONDecoder().decode(HealthService.self, from: Data(json.utf8))
        let facts = HealthServiceCard.facts(of: service, timeZone: berlin, now: now)
        XCTAssertEqual(facts.map(\.label), ["Kalender", "Letzter Abruf"], "„Letzter Erfolg“ steht schon als Angabe da")
        XCTAssertEqual(facts.first?.value, "2")
        XCTAssertTrue(facts[1].value.hasPrefix("25.10. 10:00 · vor "), facts[1].value)
    }

    func testEpisodeFileAndClock() {
        XCTAssertEqual(EpisodePlayer.file(for: "3f2a-b9").lastPathComponent, "3f2a-b9.mp3")
        XCTAssertEqual(EpisodePlayer.file(for: "../../etwas").lastPathComponent, "etwas.mp3", "nur sichere Zeichen")
        XCTAssertEqual(EpisodePlayer.file(for: "x").deletingLastPathComponent().lastPathComponent, "Folgen")
        XCTAssertEqual(EpisodePlayer.clock(75), "1:15")
        XCTAssertEqual(EpisodePlayer.clock(3725), "1:02:05")
        XCTAssertEqual(EpisodePlayer.clock(.nan), "0:00")
    }

    func testCachedEpisodeIsReloadedWhenServerSizeChanged() throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).mp3")
        defer { try? FileManager.default.removeItem(at: file) }
        XCTAssertFalse(EpisodePlayer.isCached(file, bytes: 0), "nichts im Cache")
        try Data(count: 10).write(to: file)
        XCTAssertTrue(EpisodePlayer.isCached(file, bytes: 10))
        XCTAssertTrue(EpisodePlayer.isCached(file, bytes: 0), "Größe unbekannt: Cache nehmen")
        XCTAssertFalse(EpisodePlayer.isCached(file, bytes: 8), "bereinigt auf dem Server: neu laden")
    }
}
