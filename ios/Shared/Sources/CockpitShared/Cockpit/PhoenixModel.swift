import Foundation

/// Antwort von `/api/phoenix` (src/cockpit/phoenix.js): Ära, Flug, laufender oder bald beginnender
/// Feuersturm mit seinen Wochen und die vergangenen Stürme. Was im Vault fehlt, ist nil oder leer.
public struct PhoenixOverview: Decodable, Equatable, Sendable {
    public struct Era: Decodable, Equatable, Sendable {
        public let path: String
        public let title: String
        public let vision: String?
    }

    public struct Theme: Decodable, Equatable, Sendable, Hashable {
        public let storm: String
        public let theme: String?
        public let status: String?
    }

    public struct Flight: Decodable, Equatable, Sendable {
        public let path: String
        public let title: String
        public let course: String?
        public let startsOn: String?
        public let themes: [Theme]
        public let dates: [String]
        public let outside: [String]
    }

    public struct Review: Decodable, Equatable, Sendable {
        public let path: String
        /// „weiter“, „ändern“ oder „lassen“; nil bei Rückblicken ohne Entscheidung.
        public let decision: String?
    }

    /// Eine Woche (Feuer-Notiz) des Sturms.
    public struct Fire: Decodable, Equatable, Sendable, Identifiable {
        public let number: Int?
        public let path: String
        public let start: String?
        public let goal: String?
        public let review: Review?
        public var id: String { path }
    }

    public struct Storm: Decodable, Equatable, Sendable {
        public let path: String
        public let title: String
        public let label: String
        public let direction: String?
        public let upwinds: [String]
        public let number: Int?
        public let weeks: Int
        public let startsOn: String?
        public let sign: String?
        public let travel: [String]
        public let also: [String]
        public let later: [String]
        public let firstMove: String?
        public let fires: [Fire]

        /// „Woche 3 von 12“ oder „beginnt am 4.1.“
        public var when: String? {
            if let number { return "Woche \(number) von \(weeks)" }
            return startsOn.flatMap(PhoenixCompass.Storm.day).map { "beginnt am \($0)" }
        }
    }

    public struct PastStorm: Decodable, Equatable, Sendable, Identifiable {
        public struct Link: Decodable, Equatable, Sendable { public let path: String }
        public let path: String
        public let title: String
        public let label: String
        public let start: String?
        public let end: String?
        public let direction: String?
        public let review: Link?
        public var id: String { path }

        /// „28.9.–20.12.“
        public var span: String? {
            guard let start, let end, let a = PhoenixCompass.Storm.day(start), let b = PhoenixCompass.Storm.day(end) else { return nil }
            return "\(a)–\(b)"
        }
    }

    public let date: String
    public let era: Era?
    public let flight: Flight?
    public let storm: Storm?
    public let past: [PastStorm]

    public var isEmpty: Bool { era == nil && flight == nil && storm == nil && past.isEmpty }
}
