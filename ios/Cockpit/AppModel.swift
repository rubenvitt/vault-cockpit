import AuthenticationServices
import CockpitShared
import Observation
import OSLog
import UIKit
import WatchLink
import WebKit
import WidgetKit

/// Reiter nach dem Login: Heute ist das Blatt mit den Bögen für Tag und Woche, Lesen alles vom
/// Eingang bis zum Ingest (`LesenSection`), Fragen die Gespräche mit dem Vault.
enum AppTab: Hashable {
    case today, reading, ask
}

/// Ziele im Stapel des Reiters „Fragen“.
enum AskDestination: Hashable {
    /// Gespräch mit seiner ID.
    case thread(String)
}

/// Ziele im Stapel des Reiters „Heute“.
enum TodayDestination: Hashable {
    /// Bogen des gezeigten Tages.
    case sheet(SheetKind)
}

/// Seite als Blatt über den Reitern (Notiz, Graph, Suche, Zustand, Einstellungen): eigener
/// Stapel, Links darin legen die nächste Seite obendrauf.
struct PageSheet: Identifiable, Equatable {
    let id = UUID()
    let root: PageRoute
}

/// Anmeldestand der App: Login, Abmelden, Reiter.
@MainActor
@Observable
final class AppModel {
    enum Phase { case loggedOut, loggedIn }

    let config: AppConfiguration
    private let keychain: KeychainStore
    private let authenticator = WebAuthenticator()
    private let log = Logger(subsystem: "dev.rubeen.cockpit", category: "login")

    var phase: Phase
    var isLoggingIn = false
    var loginError: String?
    /// Hinweis nach dem Abmelden, z. B. wenn der Token ohne Netz nicht widerrufen wurde.
    var notice: String?
    /// Pfad, den die App nach dem nächsten Login öffnet (dort, wo die Sitzung ablief).
    var startPath = "/"
    /// Gewählter Reiter; die App beginnt mit dem Blatt.
    var tab: AppTab = .today
    /// Stapel des Reiters „Heute“ (Bögen).
    var todayPath: [TodayDestination] = []
    /// Bereich des Reiters „Lesen“.
    var readingSection: LesenSection = .eingang
    /// Stapel des Reiters „Lesen“ (Leseansicht, Prüfansicht).
    var libraryPath: [ReadingRoute] = []
    /// Stapel des Reiters „Fragen“.
    var askPath: [AskDestination] = []
    /// Auswahl für „Wissen“ (`/wissen?q=&art=&status=&lesen=1`).
    var wissenQuery = WissenQuery()
    /// Blatt „Hinzufügen“ (Adresse oder PDF) über allen Reitern.
    var showsAdd = false
    /// Notiz, Graph, Suche, Zustand oder Einstellungen als Blatt, mit eigenem Stapel.
    var pageSheet: PageSheet?
    var pageSheetPath: [PageRoute] = []
    /// Zählt hoch, wenn die Schnelleingabe den Fokus bekommen soll (`/?erfassen=1`).
    var captureFocusRequest = 0
    /// Stores der nativen Bildschirme mit dem Geräte-Token; nil ohne Anmeldung.
    private(set) var cockpit: CockpitSession?

    init(config: AppConfiguration = AppConfiguration()) {
        self.config = config
        keychain = KeychainStore(accessGroup: config.keychainGroup)
        // Ohne Token gleich der Login; lehnt der Server den Token ab (401), meldet die App neu an.
        let token = (try? keychain.token()) ?? nil
        phase = token == nil ? .loggedOut : .loggedIn
        if let token { startCockpit(token: token) }
        #if DEBUG
        // Simulator gegen einen lokalen Server: `-DeviceToken vct_…`, dort fehlt die Keychain-Gruppe.
        if token == nil, let token = UserDefaults.standard.string(forKey: "DeviceToken") {
            phase = .loggedIn
            startCockpit(token: token)
        }
        #endif
    }

    /// Adresse eines Pfads auf dem Server, z. B. `/lesen`.
    func url(for path: String) -> URL {
        URL(string: path, relativeTo: config.serverURL)?.absoluteURL ?? config.serverURL
    }

