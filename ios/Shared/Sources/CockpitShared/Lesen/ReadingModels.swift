import Foundation

// Modelle für die JSON-Wege des Lesens (`/api/lesen/…`, src/lesen/json.js und die Seiten daneben).
// Felder heißen wie beim Server (camelCase); Zeiten bleiben Text (ISO wie in der Datenbank),
// `CockpitFormat.date(from:)` macht daraus `Date`.

/// Status eines Dokuments: `eingang`, `stapel`, `archiv`, `abgelegt` oder `weg`. Offen für Werte,
/// die die App noch nicht kennt.
public struct ReadingStatus: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { rawValue = value }
    public init(from decoder: Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    public static let inbox: ReadingStatus = "eingang"
    public static let stack: ReadingStatus = "stapel"
    public static let archive: ReadingStatus = "archiv"
    public static let filed: ReadingStatus = "abgelegt"
    public static let gone: ReadingStatus = "weg"

    /// Bereich in der Leseansicht („Bereiche“): Eingang, Stapel, Archiv, Abgelegt, Weg.
    public var label: String {
        switch self {
        case .inbox: "Eingang"
        case .stack: "Stapel"
        case .archive: "Archiv"
        case .filed: "Abgelegt"
        case .gone: "Weg"
        default: rawValue
        }
    }
}

/// Dokument im Lesestapel (`docJson`), ohne Inhalt.
public struct ReadingDoc: Decodable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let url: String
    public let canonicalUrl: String?
    /// Diskussion zum Feed-Eintrag (Hacker News, Reddit); ältere Server schicken sie nicht.
    public let commentsUrl: String?
    public let title: String?
    public let author: String?
    public let site: String?
    /// `artikel`, `newsletter`, `feed` oder `pdf`.
    public let kind: String
    /// „Artikel“, „Newsletter“, „Feed-Eintrag“, „PDF“.
    public let kindLabel: String
    /// `kurzbefehl`, `mail`, `import`, `feed:<id>` oder `formular`.
    public let origin: String?
    public let excerpt: String?
    public let wordCount: Int
    public let readingMinutes: Int
    public var status: ReadingStatus
    public let previousStatus: ReadingStatus?
    /// Gelesener Anteil 0…1.
    public var progress: Double
    /// Lesestelle: Zeichen im Lesetext (UTF-16).
    public var scrollAnchor: Int
    public let topics: [String]
    public let savedAt: String
    public let statusChangedAt: String?
    public let readAt: String?
    public let archivedAt: String?
    public let updatedAt: String?
    /// Aus einem Feed (oder einer Gruppe) mit „Nur lesen“: kein Ingest, nicht in den Vault,
    /// nach dem Lesen nur „Fertig, weg“. Ältere Server schicken das Feld nicht.
    public let noIngest: Bool?

    /// „Nur lesen“: weder Ingest noch Vault anbieten.
    public var isReadOnly: Bool { noIngest == true }

    /// Titel, sonst die Adresse (`name` auf dem Server).
    public var displayTitle: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? url }
    /// Angefangen, aber nicht fertig („Weiterlesen“).
    public var isStarted: Bool { progress > 0 && progress < 1 }

    /// Restzeit in Minuten wie `remainingMinutes` in src/lesen/stack.js: aufgerundet, mindestens 1.
    public var remainingMinutes: Int {
        max(1, Int((Double(readingMinutes) * (1 - progress)).rounded(.up)))
    }
}

/// Wo ein Dokument steht, kurz: `{id, title, url}` (zuletzt gesichtet im Eingang).
public struct ReadingDocRef: Decodable, Equatable, Hashable, Sendable {
    public let id: String
    public let title: String?
    public let url: String

    public init(id: String, title: String?, url: String) {
        self.id = id
        self.title = title
        self.url = url
    }

    public var displayTitle: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? url }
}

/// Feed-Gruppe für die Chips „Alle · Gruppe · Ohne Feed“; im Eingang mit Zähler.
public struct ReadingGroup: Decodable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    /// Dokumente im Eingang (nur `/api/lesen/eingang`).
    public let count: Int?
}

/// Aktiver Gruppenfilter: Gruppen-ID, `ohne` (ohne Feed) oder nil (alle).
public struct ReadingGroupFilter: Decodable, Equatable, Sendable {
    public let gruppe: String?

    /// Wert für „Ohne Feed“.
    public static let noFeed = "ohne"
}

// MARK: Eingang

