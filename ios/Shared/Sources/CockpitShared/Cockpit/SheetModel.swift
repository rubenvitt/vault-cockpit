import Foundation

/// Tag aus `/api/blatt` (src/sheet/service.js, `today`): was heute zählt und die beiden Bögen.
public struct SheetDay: Decodable, Equatable, Sendable {
    public let date: String
    public let today: String
    /// Freier Tag (Aschezeit): keine Aufgaben, keine Wertung.
    public let free: Bool
    public let goal: String?
    /// „Außerdem“ und „Bewusst später“ aus der Feuer-Notiz, je Punkt eine Zeile; nil bei älteren Servern.
    public var also: [String]?
    public var later: [String]?
    public let week: String
    public var tasks: [SheetTask]
    public var done: [SheetTask]
    public let events: [SheetEvent]
    public let upcoming: [SheetEvent]
    public let sources: [String: SheetSource]
    public let notePath: String?
    public var plan: DaySheet?
    public var review: DaySheet?
    /// Bögen, an denen der Server gerade arbeitet (`plan`, `review`).
    public let busy: [String]
    public let reviewHour: Int
    /// Wochenbögen, die an diesem Tag dran sind; nil am freien Tag und bei älteren Servern.
    public var weekly: SheetWeek?
    /// Eingang: Offenes und was an diesem Tag abgelegt wurde; nil bei älteren Servern.
    public var inbox: [InboxItem]?
    /// Große Rituale, die gerade anstehen; nur am heutigen Tag, nil bei älteren Servern.
    public var rituals: [SheetRitual]?
    /// Flug und Feuersturm über der Woche; nil am freien Tag, ohne beides und bei älteren Servern.
    public var compass: PhoenixCompass?

    public func sheet(_ kind: SheetKind) -> DaySheet? {
        switch kind {
        case .plan: plan
        case .review: review
        case .weekPlan: weekly?.plan.sheet
        case .weekReview: weekly?.review.sheet
        case .stormReview, .ashes, .eraReview, .stormPlan, .flightPlan, .cycleRetro: ritual(kind)?.sheet
        case .unknown: nil
        }
    }

    public func isBusy(_ kind: SheetKind) -> Bool {
        switch kind {
        case .plan, .review: busy.contains(kind.rawValue)
        case .weekPlan: weekly?.plan.busy == true
        case .weekReview: weekly?.review.busy == true
        case .stormReview, .ashes, .eraReview, .stormPlan, .flightPlan, .cycleRetro: ritual(kind)?.busy == true
        case .unknown: false
        }
    }

    public func ritual(_ kind: SheetKind) -> SheetRitual? { rituals?.first { $0.kind == kind } }

    /// Setzt einen Bogen vom Server ein, sofern er zu diesem Tag gehört.
    mutating func show(_ sheet: DaySheet) {
        switch sheet.kind {
        case .plan: if date == sheet.date { plan = sheet }
        case .review: if date == sheet.date { review = sheet }
        case .weekPlan: if weekly?.plan.date == sheet.date { weekly?.plan.sheet = sheet }
        case .weekReview: if weekly?.review.date == sheet.date { weekly?.review.sheet = sheet }
        case .stormReview, .ashes, .eraReview, .stormPlan, .flightPlan, .cycleRetro:
            if let i = rituals?.firstIndex(where: { $0.kind == sheet.kind && $0.date == sheet.date }) { rituals?[i].sheet = sheet }
        case .unknown: break
        }
    }
    /// Quellen, die gerade nicht gelesen wurden, in Worten.
    public var missingSources: [String] {
        let names = ["zunder": "Zunder", "calendar": "Kalender", "vault": "Fokus der Woche"]
        return sources.filter { !$0.value.ok }.compactMap { names[$0.key] }.sorted()
    }
}

/// Wo die Woche in der Phönix-Progression steht: Kurs des Flugs, Richtung des Feuersturms, Sturmwoche.
public struct PhoenixCompass: Decodable, Equatable, Sendable {
    public struct Flight: Decodable, Equatable, Sendable {
        public let path: String
        public let title: String
        public let course: String?
        /// Beginnt bald (JJJJ-MM-TT); nil, wenn der Flug läuft.
        public let startsOn: String?
    }
    public struct Storm: Decodable, Equatable, Sendable {
        public let path: String
        public let title: String
        /// „2027-Q1“
        public let label: String
        public let direction: String?
        public let upwinds: [String]
        /// Sturmwoche 1…12; nil, solange er erst beginnt.
        public let number: Int?
        public let weeks: Int
        public let startsOn: String?