    func login() async {
        guard !isLoggingIn else { return }
        isLoggingIn = true
        loginError = nil
        notice = nil
        defer { isLoggingIn = false }
        let started = Date.now
        do {
            let request = LoginRequest(serverURL: config.serverURL)
            let callback = try await authenticator.authenticate(url: request.url, callback: request.callback)
            let code = try request.code(from: callback)
            // Ein Token je Gerät: Der bisherige (abgelaufen, widerrufen oder noch gültig) geht mit, der Server widerruft ihn.
            let previous = (try? keychain.token()) ?? nil
            let result = try await APIClient.redeem(baseURL: config.serverURL, code: code, verifier: request.pkce.verifier, device: LoginRequest.currentDeviceName, replaces: previous)
            // Das Cookie braucht die App nicht mehr (kein WKWebView); sie arbeitet mit dem Geräte-Token.
            do {
                try keychain.save(token: result.token.token)
            } catch {
                // Die Bildschirme laufen auch so (Token aus der Antwort); die Share Extension
                // braucht ihn aus der Keychain. Im Simulator ohne Signieren fehlt die Keychain-Gruppe (-34018).
                log.error("Geräte-Token nicht gespeichert: \(error.localizedDescription, privacy: .public)")
            }
            // Die nativen Bildschirme nehmen den Token aus der Antwort, auch wenn die Keychain fehlt.
            startCockpit(token: result.token.token)
            open(afterLogin: startPath)
            startPath = "/"
            phase = .loggedIn
        } catch {
            let host = config.serverURL.host() ?? ""
            let code = (error as NSError).code
            log.error("Login: \((error as NSError).domain, privacy: .public) \(code) für \(host, privacy: .public): \(error.localizedDescription, privacy: .public)")
            // nil: vom Nutzer abgebrochen, der Login-Knopf bleibt stehen.
            loginError = LoginError.shown(error, elapsed: Date.now.timeIntervalSince(started), host: host)?.localizedDescription
        }
    }

    /// Sitzung abgelaufen: nativ neu anmelden, danach weiter auf `next`.
    func sessionExpired(next: String) {
        startPath = next
        phase = .loggedOut
        Task { await login() }
    }

    /// Die API hat den Geräte-Token abgelehnt (401): wie eine abgelaufene Sitzung, zurück auf Reiter und Bereich.
    func apiUnauthorized() {
        guard phase == .loggedIn, !isLoggingIn else { return }
        // Im Hintergrund (Aufnahme der Uhr) geht kein Login-Blatt auf; vorn meldet der nächste Abruf wieder 401.
        guard UIApplication.shared.applicationState != .background else { return }
        switch tab {
        case .today: sessionExpired(next: "/")
        case .reading: sessionExpired(next: readingSection.path)
        case .ask:
            let thread: String? = if case .thread(let id)? = askPath.last { id } else { nil }
            sessionExpired(next: PageRoute.ask(thread: thread).webPath)
        }
    }

    // MARK: Native Bildschirme

    /// Neue Stores mit `token`; die alten (vorige Anmeldung) halten an.
    private func startCockpit(token: String) {
        cockpit?.stop()
        let session = CockpitSession(serverURL: config.serverURL, token: token)
        session.context.onUnauthorized = { [weak self] in self?.apiUnauthorized() }
        session.context.openURL = { [weak self] url in self?.open(url: url) }
        session.context.openPath = { [weak self] path in self?.open(path: path) }
        session.ingest.onReview = { [weak self] id in self?.open(reading: .ingestReview(id: id)) }
        session.reading.adoptPlayerProgress(from: config.appGroup.isEmpty ? .standard : UserDefaults(suiteName: config.appGroup) ?? .standard)
        session.start()
        cockpit = session
    }

    /// Link auf die laufende Woche: das Blatt, dort stehen auch die Wochenbögen.
    func open(_ route: NativeRoute) {
        closePageSheet()
        tab = .today
        todayPath = []
        if case .today(focusCapture: true) = route { captureFocusRequest += 1 }
    }

