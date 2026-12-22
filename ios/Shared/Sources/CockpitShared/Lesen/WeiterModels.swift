import Foundation

/// „Weiter“ (`GET /api/lesen/weiter`, src/lesen/weiter.js): wo jeder Text im Ablauf steht und was
/// als Nächstes geht. Oben `next` (der eine Schritt), darunter die Stufen in fester Reihenfolge
/// (Prüfen · Entscheiden · Fehler · Weiterlesen · Läuft), dazu Zahlen für Eingang und
/// ungelesenen Stapel. Unbekannte Stufen oder Felder brechen nichts.
public struct WeiterModel: Decodable, Equatable, Sendable {
    public let next: WeiterNext
    public let counts: WeiterCounts
    public var stages: [WeiterStage]
    /// Claude ist angebunden: „Ins Wiki: entwerfen“ geht.
    public let ingestAvailable: Bool
    /// Einpflanzen geht („Erneut einpflanzen“).
    public let plantAvailable: Bool
    /// So viele Texte reiht „Alle entwerfen lassen“ ein.
    public let draftable: Int
    /// „Nur in den Vault“ geht (Lesestapel-Notizen angebunden).
    public let vault: Bool

    enum CodingKeys: String, CodingKey { case next, counts, stages, ingestAvailable, plantAvailable, draftable, vault }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        next = try c.decode(WeiterNext.self, forKey: .next)
        counts = try c.decodeIfPresent(WeiterCounts.self, forKey: .counts) ?? WeiterCounts()
        stages = try c.decodeIfPresent([WeiterStage].self, forKey: .stages) ?? []
        ingestAvailable = try c.decodeIfPresent(Bool.self, forKey: .ingestAvailable) ?? false
        plantAvailable = try c.decodeIfPresent(Bool.self, forKey: .plantAvailable) ?? false
        draftable = try c.decodeIfPresent(Int.self, forKey: .draftable) ?? 0
        vault = try c.decodeIfPresent(Bool.self, forKey: .vault) ?? false
    }

    /// Stufen mit Einträgen, in der Reihenfolge des Servers.
    public var visibleStages: [WeiterStage] { stages.filter { !$0.items.isEmpty } }

    /// Nichts wartet: keine Stufe mit Einträgen, kein Eingang, kein Stapel.
    public var isClear: Bool { visibleStages.isEmpty && counts.eingang == 0 && counts.stapel == 0 }

    /// Eintrag entfernen (nach „Fertig, weg“ usw., bis der neue Stand da ist).
    public mutating func remove(itemID: String) {
        for index in stages.indices { stages[index].items.removeAll { $0.id == itemID } }
    }
}

/// „Als Nächstes“: Satz und Knopf. `href` ist ein Web-Pfad (`/lesen/eingang`, `#entscheiden`),
/// `action` eine Aktion („Alle entwerfen lassen“); ohne beides ist alles erledigt.
public struct WeiterNext: Decodable, Equatable, Sendable {
    /// `pruefen`, `entscheiden`, `fehler`, `weiterlesen`, `eingang`, `stapel`, `laeuft`, nil.
    public let stage: String?
    public let text: String
    public let href: String?
    public let action: String?
    public let label: String?

    public init(stage: String?, text: String, href: String? = nil, action: String? = nil, label: String? = nil) {
        self.stage = stage
        self.text = text
        self.href = href
        self.action = action
        self.label = label
    }

    /// Sprungmarke auf eine Stufe dieser Seite (`#entscheiden`).
    public var anchor: String? {
        guard let href, href.hasPrefix("#") else { return nil }
        return String(href.dropFirst())
    }
}

/// Zahlen je Stufe, dazu ungelesener Eingang und Stapel (mit Minuten).
public struct WeiterCounts: Decodable, Equatable, Sendable {
    public var eingang = 0
    public var stapel = 0
    public var stapelMinutes = 0

    public init() {}

    enum CodingKeys: String, CodingKey { case eingang, stapel, stapelMinutes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        eingang = try c.decodeIfPresent(Int.self, forKey: .eingang) ?? 0
        stapel = try c.decodeIfPresent(Int.self, forKey: .stapel) ?? 0
        stapelMinutes = try c.decodeIfPresent(Int.self, forKey: .stapelMinutes) ?? 0
    }
}

/// Eine Stufe mit Name, Erklärung und Einträgen.
public struct WeiterStage: Decodable, Equatable, Identifiable, Sendable {
    public let key: String
    public let label: String
    public let hint: String
    public var items: [WeiterItem]

    public var id: String { key }