        /// „Woche 3 von 12“ oder „beginnt am 4.1.“; nil ohne beides.
        public var when: String? {
            if let number { return "Woche \(number) von \(weeks)" }
            return startsOn.flatMap(Self.day).map { "beginnt am \($0)" }
        }
        /// „2027-01-04“ → „4.1.“
        public static func day(_ iso: String) -> String? {
            let p = iso.split(separator: "-")
            guard p.count == 3, let d = Int(p[2]), let m = Int(p[1]) else { return nil }
            return "\(d).\(m)."
        }
        /// „W3/12“ für knappe Stellen wie das Widget; nil, solange er erst beginnt.
        public var short: String? { number.map { "W\($0)/\(weeks)" } }
    }
    public let flight: Flight?
    public let storm: Storm?

    /// Eine Zeile: „Flug 2027 → 2027-Q1 · Woche 3 von 12“.
    public var summary: String {
        [flight?.title, storm.map { [$0.label, $0.when].compactMap { $0 }.joined(separator: " · ") }].compactMap { $0 }.joined(separator: " → ")
    }
}

public enum SheetKind: String, Codable, CaseIterable, Sendable {
    /// `cycleRetro` bietet der Server seit 2027 nicht mehr an; alte Bögen bleiben lesbar.
    /// `unknown`: eine Art, die erst ein neuerer Server kennt. Sie steht nirgends auf dem Blatt.
    case plan, review, weekPlan, weekReview, stormReview, ashes, eraReview, stormPlan, flightPlan, cycleRetro, unknown

    public init(from decoder: Decoder) throws {
        self = SheetKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }

    public var title: String {
        switch self {
        case .plan: "Tagesplanung"
        case .review: "Tagesabschluss"
        case .weekPlan: "Wochenplanung"
        case .weekReview: "Wochenrückblick"
        case .stormReview: "Feuersturm-Rückblick"
        case .ashes: "Aschezeit"
        case .eraReview: "Ära-Blick"
        case .stormPlan: "Sturmplanung"
        case .flightPlan: "Flugplanung"
        case .cycleRetro: "Zyklus-Retro"
        case .unknown: "Bogen"
        }
    }
    public var isWeekly: Bool { self == .weekPlan || self == .weekReview }
    public var isRitual: Bool { [.stormReview, .ashes, .eraReview, .stormPlan, .flightPlan, .cycleRetro].contains(self) }
}

/// Rückblick auf einen Feuersturm, Ära-Blick zum Jahreswechsel, Beginn der Ruhewoche oder Planung von Feuersturm und Flug.
public struct SheetRitual: Decodable, Equatable, Sendable {
    public let kind: SheetKind
    /// Letzter Tag des Feuersturms, Zyklus oder Flugs, um den es geht.
    public let date: String
    public let title: String
    public let busy: Bool
    public var sheet: DaySheet?
}

/// Rückblick auf die alte und Planung der neuen Woche.
public struct SheetWeek: Decodable, Equatable, Sendable {
    public struct Slot: Decodable, Equatable, Sendable {
        /// Montag der Woche, um die es geht.
        public let date: String
        public var sheet: DaySheet?
        public let busy: Bool
        /// Ob sich der Bogen erstellen lässt oder schon da ist; sonst sagt `hint`, was fehlt.
        public let ok: Bool
        public let hint: String?
    }

    public var plan: Slot
    public var review: Slot
}

public struct SheetSource: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let error: String?
}

public struct SheetTask: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let ref: String?
    public let title: String
    public var status: String
    public let weight: String?
    public let forWhom: String?
    public let flame: Bool
    public let running: Bool
    public let url: URL?
    public var isDone: Bool { status == "done" }
}

public struct SheetEvent: Codable, Equatable, Identifiable, Sendable {
    public let title: String
    public let date: String
    public let allDay: Bool
    public let from: String?
    public let to: String?
    public let location: String?
    public var id: String { "\(date) \(from ?? "") \(title)" }
    public var time: String { allDay ? "ganztägig" : "\(from ?? "")–\(to ?? "")" }
}