    /// Link auf eine Seite des Lesens: Bereich wählen und laden, Leseansicht oder
    /// Prüfansicht auf den Stapel legen, „Hinzufügen“ als Blatt.
    func open(reading route: ReadingRoute) {
        closePageSheet()
        switch route {
        case .weiter:
            show(.weiter)
            if let cockpit { Task { await cockpit.weiter.refresh() } }
        case .inbox(let group):
            show(.eingang)
            if let cockpit { Task { await cockpit.inbox.load(group: group) } }
        case .stack(let query):
            show(.stapel)
            if let cockpit { Task { await cockpit.stack.load(query) } }
        case .ingest:
            // Lädt beim Erscheinen (`IngestScreen`).
            show(.ingest)
        case .add:
            // Gespeichertes landet im Eingang; aus Heute heraus dorthin.
            if tab != .reading { show(.eingang) }
            showsAdd = true
        case .reader, .ingestReview:
            // Aus dem Lesen heraus obendrauf (zurück führt dorthin), aus Heute frisch.
            if tab == .reading {
                if libraryPath.last != route { libraryPath.append(route) }
            } else {
                tab = .reading
                libraryPath = [route]
            }
        }
    }

    /// Notiz, Graph, Suche, Wissen, Zustand, Einstellungen, Feeds oder Fragen. Feeds und Wissen wechseln
    /// in den Reiter „Lesen“, Fragen in seinen eigenen; die übrigen kommen als Blatt, und ist schon eines offen, auf dessen
    /// Stapel (zurück führt zur Seite, von der der Link kam). Die Einstellungen sind ein Blatt
    /// mit der Übersicht als Wurzel, ein Abschnitt liegt darauf.
    func open(page route: PageRoute) {
        switch route {
        case .settings(let section):
            let overview = PageRoute.settings(section: nil)
            if pageSheet?.root != overview { pageSheet = PageSheet(root: overview) }
            pageSheetPath = section == nil ? [] : [route]
        case .feeds:
            closePageSheet()
            show(.feeds)
        case .wissen(let query):
            closePageSheet()
            wissenQuery = query
            show(.wissen)
        case .ask(let thread):
            closePageSheet()
            tab = .ask
            askPath = thread.map { [.thread($0)] } ?? []
        case .note, .graph, .wholeGraph, .search, .health, .phoenix:
            if let sheet = pageSheet {
                if (pageSheetPath.last ?? sheet.root) != route { pageSheetPath.append(route) }
            } else {
                pageSheetPath = []
                pageSheet = PageSheet(root: route)
            }
        }
    }

    /// Blatt mit Seiten schließen (ein Link führt in einen Reiter).
    func closePageSheet() {
        pageSheet = nil
        pageSheetPath = []
    }

    /// Bereich des Lesens zeigen; der Stapel des Reiters (Leseansicht …) geht zu.
    func show(_ section: LesenSection) {
        tab = .reading
        libraryPath = []
        readingSection = section
    }

    /// Web-Pfad aus einem nativen Bildschirm (`redirect`, Links in Notizen): der
    /// passende Bildschirm (`NavigationDecision`). Was die App nicht kennt (andere Seiten des
    /// Servers), öffnet sich im `SFSafariViewController`.
    func open(path: String) {
        if let decision = NavigationDecision.decide(path: path, server: config.serverURL) { follow(decision) }
    }

    /// Adresse aus einem nativen Bildschirm: eigene Seiten nativ, fremde im `SFSafariViewController`,
    /// `mailto:`, `obsidian://` usw. an das System.
    func open(url: URL) {
        follow(NavigationDecision.decide(url, server: config.serverURL))
    }

    /// Link von außen (`dev.rubeen.cockpit://heute`, z. B. aus Zunder): das Blatt von heute. Aus
    /// fremden Apps öffnet sich nur diese eine Seite.
    func open(incoming url: URL) {
        guard url.scheme == "dev.rubeen.cockpit", url.host() == "heute", phase == .loggedIn else { return }
        open(.today())
        if let cockpit { Task { await cockpit.sheets.load() } }
    }