/// Feed, aus dem eine Karte im Eingang stammt.
public struct ReadingFeedRef: Decodable, Equatable, Hashable, Sendable {
    public let id: String
    public let title: String?
    public let url: String
    public let siteUrl: String?
    public let groupId: String?
}

/// Oberste Karte im Eingang: Dokument mit Herkunft in einem Satz.
@dynamicMemberLookup
public struct InboxCard: Decodable, Equatable, Identifiable, Sendable {
    public var doc: ReadingDoc
    /// Quelle für die Meta-Zeile (Seite oder Host).
    public let siteLabel: String?
    /// „Warum hier?“, z. B. „Feed Beispiel-Blog, abonniert im Oktober 2026“.
    public let why: String
    /// Gespeichert am, z. B. „23. Okt.“
    public let savedLabel: String
    public let feed: ReadingFeedRef?
    /// Vorschlag der Vorsortierung, nil ohne Urteil (selbst Gespeichertes, Vorsortieren aus).
    public let suggestion: InboxSuggestion?

    public var id: String { doc.id }

    public subscript<T>(dynamicMember keyPath: KeyPath<ReadingDoc, T>) -> T { doc[keyPath: keyPath] }

    enum CodingKeys: String, CodingKey { case siteLabel, why, savedLabel, feed, suggestion }

    public init(from decoder: Decoder) throws {
        doc = try ReadingDoc(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        siteLabel = try c.decodeIfPresent(String.self, forKey: .siteLabel)
        why = try c.decodeIfPresent(String.self, forKey: .why) ?? ""
        savedLabel = try c.decodeIfPresent(String.self, forKey: .savedLabel) ?? ""
        feed = try c.decodeIfPresent(ReadingFeedRef.self, forKey: .feed)
        // Ein Vorschlag in unbekannter Form bricht die Karte nicht.
        suggestion = (try? c.decodeIfPresent(InboxSuggestion.self, forKey: .suggestion)) ?? nil
    }
}

/// Vorschlag der Vorsortierung zu einer Karte im Eingang (`suggestionJson` in src/lesen/inbox.js):
/// was Ruben mit dem Eintrag vermutlich tut, mit der Verteilung über alle Antworten.
public struct InboxSuggestion: Decodable, Equatable, Sendable {
    /// `lesen`, `stapel`, `weg` oder `unklar`.
    public let choice: String
    /// „Jetzt lesen“, „Stapel“, „Weg“, „Unklar“.
    public let label: String
    /// Anteil 0…1 je Antwort (`lesen`, `stapel`, `weg`, `unklar`).
    public let probabilities: [String: Double]
    /// Nähe zu dem, was zuletzt behalten wurde (0…`nearMax`), nil ohne Angabe.
    public let near: Double?
    public let nearMax: Double?
    public let model: String?

    enum CodingKeys: String, CodingKey { case choice, label, probabilities, near, nearMax, model }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        choice = try c.decode(String.self, forKey: .choice)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? choice
        probabilities = (try? c.decodeIfPresent([String: Double].self, forKey: .probabilities)) ?? [:]
        near = (try? c.decodeIfPresent(Double.self, forKey: .near)) ?? nil
        nearMax = (try? c.decodeIfPresent(Double.self, forKey: .nearMax)) ?? nil
        model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? nil
    }

    public init(choice: String, label: String, probabilities: [String: Double], near: Double? = nil, nearMax: Double? = nil, model: String? = nil) {
        self.choice = choice
        self.label = label
        self.probabilities = probabilities
        self.near = near
        self.nearMax = nearMax
        self.model = model
    }

    /// Die vorgeschlagene Entscheidung, nil bei „Unklar“ oder einer Antwort, die die App nicht kennt.
    public var decision: InboxDecision? { InboxDecision(rawValue: choice) }

    /// Anteil der Antwort `key`, 0 ohne Angabe.
    public func share(_ key: String) -> Double { min(1, max(0, probabilities[key] ?? 0)) }

    /// Anteil der gewählten Antwort in Prozent, nil ohne Verteilung.
    public var percent: Int? {
        guard let value = probabilities[choice] else { return nil }
        return Int((min(1, max(0, value)) * 100).rounded())
    }

    /// „72 %“ bzw. leer ohne Verteilung.
    public var percentLabel: String { percent.map { "\($0) %" } ?? "" }

