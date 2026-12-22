import Foundation

/// `GET /api/erfassen/vorschau?text=`: was beim Absenden entstünde.
public struct CapturePreview: Decodable, Equatable, Sendable {
    /// `note`, `task` oder `article`.
    public let kind: String
    /// „Aufgabe · morgen · Gesundheit · Phönix-Schritt KW 42“
    public let summary: String
    public let title: String?
    public let due: String?
    public let dueLabel: String?
    public let location: TaskLocation?
    public let phoenix: PhoenixMark?
    /// Hinweise, z. B. „#nirgends passt zu keinem Bereich und keinem Projekt.“
    public let notes: [String]

    enum CodingKeys: String, CodingKey { case kind, summary, title, due, dueLabel, location, phoenix, notes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title)
        due = try c.decodeIfPresent(String.self, forKey: .due)
        dueLabel = try c.decodeIfPresent(String.self, forKey: .dueLabel)
        location = try c.decodeIfPresent(TaskLocation.self, forKey: .location)
        phoenix = try c.decodeIfPresent(PhoenixMark.self, forKey: .phoenix)
        notes = try c.decodeIfPresent([String].self, forKey: .notes) ?? []
    }

    /// Unter dem Feld steht nur etwas für Aufgaben und Artikel.
    public var isShown: Bool { kind == "task" || kind == "article" }
    /// Zeile wie im Web: Zusammenfassung, dahinter die Hinweise.
    public var line: String { notes.isEmpty ? summary : "\(summary) · \(notes.joined(separator: " "))" }
}