/// Ein Bogen: von Claude zusammengestellte Bausteine, Antworten, Einträge und Auswertung.
public struct DaySheet: Codable, Equatable, Identifiable, Sendable {
    public enum State: String, Codable, Sendable {
        case open, working, done, unknown
        public init(from decoder: Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    public let id: String
    public let date: String
    public let kind: SheetKind
    public let revision: Int
    public let free: Bool
    public let state: State
    /// `claude` oder `short` (fester Kurzbogen, wenn Claude ausfiel).
    public let source: String
    public let situation: String
    public let blocks: [SheetBlock]
    public let answers: [String: SheetValue]
    public let events: [SheetEvent]
    public let entries: [SheetEntry]
    public let evaluation: SheetEvaluation?
    public let evaluationError: String?
    /// Größere Bögen laufen als Interview, Abschnitt für Abschnitt; nil bei Tagesbögen und älteren Servern.
    public let interview: SheetInterview?
    /// Antworten früherer Abschnitte, die schon auf dem Server liegen (etwa von einem anderen Gerät).
    public let draft: [String: SheetValue]?

    public var failedEntries: [SheetEntry] { entries.filter { $0.state == .failed } }

    /// Bausteine eines Abschnitts in der Reihenfolge des Leitfadens.
    public func blocks(ofStep step: Int) -> [SheetBlock] {
        guard let ids = interview?.steps[safe: step] else { return [] }
        return ids.compactMap { id in blocks.first { $0.id == id } }
    }
}

/// Interview (src/sheet/interview.js): Abschnitte als IDs, wie weit Ruben ist, Claudes Überleitung je
/// Abschnitt und der Abschnitt, den Claude gerade mit den Antworten überarbeitet.
public struct SheetInterview: Codable, Equatable, Sendable {
    public let steps: [[String]]
    /// Erster Abschnitt, der noch nicht gesichert ist; `steps.count`, wenn alle durch sind.
    public let at: Int
    public let bridges: [String: String]
    public let refining: Int?

    public init(steps: [[String]], at: Int = 0, bridges: [String: String] = [:], refining: Int? = nil) {
        self.steps = steps
        self.at = at
        self.bridges = bridges
        self.refining = refining
    }

    public func bridge(_ step: Int) -> String? { bridges[String(step)].flatMap { $0.isEmpty ? nil : $0 } }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}

public struct SheetOption: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let text: String
    public let hint: String?
    /// Fächer, in die diese Aufgabe nicht kann (Wiederkehrendes, dritter Aufschub).
    public let barred: [String]?

    public init(id: String, text: String, hint: String? = nil, barred: [String]? = nil) {
        self.id = id
        self.text = text
        self.hint = hint
        self.barred = barred
    }
}

public struct SheetBlock: Codable, Equatable, Identifiable, Sendable {
    /// Unbekanntes aus einem neueren Server wird als Textfeld gezeigt.
    public enum Kind: String, Codable, Sendable {
        case timeslot, sort, choice, checks, compare, scale, text
        public init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .text
        }
    }

    public let id: String
    public let kind: Kind
    public let use: String
    public let question: String
    public let reason: String
    public let options: [SheetOption]
    public let buckets: [SheetOption]
    public let suggestion: SheetValue?
    public let min: Int
    public let max: Int
    /// Erst das eigene Feld, die Optionen (Claudes Vorschläge) nur auf Knopfdruck.
    public let ownFirst: Bool
    /// Beschriftung des eigenen Felds bei einer Auswahl, etwa „Neuer Fokus“; nil bei älteren Servern.
    public let placeholder: String?

    private enum CodingKeys: String, CodingKey { case id, kind, use, question, reason, options, buckets, suggestion, min, max, ownFirst, placeholder }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(Kind.self, forKey: .kind)
        use = try c.decode(String.self, forKey: .use)
        question = try c.decode(String.self, forKey: .question)
        reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
        options = try c.decodeIfPresent([SheetOption].self, forKey: .options) ?? []
        buckets = try c.decodeIfPresent([SheetOption].self, forKey: .buckets) ?? []
        min = try c.decodeIfPresent(Int.self, forKey: .min) ?? 1
        max = try c.decodeIfPresent(Int.self, forKey: .max) ?? 5
        ownFirst = try c.decodeIfPresent(Bool.self, forKey: .ownFirst) ?? false
        placeholder = try c.decodeIfPresent(String.self, forKey: .placeholder)
        // Die Form des Vorschlags hängt an der Art; selbst gespeichert (Entwurf) ist es ein `SheetValue`.
        if let ids = try? c.decode([String].self, forKey: .suggestion) {
            suggestion = ids.isEmpty ? nil : kind == .choice ? SheetValue(option: ids[0]) : SheetValue(options: ids)
        } else if kind == .sort, let buckets = try? c.decode([String: [String]].self, forKey: .suggestion) {
            suggestion = buckets.values.allSatisfy(\.isEmpty) ? nil : SheetValue(buckets: buckets)
        } else if kind == .compare, let items = try? c.decode([String: String].self, forKey: .suggestion) {
            suggestion = items.isEmpty ? nil : SheetValue(items: items)
        } else {
            suggestion = try? c.decode(SheetValue.self, forKey: .suggestion)
        }
    }

    public func option(_ id: String?) -> SheetOption? { options.first { $0.id == id } }

    /// Textbausteine sind schon Freitext, eine Auswahl hat ihren eigenen Satz; alle anderen bekommen
    /// ein Feld für eigene Worte (`hasRemark` in src/sheet/blocks.js).
    public var takesRemark: Bool { kind != .text && kind != .choice }

    /// Listen-Bausteine mit Kandidaten: Ihr Freitext sind weitere Punkte, je Zeile einer, die mit in die
    /// Liste der Notiz kommen (`takesItems` in src/sheet/blocks.js).
    public var takesItems: Bool { kind == .checks && ["also", "later", "travel"].contains(use) }
}