    /// Für VoiceOver: „Vorschlag: Stapel, 72 Prozent“.
    public var spokenLabel: String {
        percent.map { "Vorschlag: \(label), \($0) Prozent" } ?? "Vorschlag: \(label)"
    }
}

/// „Heute x von y gesichtet“ und die letzte Entscheidung von heute.
public struct InboxToday: Decodable, Equatable, Sendable {
    public var seen: Int
    public var total: Int
    public var last: ReadingDocRef?
}

/// `GET /api/lesen/eingang?gruppe=`
public struct ReadingInboxModel: Decodable, Equatable, Sendable {
    /// Oberste Karte, nil = „Eingang leer“.
    public var doc: InboxCard?
    /// Die nächsten Karten in der Reihenfolge des Eingangs (höchstens `APP_CARDS` auf dem Server);
    /// leer bei älteren Servern.
    public var next: [InboxCard]
    /// Dokumente im Eingang (mit Filter).
    public var left: Int
    /// Mehr als eine Karte: gestapelter Look.
    public var more: Bool
    public var today: InboxToday
    /// Rückgängig der letzten Entscheidung von heute („↶ Rückgängig“, Z).
    public var undo: UndoAction?
    public let filter: ReadingGroupFilter
    public let groups: [ReadingGroup]
    /// Dokumente ohne Feed im Eingang.
    public let noFeedCount: Int
    /// Chips zeigen, wenn es Gruppen gibt oder ein Filter aktiv ist.
    public let showGroups: Bool
    /// „Ingest“ geht für die oberste Karte.
    public var vault: Bool
    /// „Ingest“ gibt es überhaupt (ohne Blick auf die Karte); nil bei älteren Servern.
    public let vaultEnabled: Bool?

    enum CodingKeys: String, CodingKey {
        case doc, next, left, more, today, undo, filter, groups, noFeedCount, showGroups, vault, vaultEnabled
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        doc = try c.decodeIfPresent(InboxCard.self, forKey: .doc)
        next = try c.decodeIfPresent([InboxCard].self, forKey: .next) ?? []
        left = try c.decode(Int.self, forKey: .left)
        more = try c.decode(Bool.self, forKey: .more)
        today = try c.decode(InboxToday.self, forKey: .today)
        undo = try c.decodeIfPresent(UndoAction.self, forKey: .undo)
        filter = try c.decode(ReadingGroupFilter.self, forKey: .filter)
        groups = try c.decode([ReadingGroup].self, forKey: .groups)
        noFeedCount = try c.decode(Int.self, forKey: .noFeedCount)
        showGroups = try c.decode(Bool.self, forKey: .showGroups)
        vault = try c.decode(Bool.self, forKey: .vault)
        vaultEnabled = try c.decodeIfPresent(Bool.self, forKey: .vaultEnabled)
    }

    /// „Heute 1 von 2 gesichtet“
    public var progressLabel: String { "Heute \(today.seen) von \(today.total) gesichtet" }

    /// Gesichteter Anteil von heute, 0…1 (0 ohne Karten).
    public var progress: Double {
        today.total > 0 ? min(1, max(0, Double(today.seen) / Double(today.total))) : 0
    }

    /// „Ingest“ für `card`: nie aus einem Feed „nur lesen“.
    public func canFile(_ card: InboxCard) -> Bool {
        (vaultEnabled ?? vault) && !card.doc.isReadOnly
    }
}

// MARK: Stapel

/// Dokument auf dem Stapel mit Restzeit (`stackItemJson`).
@dynamicMemberLookup
public struct StackItem: Decodable, Equatable, Identifiable, Sendable {
    public var doc: ReadingDoc
    /// Restzeit in Minuten, nil ohne Lesezeit.
    public let remaining: Int?
    /// Angefangen („Weiterlesen“).
    public let started: Bool
    /// Stand des Ingest-Entwurfs (`bereit`, `entwirft` …), nil ohne Entwurf oder ohne Ingest.
    public var ingest: String?

    public var id: String { doc.id }

    public subscript<T>(dynamicMember keyPath: KeyPath<ReadingDoc, T>) -> T { doc[keyPath: keyPath] }

    /// Meta wie im Web: „Weiterlesen · noch 8 Min. · Blatt“ bzw. „7 Min. · Zeit“.
    public var meta: String {
        var parts: [String?] = []
        if started { parts.append("Weiterlesen") }
        if let remaining { parts.append("\(started ? "noch " : "")\(remaining) Min.") }
        parts.append(doc.site)
        return CockpitFormat.meta(parts)
    }

