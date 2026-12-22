import Foundation

/// Markdown aus Antworten von Claude als Baum wie bei Notizen (`NoteBlock`), damit die Notizansicht
/// ihn zeichnet. Die Regeln folgen `parseMarkdown` in src/web/markdown-render.js; der Server schickt
/// diese Texte roh.
/// shortcut: Ob das Ziel eines Wikilinks existiert, weiß erst die Notizseite; besser, sobald der Server den Baum mitschickt.
enum NoteMarkdown {
    static func parse(_ text: String) -> [NoteBlock] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var out: [NoteBlock] = []
        var paragraph: [String] = [], quote: [String] = []
        var list: NoteList?
        func flush() {
            if !paragraph.isEmpty { out.append(.paragraph(joined(paragraph))) }
            if let list { out.append(.list(list)) }
            if !quote.isEmpty { out.append(callout(quote) ?? .quote(joined(quote))) }
            paragraph = []
            quote = []
            list = nil
        }
        var i = 0
        while i < lines.count {
            let line = lines[i]
            i += 1
            if let fence = groups(fencePattern, line) {
                flush()
                var code: [String] = []
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence[1]) {
                    code.append(lines[i])
                    i += 1
                }
                i += 1
                out.append(.code(lang: fence[2].isEmpty ? nil : fence[2], text: code.joined(separator: "\n")))
            } else if let heading = groups(headingPattern, line) {
                flush()
                out.append(.heading(level: heading[1].count, id: "h-\(out.count)", content: inline(heading[2])))
            } else if groups(rulePattern, line) != nil {
                flush()
                out.append(.rule)
            } else if line.contains("|"), i < lines.count, lines[i].contains("|"), groups(tableRulePattern, lines[i]) != nil {
                flush()
                let align = cells(lines[i])
                var rows: [[String]] = []
                i += 1
                while i < lines.count, lines[i].contains("|") {
                    rows.append(cells(lines[i]))
                    i += 1
                }
                out.append(table(head: cells(line), align: align, rows: rows))
            } else if let item = groups(itemPattern, line) {
                let ordered = item[2].first?.isNumber == true
                if list?.ordered != ordered {
                    flush()
                    list = NoteList(ordered: ordered, items: [])
                }
                let depth = min(4, item[1].replacingOccurrences(of: "\t", with: "  ").count / 2)
                let box = ordered ? nil : groups(boxPattern, item[3])
                let task = box.map { NoteCheckbox(done: $0[1] != " ", n: nil, line: nil) }
                list?.items.append(NoteListItem(depth: depth, task: task, content: inline(box?[2] ?? item[3])))
            } else if let quoted = groups(quotePattern, line) {
                if quote.isEmpty { flush() }
                quote.append(quoted[1])
            } else if line.allSatisfy(\.isWhitespace) {
                flush()
            } else {
                if paragraph.isEmpty { flush() }
                paragraph.append(line.trimmingCharacters(in: .whitespaces))
            }
        }
        flush()
        return out
    }

    // MARK: Blöcke

    /// Callout einer Art (`note`, `tip`, `warning` …) mit Titel.
    static func callout(kind: String, title: String?, children: [NoteBlock]) -> NoteBlock {
        let (family, label): (CalloutFamily, String) = switch kind {
        case "tip", "hint", "important", "success", "check", "done": (.ok, "Tipp")
        case "warning", "caution", "attention", "question", "help", "faq": (.warn, "Achtung")
        case "failure", "fail", "missing", "danger", "error", "bug": (.bad, "Fehler")
        case "example", "quote", "cite": (.plain, "Beispiel")
        default: (.info, "Hinweis")
        }
        return .callout(NoteCallout(kind: kind, family: family, label: label, title: inline(title ?? label), foldable: false, open: true, children: children))
    }

    private static func callout(_ quote: [String]) -> NoteBlock? {
        guard let head = groups(calloutPattern, quote[0]) else { return nil }
        return callout(kind: head[1].lowercased(), title: head[2].isEmpty ? nil : head[2], children: parse(quote.dropFirst().joined(separator: "\n")))
    }

    private static func table(head: [String], align: [String], rows: [[String]]) -> NoteBlock {
        let row = { (cells: [String]) in head.indices.map { $0 < cells.count ? inline(cells[$0]) : [] } }
        return .table(NoteTable(
            align: align.map { $0.hasSuffix(":") ? ($0.hasPrefix(":") ? .center : .trailing) : nil },
            head: row(head),
            rows: rows.map(row)
        ))
    }

    /// Zellen einer Tabellenzeile; `|` in Code und Wikilinks trennt nicht, `\|` ist ein Strich.
    private static func cells(_ line: String) -> [String] {
        var text = line.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("|") { text.removeFirst() }
        if text.hasSuffix("|"), !text.hasSuffix("\\|") { text.removeLast() }
        var out: [String] = [], current = "", code = false, links = 0
        for c in text {
            let last = current.last
            switch c {
            case "|" where last == "\\":
                current.removeLast()
                current.append(c)
            case "|" where !code && links == 0:
                out.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
            default:
                if c == "`" { code.toggle() }
                if !code, c == "[", last == "[" { links += 1 }
                if !code, c == "]", last == "]", links > 0 { links -= 1 }
                current.append(c)
            }
        }
        return out + [current.trimmingCharacters(in: .whitespaces)]
    }

    // MARK: Zeile

    private static func joined(_ lines: [String]) -> [NoteInline] {
        Array(lines.map(inline).joined(separator: [.lineBreak]))
    }

    /// Code, Wikilinks, Bilder und Links, nackte Adressen, fett, kursiv (zweimal), durchgestrichen, markiert, #tag.
    private static let inlinePattern = regex([
        #"`([^`]+)`"#,
        #"(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"#,
        #"(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)"#,
        #"(https?://[^\s<>"')\]]+)"#,
        #"\*\*(.+?)\*\*"#,
        #"(?<![*\w])\*(?=[^*\s])([^*]+)\*"#,
        #"(?<!\w)_(?=[^_\s])([^_]+)_(?!\w)"#,
        #"~~([^~]+)~~"#,
        #"==([^=]+)=="#,
        #"(?<!\S)#([\p{L}\p{N}_/-]+)"#,
    ].joined(separator: "|"))

    static func inline(_ text: String) -> [NoteInline] {
        let source = text as NSString
        var out: [NoteInline] = []
        var end = 0
        for match in inlinePattern.matches(in: text, range: NSRange(location: 0, length: source.length)) {
            func group(_ n: Int) -> String? {
                match.range(at: n).location == NSNotFound ? nil : source.substring(with: match.range(at: n))
            }
            if match.range.location > end { out.append(.text(source.substring(with: NSRange(location: end, length: match.range.location - end)))) }
            end = match.range.location + match.range.length
            if let code = group(1) {
                out.append(.code(code))
            } else if let target = group(3) {
                out.append(wikilink(target, label: group(4), embed: group(2) == "!"))
            } else if let label = group(6), let target = group(7) {
                out.append(link(target, label: label))
            } else if let url = group(8) {
                out.append(.url(url))
            } else if let tag = group(14) {
                out.append(.tag(tag))
            } else {
                let styles: [(Int, NoteTextStyle)] = [(9, .bold), (10, .italic), (11, .italic), (12, .strike), (13, .mark)]
                for (n, style) in styles {
                    if let inner = group(n) { out.append(.styled(style, inline(inner))) }
                }
            }
        }
        if end < source.length { out.append(.text(source.substring(from: end))) }
        return out
    }

    /// `[[pfad#Überschrift|Titel]]`; Einbettungen und Verweise ohne Notiz bleiben Text.
    private static func wikilink(_ target: String, label: String?, embed: Bool) -> NoteInline {
        // In Tabellen steht vor dem Strich ein `\`.
        let path = target.prefix { $0 != "#" && $0 != "^" }.trimmingCharacters(in: CharacterSet(charactersIn: " \\/"))
        guard !embed, !path.isEmpty else { return .text(label ?? target) }
        return .wikilink(NoteWikilink(note: path.lowercased().hasSuffix(".md") ? path : "\(path).md", text: label ?? CaptureText.noteLabel(path: path)))
    }

    /// Nach außen nur http(s), `.md` ist eine Notiz, alles andere bleibt Text.
    private static func link(_ target: String, label: String) -> NoteInline {
        let label = label.isEmpty ? target : label
        if ["http://", "https://"].contains(where: target.lowercased().hasPrefix) { return .link(url: target, text: label) }
        let path = target.removingPercentEncoding ?? target
        return path.lowercased().hasSuffix(".md") ? wikilink(path, label: label, embed: false) : .text(label)
    }

    // MARK: Muster

    private static let fencePattern = regex(#"^\s*(```|~~~)\s*([\w+-]*)"#)
    private static let headingPattern = regex(#"^(#{1,6})\s+(.+?)\s*#*\s*$"#)
    private static let rulePattern = regex(#"^\s*([-*_])(\s*\1){2,}\s*$"#)
    private static let tableRulePattern = regex(#"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$"#)
    private static let itemPattern = regex(#"^(\s*)([-*+]|\d+[.)])\s+(.*)$"#)
    private static let boxPattern = regex(#"^\[([ xX])\]\s?(.*)$"#)
    private static let quotePattern = regex(#"^\s*>\s?(.*)$"#)
    private static let calloutPattern = regex(#"^\s*\[!([\w-]+)\][+-]?\s*(.*)$"#)

    private static func regex(_ pattern: String) -> NSRegularExpression {
        // Feste Muster aus dieser Datei; ein Tippfehler fällt im ersten Test auf.
        try! NSRegularExpression(pattern: pattern)
    }

    /// Gruppen des ersten Treffers (0 = alles), nil ohne Treffer.
    private static func groups(_ pattern: NSRegularExpression, _ text: String) -> [String]? {
        guard let match = pattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } ?? "" }
    }
}