/// Antwort eines Bausteins; je Art sind andere Felder gesetzt (`cleanAnswers` in src/sheet/blocks.js).
public struct SheetValue: Codable, Equatable, Sendable {
    public var text: String?
    public var number: Int?
    public var option: String?
    public var options: [String]?
    public var from: String?
    public var to: String?
    public var task: String?
    public var none: Bool?
    public var buckets: [String: [String]]?
    public var items: [String: String]?
    /// Eigene Worte zu einer Frage mit Optionen, Skala oder Zeitfenster (`cleanRemarks`); zählen auch,
    /// solange die Wahl selbst nur ein Vorschlag ist.
    public var remark: String?

    public init(text: String? = nil, number: Int? = nil, option: String? = nil, options: [String]? = nil, from: String? = nil, to: String? = nil, task: String? = nil, none: Bool? = nil, buckets: [String: [String]]? = nil, items: [String: String]? = nil, remark: String? = nil) {
        self.text = text
        self.number = number
        self.option = option
        self.options = options
        self.from = from
        self.to = to
        self.task = task
        self.none = none
        self.buckets = buckets
        self.items = items
        self.remark = remark
    }

    public var hasRemark: Bool { remark.map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? false }
}

/// Antwort im Entwurf: Vorbelegtes zählt erst, wenn jemand es bestätigt hat.
public struct SheetAnswer: Codable, Equatable, Sendable {
    public var value: SheetValue
    public var confirmed: Bool

    public init(value: SheetValue, confirmed: Bool) {
        self.value = value
        self.confirmed = confirmed
    }
}

public struct SheetEntry: Codable, Equatable, Identifiable, Sendable {
    public enum State: String, Codable, Sendable {
        case pending, applied, failed, undone, unknown
        public init(from decoder: Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    public let id: String
    public let kind: String
    public let title: String
    public let state: State
    public let message: String?
    public let path: String?
}

public struct SheetEvaluation: Codable, Equatable, Sendable {
    public struct Proposal: Codable, Equatable, Identifiable, Sendable {
        public let id: String
        public let title: String
        public let reason: String
        /// Eintrag in Zunder, sobald übernommen.
        public let entry: String?
    }

    public struct Question: Codable, Equatable, Sendable {
        public let text: String
        public let options: [String]
        public let answer: String?
    }

    public let conclusion: String
    public let patterns: [String]
    public let tasks: [Proposal]
    public let score: Int?
    public let scoreReason: String?
    public let question: Question?
}

/// Gesprochenes oder Getipptes, das der Server einordnet (src/sheet/inbox.js).
public struct InboxItem: Decodable, Equatable, Identifiable, Sendable {
    public enum State: String, Decodable, Sendable {
        case sorting, filed, open, answer, removed
    }

    public struct Answer: Decodable, Equatable, Sendable {
        public let sheet: String
        public let block: String
    }

    public let id: String
    public let text: String
    public let at: String
    public let state: State
    /// `task`, `note`, `moment` oder `answer`.
    public let target: String?
    /// Wo es liegt, in Worten.
    public let location: String?
    public let url: URL?
    public let path: String?
    public let answer: Answer?
    public let error: String?

    enum CodingKeys: String, CodingKey {
        case id, text, at, state, target, url, path, answer, error
        case location = "where"
    }

    public var place: CapturePlace? { target.flatMap(CapturePlace.init(rawValue:)) }
}

/// Antwort der Eingang-Aktionen (`/aktion/eingang/…`).
struct InboxReply: ActionReply, Equatable, Sendable {
    let ok: Bool
    let message: String
    let item: InboxItem
}

/// Antwort der Bogen-Aktionen (`/aktion/blatt/…`): `{ok, message, sheet}`.
public struct SheetReply: ActionReply, Equatable, Sendable {
    public let ok: Bool
    public let message: String
    public let sheet: DaySheet
}