    enum CodingKeys: String, CodingKey { case remaining, started, ingest }

    public init(from decoder: Decoder) throws {
        doc = try ReadingDoc(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        remaining = try c.decodeIfPresent(Int.self, forKey: .remaining)
        started = try c.decodeIfPresent(Bool.self, forKey: .started) ?? doc.isStarted
        ingest = try? c.decodeIfPresent(String.self, forKey: .ingest)
    }
}

/// Sortierung ohne Zeitfenster: `passt` (Passt jetzt), `neu` (Neueste), `kurz` (Kürzeste).
public struct StackSort: Decodable, Equatable, Hashable, Sendable {
    public let key: String
    public let label: String
}

/// Zeitfenster: „x von y Min.“, „n weitere warten“; `fits == false`: „Nichts passt ganz“.
public struct StackWindow: Decodable, Equatable, Sendable {
    public let used: Int
    public let of: Int
    public let more: Int
    public let fits: Bool
}

/// `GET /api/lesen/stapel?zeit=&sort=&gruppe=`
public struct ReadingStackModel: Decodable, Equatable, Sendable {
    /// Zeitfenster in Minuten, nil = alle.
    public let zeit: Int?
    public let sort: String
    /// 5, 15, 30, 60
    public let windows: [Int]
    public let sorts: [StackSort]
    public let filter: ReadingGroupFilter
    public let groups: [ReadingGroup]
    public let showGroups: Bool
    /// Alles auf dem Stapel (mit Gruppenfilter).
    public var count: Int
    public var items: [StackItem]
    public let window: StackWindow?
    /// Ingest geht.
    public let vault: Bool
    /// Ingest ist eingerichtet (dann trägt jeder Eintrag `ingest`); fehlt bei älteren Servern.
    public let ingest: Bool?
    /// Claude ist angebunden: „Ingest entwerfen“ geht.
    public let ingestAvailable: Bool?
    /// Gelesen, wartet unter „Weiter“ auf die Entscheidung (nicht in `items`).
    public let decide: Int?
}

// MARK: Leseansicht

/// Ein Stück Text eines Blocks mit Auszeichnung. `start` ist die Stelle im Lesetext (UTF-16);
/// `text` ist genau so lang wie das Stück dort (Leerraum als Leerzeichen). Läufe mit `extra`
/// (`"\n"` für `<br>`, `"\t"` zwischen Tabellenzellen) stehen nicht im Lesetext.
public struct ReaderRun: Decodable, Equatable, Hashable, Sendable {
    public let text: String
    public let start: Int
    public let bold: Bool
    public let italic: Bool
    public let code: Bool
    public let strike: Bool
    /// Ziel eines Links (absolut).
    public let link: String?
    public let extra: Bool

    public init(text: String, start: Int, bold: Bool = false, italic: Bool = false, code: Bool = false, strike: Bool = false, link: String? = nil, extra: Bool = false) {
        self.text = text
        self.start = start
        self.bold = bold
        self.italic = italic
        self.code = code
        self.strike = strike
        self.link = link
        self.extra = extra
    }

    enum CodingKeys: String, CodingKey { case text, start, bold, italic, code, strike, link, extra }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        start = try c.decode(Int.self, forKey: .start)
        bold = try c.decodeIfPresent(Bool.self, forKey: .bold) ?? false
        italic = try c.decodeIfPresent(Bool.self, forKey: .italic) ?? false
        code = try c.decodeIfPresent(Bool.self, forKey: .code) ?? false
        strike = try c.decodeIfPresent(Bool.self, forKey: .strike) ?? false
        link = try c.decodeIfPresent(String.self, forKey: .link)
        extra = try c.decodeIfPresent(Bool.self, forKey: .extra) ?? false
    }

    /// Länge im Lesetext (UTF-16), 0 für `extra`.
    public var length: Int { extra ? 0 : text.utf16.count }
}

/// Art eines Blocks; Unbekanntes zeigt die App als Absatz.
public enum ReaderBlockKind: String, Sendable {
    case heading, paragraph, listItem, quote, code, caption, row, image, rule
}