    enum CodingKeys: String, CodingKey { case key, label, hint, items }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? key
        hint = try c.decodeIfPresent(String.self, forKey: .hint) ?? ""
        // Ältere Server und gespeicherte Stände haben hier noch Folgen statt Texte.
        items = key == "anhoeren" ? [] : try c.decodeIfPresent([WeiterItem].self, forKey: .items) ?? []
    }
}

/// Ein Eintrag: ein Text (`doc`) mit seinem Stand im Ablauf.
public struct WeiterItem: Decodable, Equatable, Identifiable, Sendable {
    public let stage: String
    public let doc: ReadingDoc
    /// Restzeit in Minuten (nur „Weiterlesen“).
    public let remaining: Int?
    public let read: WeiterRead?
    public let ingest: WeiterIngest?
    /// Was läuft oder schiefging, als Satz („Claude entwirft“, „Entwurf fehlgeschlagen: …“).
    public let state: String?
    /// Gelesen/Gehört · Entwurf · Im Wiki · Eingepflanzt.
    public let track: [WeiterStep]

    public var id: String { doc.id }
    public var title: String { doc.title ?? doc.url }

    enum CodingKeys: String, CodingKey { case stage, remaining, read, ingest, state, track }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stage = try c.decode(String.self, forKey: .stage)
        doc = try ReadingDoc(from: decoder)
        remaining = try c.decodeIfPresent(Int.self, forKey: .remaining)
        read = try c.decodeIfPresent(WeiterRead.self, forKey: .read)
        ingest = try c.decodeIfPresent(WeiterIngest.self, forKey: .ingest)
        state = try c.decodeIfPresent(String.self, forKey: .state)
        track = try c.decodeIfPresent([WeiterStep].self, forKey: .track) ?? []
    }

    /// Die Spur meldet einen Fehler beim Einpflanzen (dann „Erneut einpflanzen“ statt „Erneut entwerfen“).
    public var isPlantFailure: Bool { ingest?.plant?.status == "fehler" }

    /// Meta wie im Web: „Blatt · 12 Min. · gelesen am 24. Okt.“.
    public func meta(timeZone: TimeZone = .current, now: Date = .now) -> String {
        let minutes: String? = if stage == "weiterlesen", let remaining {
            "noch \(remaining) Min."
        } else if doc.readingMinutes > 0 {
            "\(doc.readingMinutes) Min."
        } else {
            nil
        }
        return CockpitFormat.meta([doc.site, minutes, read?.label(timeZone: timeZone), deviation])
    }

    /// Was vom üblichen Weg abweicht, als Wort für die Metazeile (`deviation` in weiter.js,
    /// VCP-145): Die Stufe sagt schon, wo der Text steht; die vier Schritte der Spur stehen
    /// deshalb nicht mehr als Schilder an jeder Zeile.
    public var deviation: String? {
        switch stage {
        case "pruefen":
            switch track.first(where: { $0.key == "gelesen" })?.state {
            case "todo": return "noch ungelesen"
            case "busy": return "noch nicht zu Ende gelesen"
            default: return nil
            }
        case "entscheiden":
            return ingest?.status == "verworfen" ? "Entwurf verworfen" : nil
        default:
            return nil
        }
    }
}

/// Wie der Text gelesen wurde: `gelesen` oder, aus der Zeit der Folgen, `gehoert`.
public struct WeiterRead: Decodable, Equatable, Sendable {
    public let how: String
    public let at: String?

    public var isHeard: Bool { how == "gehoert" }

    /// „gehört am 24. Okt.“, „gelesen am 25. Okt.“ oder „zu Ende gelesen“.
    public func label(timeZone: TimeZone = .current) -> String {
        let day = at.flatMap { WeiterFormat.day($0, timeZone: timeZone) }
        if isHeard { return day.map { "gehört am \($0)" } ?? "gehört" }
        return day.map { "gelesen am \($0)" } ?? "zu Ende gelesen"
    }
}

/// Stand des Ingests eines Textes und des Einpflanzens danach.
public struct WeiterIngest: Decodable, Equatable, Sendable {
    public struct Plant: Decodable, Equatable, Sendable {
        public let status: String
        public let error: String?
    }

    public let status: String
    public let error: String?
    public let plant: Plant?
}

/// Ein Schritt der Spur: `done`, `busy`, `failed` oder `todo`.
public struct WeiterStep: Decodable, Equatable, Identifiable, Sendable {
    public let key: String
    public let label: String
    public let state: String

    public var id: String { key }
}

enum WeiterFormat {
    /// „24. Okt.“ wie `Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' })`.
    static func day(_ iso: String, timeZone: TimeZone) -> String? {
        guard let date = CockpitFormat.date(from: iso) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.day, .month], from: date)
        guard let day = parts.day, let month = parts.month, (1...12).contains(month) else { return nil }
        return "\(day). \(months[month - 1])"
    }

    static let months = ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."]
}
