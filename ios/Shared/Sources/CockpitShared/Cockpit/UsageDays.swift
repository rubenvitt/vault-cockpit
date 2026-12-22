import Foundation

/// Zählt nur auf diesem Gerät, an wie vielen Tagen jemand hingesehen und hier geplant hat.
/// Bewusst ohne Serie, Ziel oder Vergleich; älter als vier Wochen fällt weg.
public struct UsageDays {
    public enum Kind: String { case seen, planned }

    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func note(_ kind: Kind, on date: Date = Date()) {
        let first = Self.day(date, back: 27)
        let days = Set(self.days(kind).filter { $0 >= first } + [Self.day(date)])
        defaults.set(days.sorted(), forKey: key(kind))
    }

    /// Tage innerhalb der letzten sieben, heute eingeschlossen.
    public func count(_ kind: Kind, until date: Date = Date()) -> Int {
        let range = Self.day(date, back: 6)...Self.day(date)
        return days(kind).filter { range.contains($0) }.count
    }

    private func key(_ kind: Kind) -> String { "usage.\(kind.rawValue)" }
    private func days(_ kind: Kind) -> [String] { defaults.stringArray(forKey: key(kind)) ?? [] }
    private static func day(_ date: Date, back: Int = 0) -> String {
        CockpitFormat.dayString(Calendar.current.date(byAdding: .day, value: -back, to: date) ?? date, in: .current)
    }
}