/// Block des Lesetexts (src/lesen/blocks.js). `start`/`end`: erstes sichtbares Zeichen und
/// dahinter, als UTF-16-Stellen im Lesetext wie die Lesestelle.
public struct ReaderBlock: Decodable, Equatable, Hashable, Sendable {
    public let kind: ReaderBlockKind
    public let start: Int
    public let end: Int
    public let runs: [ReaderRun]
    /// Überschrift 1…6.
    public let level: Int?
    /// Listenpunkt: nummeriert, Tiefe ab 1, Nummer.
    public let ordered: Bool?
    public let depth: Int?
    public let number: Int?
    /// Block in einem Zitat, der selbst kein Zitat ist.
    public let quoted: Bool
    /// Tabellenzeile mit Kopfzellen.
    public let header: Bool
    /// Bild: Adresse des Originals (direkt laden) und Beschreibung.
    public let src: String?
    public let alt: String?

    public init(kind: ReaderBlockKind, start: Int, end: Int, runs: [ReaderRun], level: Int? = nil, ordered: Bool? = nil, depth: Int? = nil, number: Int? = nil, quoted: Bool = false, header: Bool = false, src: String? = nil, alt: String? = nil) {
        self.kind = kind
        self.start = start
        self.end = end
        self.runs = runs
        self.level = level
        self.ordered = ordered
        self.depth = depth
        self.number = number
        self.quoted = quoted
        self.header = header
        self.src = src
        self.alt = alt
    }

    enum CodingKeys: String, CodingKey { case kind, start, end, runs, level, ordered, depth, number, quoted, header, src, alt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = ReaderBlockKind(rawValue: try c.decode(String.self, forKey: .kind)) ?? .paragraph
        start = try c.decode(Int.self, forKey: .start)
        end = try c.decode(Int.self, forKey: .end)
        runs = try c.decodeIfPresent([ReaderRun].self, forKey: .runs) ?? []
        level = try c.decodeIfPresent(Int.self, forKey: .level)
        ordered = try c.decodeIfPresent(Bool.self, forKey: .ordered)
        depth = try c.decodeIfPresent(Int.self, forKey: .depth)
        number = try c.decodeIfPresent(Int.self, forKey: .number)
        quoted = try c.decodeIfPresent(Bool.self, forKey: .quoted) ?? false
        header = try c.decodeIfPresent(Bool.self, forKey: .header) ?? false
        src = try c.decodeIfPresent(String.self, forKey: .src)
        alt = try c.decodeIfPresent(String.self, forKey: .alt)
    }

    /// Text, wie die App ihn zeigt: alle Läufe hintereinander, auch `extra`.
    public var displayText: String { runs.map(\.text).joined() }

    /// Stelle im Lesetext zu einer Stelle (UTF-16) in `displayText`, für die Lesestelle. Jeder Lauf
    /// zählt ab seiner eigenen `start` (zusammengefasster Leerraum lässt Lücken), `extra`-Läufe
    /// haben keine Länge. Genau zwischen zwei Läufen gilt der Anfang des nächsten.
    public func documentOffset(atDisplay offset: Int) -> Int {
        var local = 0
        var previousEnd: Int?
        for run in runs {
            let count = run.text.utf16.count
            if offset <= local { return run.start }
            if offset < local + count {
                return run.start + (run.extra ? 0 : offset - local)
            }
            local += count
            if !run.extra { previousEnd = run.start + count }
        }
        return previousEnd ?? start
    }

    /// Stelle in `displayText` (UTF-16) zu einer Stelle im Lesetext; in einer Lücke (zusammengefasster
    /// Leerraum) der Anfang des nächsten Laufs. Genau am Ende eines Laufs gilt der
    /// Anfang des nächsten (hinter einem Tab oder Umbruch). nil außerhalb des Blocks.
    public func displayOffset(atDocument offset: Int) -> Int? {
        guard offset >= start, offset <= end else { return nil }
        var local = 0
        for run in runs {
            let count = run.text.utf16.count
            if !run.extra {
                if offset < run.start { return local }
                if offset < run.start + count { return local + (offset - run.start) }
            }
            local += count
        }
        return local
    }

    /// Index des Blocks, in dem `offset` liegt (zwischen Blöcken: der nächste danach).
    public static func index(containing offset: Int, in blocks: [ReaderBlock]) -> Int? {
        if let index = blocks.firstIndex(where: { offset >= $0.start && offset < $0.end }) { return index }
        return blocks.firstIndex { $0.start >= offset }
    }
}

/// Dokumente je Bereich (Eingang, Stapel, Archiv, Abgelegt, Weg).
public struct ReadingCounts: Decodable, Equatable, Sendable {
    public var eingang: Int
    public var stapel: Int
    public var archiv: Int
    public var abgelegt: Int
    public var weg: Int
}

