import Foundation

// Modelle für `GET /api/fragen` und `GET /api/fragen?id=…` (src/fragen/page.js): Fragen an den
// Vault, Skills aus dem Vault und die Bausteine einer Antwort (src/fragen/ui.js).

/// Start von „Fragen“: Skills und Gespräche.
public struct AskOverview: Decodable, Equatable, Sendable {
    /// Grund, warum Fragen gerade nicht geht.
    public let missing: String?
    /// Leer bei älteren Servern.
    public let skills: [AskSkill]
    public let threads: [AskThreadSummary]

    enum CodingKeys: String, CodingKey { case missing, skills, threads }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        missing = try c.decodeIfPresent(String.self, forKey: .missing)
        skills = try c.decodeIfPresent([AskSkill].self, forKey: .skills) ?? []
        threads = try c.decodeIfPresent([AskThreadSummary].self, forKey: .threads) ?? []
    }
}

public struct AskSkill: Decodable, Equatable, Hashable, Identifiable, Sendable {
    public let name: String
    public let title: String
    public let subtitle: String?
    /// Gleich auf dem Start zeigen; der Rest steht unter „Weitere Skills“.
    public let main: Bool?
    /// Was dem Skill hier fehlt („Braucht hier nicht Vorhandenes: Mail“).
    public let limits: String?

    public var id: String { name }

    public func matches(_ search: String) -> Bool {
        search.isEmpty || [title, name, subtitle ?? ""].contains { $0.localizedStandardContains(search) }
    }
}

public struct AskSkillRef: Decodable, Equatable, Sendable {
    public let name: String
    public let title: String
}

public struct AskThreadSummary: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let updatedAt: String?
    public let busy: Bool
    public let skill: AskSkillRef?
}

struct AskThreadReply: Decodable {
    let thread: AskThread
}

public struct AskThread: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let busy: Bool
    public let canCrystallize: Bool?
    /// Der Index ist die Nummer (`turn`) in den Aktionen.
    public let turns: [AskTurn]
}

public enum AskTurn: Decodable, Equatable, Sendable {
    case question(AskQuestion)
    case answer(AskAnswer)

    enum CodingKeys: String, CodingKey { case role }

    public init(from decoder: Decoder) throws {
        let role = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .role)
        self = role == "du" ? .question(try AskQuestion(from: decoder)) : .answer(try AskAnswer(from: decoder))
    }
}

public struct AskQuestion: Decodable, Equatable, Sendable {
    /// Leer, wenn nur ein Skill gestartet wurde.
    public let text: String
    public let web: Bool?
    public let skill: AskSkillRef?
}

public struct AskAnswer: Decodable, Equatable, Sendable {
    public struct Source: Decodable, Equatable, Sendable {
        public let title: String
        public let url: String
    }

    private struct Step: Decodable { let text: String }

    /// `wartet`, `denkt`, `fertig`, `fehler`.
    public let status: String
    public let error: String?
    /// Der Index ist die Nummer (`block`) in den Aktionen.
    public let blocks: [AskBlock]
    public let followups: [String]
    public let web: [Source]
    public let read: [NoteRef]
    public let created: [NoteRef]
    /// Pfad der Notiz nach „Als Notiz speichern“.
    public let saved: String?
    /// So viele Notizen hat Claude bisher gelesen.
    public let progress: Int?
    /// Was Claude gerade tut (letzte Zeile des Worklogs).
    public let step: String?
    /// Noch offene Vorschläge; nil bei älteren Servern, die keine Auswahl annehmen.
    public let open: Int?

