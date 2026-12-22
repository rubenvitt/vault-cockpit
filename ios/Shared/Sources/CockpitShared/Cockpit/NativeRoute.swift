import Foundation

/// Seiten des Cockpits, die zum Reiter „Heute“ führen: Woche, Rückblick und Planen der laufenden
/// Woche, dort stehen die Bögen. Andere Wochen und Links mit Vorbelegung (`q`, `bereich`, `aus`)
/// kennt die App nicht (nil), sie öffnen sich im Browser.
public enum NativeRoute: Equatable, Hashable, Sendable {
    /// `focusCapture`: `/?erfassen=1` (Kurzbefehl „Schnelleingabe“).
    case today(focusCapture: Bool = false)

    /// Pfad mit Query, z. B. aus `redirect` (`/planen?woche=2026-W42#flamme`) oder `next`.
    public init?(webPath: String, now: Date = .now) {
        guard webPath.hasPrefix("/"), !webPath.hasPrefix("//"), let components = URLComponents(string: webPath) else { return nil }
        self.init(path: components.path, query: components.queryItems ?? [], now: now)
    }

    /// Adresse auf dem eigenen Server (Host und Port geprüft vom Aufrufer).
    public init?(url: URL, now: Date = .now) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        self.init(path: components.path, query: components.queryItems ?? [], now: now)
    }

    private init?(path: String, query: [URLQueryItem], now: Date) {
        func value(_ name: String) -> String {
            query.first { $0.name == name }?.value ?? ""
        }
        guard value("woche").isEmpty || value("woche") == Self.weekID(now) else { return nil }
        switch path {
        case "/", "":
            self = .today(focusCapture: query.contains { $0.name == "erfassen" })
        case "/rueckblick":
            self = .today()
        case "/planen" where ["q", "bereich", "aus"].allSatisfy({ value($0).isEmpty }):
            self = .today()
        default:
            return nil
        }
    }

    /// Kalenderwoche nach ISO 8601 wie auf dem Server (`2026-W42`).
    static func weekID(_ date: Date) -> String {
        let c = Calendar(identifier: .iso8601).dateComponents([.yearForWeekOfYear, .weekOfYear], from: date)
        return String(format: "%04d-W%02d", c.yearForWeekOfYear ?? 0, c.weekOfYear ?? 0)
    }
}