    /// Zeigt das Blatt und beginnt eine Aufnahme; eine laufende geht weiter.
    func speak() async {
        guard let cockpit else { return }
        open(.today())
        guard cockpit.dictation.recording == nil else { return }
        await cockpit.dictation.toggle()
    }

    /// Auf der Uhr Gesprochenes ist da: zu Text machen und senden, auch im Hintergrund. Reicht die
    /// Zeit dort nicht, liegt die Aufnahme bzw. der Text bereit und geht beim nächsten Öffnen raus.
    func receive(_ memo: SpokenMemo) async {
        guard let cockpit else {
            WatchInbox.shared.send(MemoReceipt(id: memo.id, problem: "Bitte auf dem iPhone in Laterne anmelden. Die Aufnahme wartet dort."))
            return
        }
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            app.endBackgroundTask(task)
            task = .invalid
        }
        task = app.beginBackgroundTask(withName: "Aufnahme der Uhr") { end() }
        await cockpit.dictation.resume()
        await cockpit.week.capture.flushAll()
        end()
    }

    /// Führt eine Entscheidung aus: Reiter, Abschnitt, Blatt oder raus aus der App.
    func follow(_ decision: NavigationDecision) {
        switch decision {
        case .native(let route): open(route)
        case .reading(let route): open(reading: route)
        case .page(let route): open(page: route)
        case .browser(let url), .external(let url): ExternalLink.present(url)
        case .system(let url): ExternalLink.system(url)
        }
    }

    /// Nach dem Login dorthin, wo die Sitzung ablief (Reiter, Abschnitt oder Seite); sonst bleibt
    /// Heute.
    private func open(afterLogin path: String) {
        switch NavigationDecision.decide(path: path, server: config.serverURL) {
        case .native(let route)?: open(route)
        case .reading(let route)?: open(reading: route)
        case .page(let route)?: open(page: route)
        default: break
        }
    }

    /// Sendet, was die Share Extension gepuffert hat (kein Netz, Extension beendet, abgemeldet).
    func sendPendingShares() async {
        guard let token = (try? keychain.token()) ?? nil,
              let pending = PendingShares(appGroup: config.appGroup)
        else { return }
        let rejected = await pending.flush(using: APIClient(baseURL: config.serverURL, token: token)) { [weak self] in
            await self?.apiUnauthorized()
        }
        for (share, error) in rejected {
            log.error("Geteiltes verworfen (\(share.id, privacy: .public)): \(error.localizedDescription, privacy: .public)")
        }
    }

    /// Geräte-Token auf dem Server widerrufen, dann Website-Daten (Cookies, Service Worker und
    /// Offline-Puffer früherer Versionen mit Web-Hülle) und Token löschen. Ohne Netz wird
    /// trotzdem lokal gelöscht, mit Hinweis.
    func logout() async {
        var notice: String?
        if let token = (try? keychain.token()) ?? nil {
            do {
                try await APIClient(baseURL: config.serverURL, token: token).signOut()
            } catch let error as APIError where error.isUnauthorized {
                // Schon widerrufen.
            } catch {
                notice = "Abgemeldet, aber der Server war nicht erreichbar. Den Geräte-Token unter Einstellungen → API-Tokens widerrufen."
            }
        }
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        do {
            try keychain.deleteToken()
        } catch {
            log.error("Geräte-Token nicht gelöscht: \(error.localizedDescription, privacy: .public)")
        }
        // Gespeicherte Stände gehören zum Konto. Der Puffer der Schnelleingabe bleibt und geht nach dem nächsten Login raus.
        cockpit?.stop()
        cockpit = nil
        SnapshotStore.applicationSupport().removeAll()
        GlanceLoader.snapshots(appGroup: config.appGroup)?.removeAll()
        WidgetCenter.shared.reloadAllTimelines()
        tab = .today
        todayPath = []
        readingSection = .eingang
        libraryPath = []
        askPath = []
        wissenQuery = WissenQuery()
        showsAdd = false
        closePageSheet()
        startPath = "/"
        loginError = nil
        self.notice = notice
        phase = .loggedOut
    }
}