    enum CodingKeys: String, CodingKey { case status, error, blocks, followups, web, read, created, saved, progress, worklog, open }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try c.decode(String.self, forKey: .status)
        error = try c.decodeIfPresent(String.self, forKey: .error)
        blocks = try c.decodeIfPresent([AskBlock].self, forKey: .blocks) ?? []
        followups = try c.decodeIfPresent([String].self, forKey: .followups) ?? []
        web = try c.decodeIfPresent([Source].self, forKey: .web) ?? []
        read = try c.decodeIfPresent([NoteRef].self, forKey: .read) ?? []
        created = try c.decodeIfPresent([NoteRef].self, forKey: .created) ?? []
        saved = try c.decodeIfPresent(String.self, forKey: .saved)
        progress = try c.decodeIfPresent(Int.self, forKey: .progress)
        step = try c.decodeIfPresent([Step].self, forKey: .worklog)?.last?.text
        open = try c.decodeIfPresent(Int.self, forKey: .open)
    }

    public var isBusy: Bool { ["wartet", "denkt"].contains(status) }

    /// Alle Vorschläge mit ihrer Nummer, in der Reihenfolge der Antwort.
    public var proposals: [(block: Int, proposal: AskProposal)] {
        blocks.enumerated().compactMap { index, block in
            if case .proposal(let proposal) = block { (index, proposal) } else { nil }
        }
    }

    /// Claude verlinkt manchmal nur mit dem Namen: dann der Pfad einer Notiz dieser Antwort, die so heißt.
    public func resolve(_ path: String) -> String {
        guard !path.contains("/") else { return path }
        let known = (created + read).map(\.path) + blocks.flatMap { block in
            if case .notes(_, let items) = block { items.compactMap(\.path) } else { [String]() }
        }
        return known.first { $0.hasSuffix("/\(path)") } ?? path
    }
}

// MARK: Bausteine

/// Ein Baustein einer Antwort. Unbekannte und kaputte werden `unknown` und behalten ihren Platz,
/// weil die Aktionen über den Index gehen.
public enum AskBlock: Decodable, Equatable, Sendable {
    /// Text, Tabelle oder Hinweis, gezeichnet wie in einer Notiz.
    case note(title: String?, [NoteBlock])
    case notes(title: String?, [AskItem])
    /// `done`: Zeilen (Index), die schon Aufgaben in Zunder sind.
    case checklist(title: String?, [AskItem], done: [Int])
    case timeline(title: String?, [AskItem])
    case stats([AskItem])
    case chart(title: String?, unit: String?, [AskBar])
    case quote(text: String, path: String?, source: String?)
    case proposal(AskProposal)
    case unknown

    enum CodingKeys: String, CodingKey { case type, markdown, title, items, columns, rows, unit, bars, text, path, source, tone, done }

    public init(from decoder: Decoder) {
        self = (try? Self.known(decoder)) ?? .unknown
    }

    private static func known(_ decoder: Decoder) throws -> AskBlock {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        // Nur bei Bausteinen mit Überschrift Text; ein Vorschlag hat keine.
        let title = try c.decodeIfPresent(String.self, forKey: .title)
        func items() throws -> [AskItem] { try c.decode([AskItem].self, forKey: .items) }
        switch type {
        case "text":
            return .note(title: nil, NoteMarkdown.parse(try c.decode(String.self, forKey: .markdown)))
        case "table":
            let cell = { (text: String) in [NoteInline.text(text)] }
            let rows = try c.decode([[String]].self, forKey: .rows)
            return .note(title: title, [.table(NoteTable(align: [], head: try c.decode([String].self, forKey: .columns).map(cell), rows: rows.map { $0.map(cell) }))])
        case "callout":
            let kind = switch try c.decodeIfPresent(String.self, forKey: .tone) {
            case "warnung": "warning"
            case "tipp": "tip"
            default: "note"
            }
            return .note(title: nil, [NoteMarkdown.callout(kind: kind, title: title, children: NoteMarkdown.parse(try c.decode(String.self, forKey: .text)))])
        case "notes": return .notes(title: title, try items())
        case "checklist": return .checklist(title: title, try items(), done: try c.decodeIfPresent([Int].self, forKey: .done) ?? [])
        case "timeline": return .timeline(title: title, try items())
        case "stats": return .stats(try items())
        case "chart": return .chart(title: title, unit: try c.decodeIfPresent(String.self, forKey: .unit), try c.decode([AskBar].self, forKey: .bars))
        case "quote": return .quote(text: try c.decode(String.self, forKey: .text), path: try c.decodeIfPresent(String.self, forKey: .path), source: try c.decodeIfPresent(String.self, forKey: .source))
        case "proposal": return .proposal(try AskProposal(from: decoder))
        default: return .unknown
        }
    }
}

