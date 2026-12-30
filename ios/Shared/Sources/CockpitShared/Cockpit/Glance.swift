import Foundation

/// Was das Widget zeigt: Fokus der Woche, die erste Aufgabe und der nächste Termin. Ohne Zahlen und Wertung.
public struct Glance: Equatable, Sendable {
    public let date: Date
    public let isFree: Bool
    /// Der Stand ist von heute; sonst sagt eine leere Aufgabenliste nichts.
    public let isCurrent: Bool
    public let goal: String?
    /// Sturmwoche („W3/12“) und Richtung des Feuersturms, nur in derselben Woche.
    public let stormWeek: String?
    public let direction: String?
    public let task: String?
    public let isFlame: Bool
    public let event: SheetEvent?
    /// Stand der Daten, wenn sie älter als eine Stunde sind.
    public let asOf: Date?

    public init(day: SheetDay?, savedAt: Date?, now: Date, calendar: Calendar = .current) {
        date = now
        let today = CockpitFormat.dayString(now, in: calendar.timeZone)
        isCurrent = day?.date == today
        isFree = isCurrent && day?.free == true
        let sameWeek = day.map { Self.isSameWeek($0.date, now, calendar) } ?? false
        goal = sameWeek ? day?.goal : nil
        stormWeek = sameWeek ? day?.compass?.storm?.short : nil
        direction = sameWeek ? day?.compass?.storm?.direction : nil
        let open = isCurrent && !isFree ? (day?.tasks ?? []).filter { !$0.isDone } : []
        let first = open.first(where: \.running) ?? open.first(where: \.flame) ?? open.first
        task = first?.title
        isFlame = first?.flame == true
        let time = CockpitFormat.time(now, timeZone: calendar.timeZone)
        // Auch aus „Danach“: Nach Mitternacht gilt ohne Netz noch der Stand von gestern.
        event = ((day?.events ?? []) + (day?.upcoming ?? [])).first { $0.date == today && !$0.allDay && ($0.to ?? $0.from ?? "") > time }
        asOf = savedAt.flatMap { now.timeIntervalSince($0) > 3600 ? $0 : nil }
    }

    private static func isSameWeek(_ day: String, _ now: Date, _ calendar: Calendar) -> Bool {
        var iso = Calendar(identifier: .iso8601)
        iso.timeZone = calendar.timeZone
        return CockpitFormat.day(from: day, in: calendar.timeZone).map { iso.isDate($0, equalTo: now, toGranularity: .weekOfYear) } ?? false
    }

    /// Zeitpunkte, zu denen sich die Anzeige ändert: jetzt, volle Stunde danach, Ende jedes Termins, Mitternacht.
    public static func moments(day: SheetDay?, now: Date, calendar: Calendar = .current) -> [Date] {
        let midnight = calendar.startOfDay(for: now.addingTimeInterval(86400))
        let today = CockpitFormat.dayString(now, in: calendar.timeZone)
        let ends = (day?.events ?? []).filter { $0.date == today && !$0.allDay }.compactMap { event -> Date? in
            let parts = (event.to ?? event.from ?? "").split(separator: ":").compactMap { Int($0) }
            guard parts.count == 2 else { return nil }
            return calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: now)
        }
        return Array(Set([now, now.addingTimeInterval(3601), midnight] + ends)).filter { $0 >= now && $0 <= midnight }.sorted()
    }
}

/// Lädt den Tag fürs Widget; ohne Netz den letzten Stand aus der App-Gruppe.
public struct GlanceLoader: Sendable {
    private static let key = "blatt"
    private let api: CockpitAPI?
    private let snapshots: SnapshotStore?

    public init(api: CockpitAPI?, snapshots: SnapshotStore?) {
        self.api = api
        self.snapshots = snapshots
    }

    public static func snapshots(appGroup: String) -> SnapshotStore? {
        #if os(Linux)
        // App-Gruppen gibt es nur auf Apple-Systemen; unter Linux laufen nur die Tests.
        return nil
        #else
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
            .map { SnapshotStore(directory: $0.appending(path: "Widget", directoryHint: .isDirectory)) }
        #endif
    }

    public func load(now: Date = Date()) async -> (day: SheetDay?, savedAt: Date?) {
        // Abgemeldet: auch den alten Stand nicht mehr zeigen.
        guard let api else {
            snapshots?.removeAll()
            return (nil, nil)
        }
        do {
            let data = try await api.data("api/blatt")
            let day = try JSONDecoder().decode(SheetDay.self, from: data)
            try? snapshots?.save(data, for: Self.key, at: now)
            return (day, now)
        } catch {
            if (error as? CockpitError)?.isUnauthorized == true {
                snapshots?.removeAll()
                return (nil, nil)
            }
            let cached = snapshots?.load(Self.key)
            return (cached.flatMap { try? JSONDecoder().decode(SheetDay.self, from: $0.data) }, cached?.savedAt)
        }
    }
}
