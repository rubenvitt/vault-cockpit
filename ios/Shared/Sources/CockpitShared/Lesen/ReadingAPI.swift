import Foundation

/// Auswahl des Stapels: Zeitfenster (5, 15, 30, 60 Min.), Sortierung ohne Zeitfenster
/// (`passt`, `neu`, `kurz`) und Gruppe (ID oder `ohne`).
public struct StackQuery: Equatable, Hashable, Sendable {
    public var zeit: Int?
    public var sort: String?
    public var group: String?

    public init(zeit: Int? = nil, sort: String? = nil, group: String? = nil) {
        self.zeit = zeit
        self.sort = sort
        self.group = group
    }
}

/// Lesewege des Bereichs Lesen (`/api/lesen/…`, src/lesen/json.js). Schreiben geht über die
/// Aktionen unter `/aktion/lesen/…` (`action(_:fields:as:)` mit `ReadingActionResponse`).
extension CockpitAPI {
    /// Eingang: oberste Karte, Zähler, Gruppen; `group` = Gruppen-ID oder `ohne`.
    public func readingInbox(group: String? = nil) async throws -> ReadingInboxModel {
        try await get("api/lesen/eingang", query: Self.groupQuery(group))
    }

    public func readingStack(_ query: StackQuery = StackQuery()) async throws -> ReadingStackModel {
        try await get("api/lesen/stapel", query: Self.stackQuery(query))
    }

    /// Leseansicht; 404 wirft `CockpitError.failed(status: 404, code: "not_found", …)`.
    public func readingDoc(id: String) async throws -> ReadingDocModel {
        try await get("api/lesen/doc", query: Self.docQuery(id))
    }

    /// Ingest: bereite Entwürfe, in Arbeit, Fehler (ohne Dienst `enabled: false`).
    public func ingestOverview() async throws -> IngestOverviewModel {
        try await get("api/lesen/ingest")
    }

    /// Prüfansicht eines Entwurfs; ein unbekannter Text wirft `CockpitError.failed(status: 404, …)`.
    public func ingestDoc(id: String) async throws -> IngestDocModel {
        try await get("api/lesen/ingest/doc", query: Self.docQuery(id))
    }

    // MARK: Query

    static func groupQuery(_ group: String?) -> [URLQueryItem] {
        guard let group, !group.isEmpty else { return [] }
        return [URLQueryItem(name: "gruppe", value: group)]
    }

    static func stackQuery(_ query: StackQuery) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        if let zeit = query.zeit { items.append(URLQueryItem(name: "zeit", value: String(zeit))) }
        if let sort = query.sort, !sort.isEmpty { items.append(URLQueryItem(name: "sort", value: sort)) }
        return items + groupQuery(query.group)
    }

    static func docQuery(_ id: String) -> [URLQueryItem] {
        [URLQueryItem(name: "id", value: id)]
    }
}

/// Seiten des Lesens im Reiter „Lesen“. Wie `NativeRoute` für Links (aus Notizen, Wissen, Feeds)
/// und `redirect` aus Aktionen (`/lesen/doc?id=…` nach „Jetzt lesen“).
public enum ReadingRoute: Equatable, Hashable, Sendable {
    /// `/lesen`, `/lesen/weiter`: wo jeder Text steht und was als Nächstes geht.
    case weiter
    /// `/lesen/eingang?gruppe=`
    case inbox(group: String?)
    /// `/lesen/stapel?zeit=&sort=&gruppe=`
    case stack(StackQuery)
    /// `/lesen/doc?id=…`, mit `#weiter` an der Lesestelle.
    case reader(id: String, resume: Bool)
    /// `/lesen/hinzufuegen`
    case add
    /// `/lesen/ingest` (Übersicht der Entwürfe).
    case ingest
    /// `/lesen/ingest/doc?id=…` (Prüfansicht zum Abhaken).
    case ingestReview(id: String)

    public init?(webPath: String) {
        guard webPath.hasPrefix("/"), !webPath.hasPrefix("//"), let components = URLComponents(string: webPath) else { return nil }
        self.init(path: components.path, query: components.queryItems ?? [], fragment: components.fragment)
    }

    public init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        self.init(path: components.path, query: components.queryItems ?? [], fragment: components.fragment)
    }

    public init?(path: String, query: [URLQueryItem], fragment: String? = nil) {
        func value(_ name: String) -> String? {
            guard let v = query.first(where: { $0.name == name })?.value, !v.isEmpty else { return nil }
            return v
        }
        let path = path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
        switch path {
        case "/lesen", "/lesen/weiter",
             // Folgen, Hören, Markiert und Wiedersehen gibt es nicht mehr; alte Links landen im Lesen.
             "/lesen/folgen", "/lesen/folgen/neu", "/lesen/hoeren", "/lesen/markiert", "/lesen/wiedersehen":
            self = .weiter
        case "/lesen/eingang":
            self = .inbox(group: value("gruppe"))
        case "/lesen/stapel":
            self = .stack(StackQuery(zeit: value("zeit").flatMap { Int($0) }, sort: value("sort"), group: value("gruppe")))
        case "/lesen/doc":
            guard let id = value("id") else { return nil }
            self = .reader(id: id, resume: fragment == "weiter")
        case "/lesen/hinzufuegen":
            self = .add
        case "/lesen/ingest":
            self = .ingest
        case "/lesen/ingest/doc":
            guard let id = value("id") else { return nil }
            self = .ingestReview(id: id)
        default:
            return nil
        }
    }

    /// Pfad mit Query (und Sprungmarke) wie im Web.
    public var webPath: String {
        var components = URLComponents()
        var items: [URLQueryItem] = []
        switch self {
        case .weiter:
            components.path = "/lesen/weiter"
        case .inbox(let group):
            components.path = "/lesen/eingang"
            items = CockpitAPI.groupQuery(group)
        case .stack(let query):
            components.path = "/lesen/stapel"
            items = CockpitAPI.stackQuery(query)
        case .reader(let id, let resume):
            components.path = "/lesen/doc"
            items = CockpitAPI.docQuery(id)
            if resume { components.fragment = "weiter" }
        case .add:
            components.path = "/lesen/hinzufuegen"
        case .ingest:
            components.path = "/lesen/ingest"
        case .ingestReview(let id):
            components.path = "/lesen/ingest/doc"
            items = CockpitAPI.docQuery(id)
        }
        components.queryItems = items.isEmpty ? nil : items
        return components.string ?? components.path
    }
}