/// Zeile eines Bausteins; je nach Art sind andere Felder gesetzt.
public struct AskItem: Decodable, Equatable, Sendable {
    public let path: String?
    public let title: String?
    /// Notizen: warum sie passt.
    public let why: String?
    /// Checkliste und Zeitleiste.
    public let text: String?
    /// Zeitleiste: `JJJJ-MM-TT` oder `JJJJ-MM`.
    public let date: String?
    /// Kennzahl.
    public let label: String?
    public let value: String?
    public let hint: String?
}

public struct AskBar: Decodable, Equatable, Sendable {
    public let label: String
    public let value: Double
}

/// Vorgeschlagene Änderung am Vault; geschrieben wird erst mit „übernehmen“.
public struct AskProposal: Decodable, Equatable, Sendable {
    public enum Action: String, Decodable, Sendable {
        case append, replace, create, frontmatter
    }

    public struct Field: Decodable, Equatable, Sendable {
        public let key: String
        public let value: String?
        public let values: [String]?
    }

    public struct Applied: Decodable, Equatable, Sendable {
        public let path: String?
    }

    public let action: Action
    public let path: String?
    public let heading: String?
    public let text: String?
    public let oldText: String?
    public let newText: String?
    public let folder: String?
    public let name: String?
    public let set: [Field]?
    public let why: String?
    public let applied: Applied?
    public let dismissed: Bool?
    /// Woran das letzte Übernehmen scheiterte.
    public let error: String?

    enum CodingKeys: String, CodingKey {
        case action, path, heading, text, folder, name, set, why, applied, dismissed, error
        case oldText = "old_text"
        case newText = "new_text"
    }

    /// Weder übernommen noch verworfen.
    public var isOpen: Bool { applied == nil && dismissed != true }

    public var label: String {
        switch action {
        case .append: "Anhängen"
        case .replace: "Ersetzen"
        case .create: "Neue Notiz"
        case .frontmatter: "Eigenschaften"
        }
    }

    /// Notiz, um die es geht; bei einer neuen der künftige Pfad.
    public var target: String { path ?? "\(folder ?? "")/\(name ?? "").md" }

    /// Was wegfällt; nur beim Ersetzen.
    public var before: String? { action == .replace ? oldText : nil }

    /// Was danach dasteht.
    public var after: String {
        switch action {
        case .append, .create: return text ?? ""
        case .replace: return newText.flatMap { $0.isEmpty ? nil : $0 } ?? "(entfernen)"
        case .frontmatter:
            return (set ?? []).map { field in
                let value = field.values.map { "[\($0.joined(separator: ", "))]" } ?? field.value ?? ""
                return "\(field.key): \(value.isEmpty ? "(entfernen)" : value)"
            }.joined(separator: "\n")
        }
    }
}

// MARK: Aktionen

public enum AskAction {
    public static let ask = "/aktion/fragen/frage"
    public static let apply = "/aktion/fragen/uebernehmen"
    public static let dismiss = "/aktion/fragen/verwerfen"
    public static let saveNote = "/aktion/fragen/notiz"
    public static let makeTasks = "/aktion/fragen/aufgaben"
    public static let retry = "/aktion/fragen/wiederholen"
    public static let delete = "/aktion/fragen/loeschen"
}

/// Antwort von `/aktion/fragen/frage`: das Gespräch, in dem die Frage steht.
struct AskReply: ActionReply, Sendable {
    let ok: Bool
    let message: String
    let id: String
}