/// Eintrag der Stapel-Liste neben dem Text (höchstens 30), das offene mit `current`.
public struct ReaderStackEntry: Decodable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let title: String?
    public let url: String
    public let site: String?
    public let progress: Double
    public let readingMinutes: Int
    /// „noch 8 min“, „gelesen“ oder leer.
    public let rest: String
    public let started: Bool
    public let current: Bool

    public var displayTitle: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? url }
}

/// Knöpfe nach dem Lesen: „Fertig, weg“, „Ingest entwerfen“, „Zurück auf den Stapel“.
public struct ReaderDecisions: Decodable, Equatable, Sendable {
    public let fertig: Bool
    public let vault: Bool
    public let zurueck: Bool

    public init(fertig: Bool, vault: Bool, zurueck: Bool) {
        self.fertig = fertig
        self.vault = vault
        self.zurueck = zurueck
    }

    /// Wie `decisions` in src/lesen/doc.js.
    public static func of(status: ReadingStatus, vault: Bool) -> ReaderDecisions {
        ReaderDecisions(fertig: status != .gone, vault: vault, zurueck: [.archive, .filed, .gone].contains(status))
    }
}

/// Dokument der Leseansicht mit Restzeit.
@dynamicMemberLookup
public struct ReaderDoc: Decodable, Equatable, Sendable {
    public var doc: ReadingDoc
    /// „noch 8 min“, „gelesen“ oder leer (ohne Lesezeit).
    public var rest: String
    public var remaining: Int?

    public subscript<T>(dynamicMember keyPath: KeyPath<ReadingDoc, T>) -> T { doc[keyPath: keyPath] }

    public subscript<T>(dynamicMember keyPath: WritableKeyPath<ReadingDoc, T>) -> T {
        get { doc[keyPath: keyPath] }
        set { doc[keyPath: keyPath] = newValue }
    }

    enum CodingKeys: String, CodingKey { case rest, remaining }

    public init(from decoder: Decoder) throws {
        doc = try ReadingDoc(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rest = try c.decodeIfPresent(String.self, forKey: .rest) ?? ""
        remaining = try c.decodeIfPresent(Int.self, forKey: .remaining)
    }
}

/// `GET /api/lesen/doc?id=`
public struct ReadingDocModel: Decodable, Equatable, Sendable {
    public var doc: ReaderDoc
    /// Gespeicherte Lesestelle.
    public let anchor: Int
    /// Erstes sichtbares Zeichen ab `anchor` (Sprungmarke „Weiterlesen“).
    public let weiter: Int
    public let blocks: [ReaderBlock]
    public var counts: ReadingCounts
    public let stack: [ReaderStackEntry]
    /// Aus welchem Bereich das Dokument kommt (`eingang`, `stapel`), sonst nil.
    public let nav: String?
    public let vault: Bool
    public var decisions: ReaderDecisions
    /// Ingest: Stand des Entwurfs und ob „Ingest entwerfen“ geht; nil ohne Ingest-Dienst.
    public var ingest: ReaderIngest?

    /// „Ingest entwerfen“ nach dem Lesen: nur mit Ingest-Dienst, ohne ihn kommt nichts in den Vault.
    public var canIngest: Bool { vault && ingest != nil }
}

// MARK: Antworten der Aktionen

/// Dokument in der Antwort einer Aktion (`speichern`, `pdf`, `sortieren`, Entscheidungen).
public struct ReadingActionDoc: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String?
    public let status: ReadingStatus?
}

/// Antwort einer Aktion unter `/aktion/lesen/…`: `ActionResponse` plus `doc` und
/// `progress`.
public struct ReadingActionResponse: ActionReply, Equatable, Sendable {
    public let ok: Bool
    public let message: String
    public let undo: UndoAction?
    public let redirect: String?
    public let doc: ReadingActionDoc?
    public let progress: Double?

    enum CodingKeys: String, CodingKey { case ok, message, undo, redirect, doc, progress }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        message = try c.decodeIfPresent(String.self, forKey: .message) ?? ""
        undo = try c.decodeIfPresent(UndoAction.self, forKey: .undo)
        redirect = try c.decodeIfPresent(String.self, forKey: .redirect)
        doc = try c.decodeIfPresent(ReadingActionDoc.self, forKey: .doc)
        progress = try c.decodeIfPresent(Double.self, forKey: .progress)
    }
}
