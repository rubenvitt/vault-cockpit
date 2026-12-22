import CockpitShared
import SwiftUI

// Prüfansicht, aufs Relevante geschnitten: oben, was der Text für dich Neues bringt und wo er dein
// Wiki berührt, darunter nur die offenen Entscheidungen als Karten („Aufnehmen“/„Weglassen“),
// die Routine (Vorausgewähltes, Source-Page, alle Kernaussagen) als zugeklappte Zeilen. Die feste
// Leiste unten („Übernehmen & weiter“, „Ohne Wiki“) baut `IngestReviewScreen`.

// MARK: Kopf

/// Fortschritt unter den bereiten Entwürfen, Quelle, Titel und die Zahlen, die zählen
/// („2 neu für dich“, „1 Widerspruch“, „3 Wiki-Seiten berührt“).
struct IngestFocusHead: View {
    let doc: IngestDocModel
    let view: IngestDraftView?

    private var meta: String {
        let minutes = doc.ingest?.readingMinutes.flatMap { $0 > 0 ? "\($0) Min." : nil }
        let text = CockpitFormat.meta([doc.ingest?.site, minutes])
        return text.isEmpty ? "Ingest-Entwurf" : text
    }

    private var touched: Int {
        guard let view else { return 0 }
        return view.widerspricht.count + view.bestaetigt.count + view.docktAn.count
    }

    private var chips: [IngestChip] {
        guard let view else { return [] }
        var out: [IngestChip] = []
        if !view.neu.isEmpty { out.append(IngestChip(text: "\(view.neu.count) neu für dich", tone: .accent)) }
        let contra = view.widerspricht.count
        if contra > 0 { out.append(IngestChip(text: contra == 1 ? "1 Widerspruch" : "\(contra) Widersprüche", tone: .warn)) }
        if touched > 0 { out.append(IngestChip(text: touched == 1 ? "1 Wiki-Seite berührt" : "\(touched) Wiki-Seiten berührt", tone: .quiet)) }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if doc.isReady, let position = doc.position, doc.total > 1 {
                IngestProgress(position: position, total: doc.total)
            }
            Text(meta)
                .font(.footnote)
                .foregroundStyle(Theme.text2)
            Text(doc.ingest?.docTitle ?? "Ingest")
                .font(.system(.title2, design: .serif, weight: .semibold))
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            IngestChipRow(chips: chips)
        }
    }
}

/// „1 von 4“ mit Balken.
struct IngestProgress: View {
    let position: Int
    let total: Int

    var body: some View {
        HStack(spacing: 10) {
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.line)
                    Capsule().fill(Theme.accent)
                        .frame(width: proxy.size.width * CGFloat(min(position, total)) / CGFloat(max(total, 1)))
                }
            }
            .frame(height: 4)
            Text("\(position) von \(total)")
                .font(.footnote.monospacedDigit().weight(.semibold))
                .foregroundStyle(Theme.text2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Entwurf \(position) von \(total)")
    }
}

/// Kleine Zahl mit Ton (Pille).
struct IngestChip: Hashable {
    enum Tone { case accent, warn, ok, quiet }
    let text: String
    let tone: Tone

    var foreground: Color {
        switch tone {
        case .accent: Theme.accent
        case .warn: Theme.warn
        case .ok: Theme.ok
        case .quiet: Theme.text2
        }
    }

    var background: Color {
        switch tone {
        case .accent: Theme.accentSoft
        case .warn: Theme.warnSoft
        case .ok: Theme.okSoft
        case .quiet: Theme.surface2
        }
    }
}

/// Pillen nebeneinander, umbrechend.
struct IngestChipRow: View {
    let chips: [IngestChip]

    var body: some View {
        if !chips.isEmpty {
            IngestFlow(spacing: 6) {
                ForEach(chips, id: \.self) { chip in
                    Text(chip.text)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(chip.foreground)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(chip.background, in: Capsule())
                        .fixedSize()
                }
            }
        }
    }
}

/// Einfaches Umbrechen von Pillen (Layout statt verschachtelter Stacks).
struct IngestFlow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var line: CGFloat = 0
        var widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += line + spacing
                x = 0
                line = 0
            }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var line: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += line + spacing
                x = bounds.minX
                line = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}

/// Kleine Überschrift über einem Abschnitt („NEU FÜR DICH“), optional mit Zahl rechts.
struct IngestFocusHeading: View {
    let title: String
    var tint: Color = Theme.text2
    var trailing: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title.uppercased())
                .font(.footnote.weight(.bold))
                .tracking(0.8)
                .foregroundStyle(tint)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
            if let trailing {
                Text(trailing)
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
            }
        }
        .padding(.horizontal, 4)
    }
}

// MARK: Neu für dich

/// „Neu für dich“ als nummerierte Karten; ohne Neues die ersten drei Kernaussagen als „Das Wichtigste“.
struct IngestNewSection: View {
    let view: IngestDraftView

    private var lines: [[NoteInline]] {
        view.neu.isEmpty ? Array(view.kernaussagen.prefix(3)) : view.neu
    }

    var body: some View {
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                IngestFocusHeading(title: view.neu.isEmpty ? "Das Wichtigste" : "Neu für dich", tint: view.neu.isEmpty ? Theme.text2 : Theme.accent)
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text("\(index + 1)")
                            .font(.system(.title3, design: .serif, weight: .bold))
                            .foregroundStyle(Theme.accent)
                            .accessibilityHidden(true)
                        Text(NoteScreenInline.attributed(line, style: NoteScreenTextStyle(textStyle: .body)))
                            .lineSpacing(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
                            .strokeBorder(view.neu.isEmpty ? Theme.line : Theme.accentLine)
                    }
                }
            }
        }
    }
}

// MARK: Berührt dein Wiki

/// Widerspruch, Bestätigung und Andocken als Zeilen mit Symbol; die Seite ist ein Link auf die Notiz.
struct IngestTouchesSection: View {
    let view: IngestDraftView

    private enum Kind {
        case contra, confirm, dock

        var label: String {
            switch self {
            case .contra: "Widerspricht"
            case .confirm: "Bestätigt"
            case .dock: "Dockt an"
            }
        }

        var icon: String {
            switch self {
            case .contra: "exclamationmark"
            case .confirm: "checkmark"
            case .dock: "link"
            }
        }

        var tint: Color {
            switch self {
            case .contra: Theme.warn
            case .confirm: Theme.ok
            case .dock: Theme.text2
            }
        }

        var soft: Color {
            switch self {
            case .contra: Theme.warnSoft
            case .confirm: Theme.okSoft
            case .dock: Theme.surface2
            }
        }
    }

    private struct Row: Identifiable {
        let id: Int
        let kind: Kind
        let ref: IngestDigestRef
    }

    /// Widersprüche zuerst: Die verlangen am ehesten etwas.
    private var rows: [Row] {
        let contra: [(Kind, IngestDigestRef)] = view.widerspricht.map { (.contra, $0) }
        let confirm: [(Kind, IngestDigestRef)] = view.bestaetigt.map { (.confirm, $0) }
        let dock: [(Kind, IngestDigestRef)] = view.docktAn.map { (.dock, $0) }
        return (contra + confirm + dock).enumerated().map { Row(id: $0.offset, kind: $0.element.0, ref: $0.element.1) }
    }

    var body: some View {
        if !rows.isEmpty || !view.hinweise.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                if !rows.isEmpty {
                    IngestFocusHeading(title: "Berührt dein Wiki")
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(rows) { row in
                            if row.id > 0 {
                                Theme.line.frame(height: 0.5).padding(.leading, 58)
                            }
                            touch(row)
                        }
                    }
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
                            .strokeBorder(Theme.line)
                    }
                }
                if !view.hinweise.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(view.hinweise.enumerated()), id: \.offset) { _, line in
                            IngestBullet(content: line, style: NoteScreenTextStyle(textStyle: .footnote, color: Theme.text2))
                        }
                    }
                    .padding(.horizontal, 4)
                }
            }
        }
    }

    private func touch(_ row: Row) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: row.kind.icon)
                .font(.footnote.weight(.bold))
                .foregroundStyle(row.kind.tint)
                .frame(width: 30, height: 30)
                .background(row.kind.soft, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(header(row))
                    .fixedSize(horizontal: false, vertical: true)
                if let text = row.ref.text, !text.isEmpty {
                    Text(NoteScreenInline.attributed(text, style: NoteScreenTextStyle(textStyle: .subheadline)))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let proposal = row.ref.vorschlag, !proposal.isEmpty {
                    Text(IngestRefText.proposal(proposal))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .accessibilityElement(children: .combine)
    }

    /// „Widerspricht Konsumkritik“: Art in ihrer Farbe, die Seite als Link, wenn es sie gibt.
    private func header(_ row: Row) -> AttributedString {
        // Ausdrücklich SwiftUI-Attribute (`font` gäbe es auch in UIKit), wie in `IngestRefText`.
        var kind = AttributedString("\(row.kind.label) ")
        kind.swiftUI.font = .footnote.weight(.semibold)
        kind.swiftUI.foregroundColor = row.kind.tint
        var page = AttributedString(row.ref.page.title)
        page.swiftUI.font = .footnote.weight(.semibold)
        page.swiftUI.foregroundColor = row.ref.page.path == nil ? Theme.text : Theme.accent
        if let path = row.ref.page.path, let url = NoteScreenLink.url(.note(path: path, anchor: nil)) {
            page.link = url
        }
        return kind + page
    }
}

// MARK: Du entscheidest

/// Die offenen Vorschläge als Karten mit „Weglassen“ und „Aufnehmen“. Solange einer
/// offen ist, lässt sich der Entwurf nicht übernehmen.
@MainActor
struct IngestDecisionsSection: View {
    let doc: IngestDocModel
    let view: IngestDraftView
    let store: IngestReviewStore
    let actions: NoteScreenActions
    let openNote: (String) -> Void

    private var pending: [(group: IngestGroup, item: IngestItemView)] {
        doc.pendingGroups.flatMap { group in
            group.items.compactMap { ref -> (group: IngestGroup, item: IngestItemView)? in
                guard let item = view.item(ref.id) else { return nil }
                return (group: group, item: item)
            }
        }
    }

    var body: some View {
        let open = store.undecided.count
        VStack(alignment: .leading, spacing: 10) {
            IngestFocusHeading(title: "Du entscheidest", trailing: pending.isEmpty ? nil : (open == 0 ? "alles entschieden" : "\(open) offen"))
            if pending.isEmpty {
                Text(doc.nothingPendingText)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 4)
            }
            ForEach(pending, id: \.item.id) { entry in
                IngestDecisionCard(
                    item: entry.item,
                    featured: entry.group.featured,
                    selected: store.isSelected(entry.item.id),
                    decided: store.decided.contains(entry.item.id),
                    actions: actions,
                    choose: { take in store.decide(entry.item.id, take: take) },
                    open: openNote
                )
            }
        }
    }
}

/// Ein offener Vorschlag als Karte: Art, Titel, Aussage oder Summary, warum, Ziel; unten
/// „Weglassen“ und „Aufnehmen“. Entschieden wird die Karte ruhiger, die Wahl bleibt sichtbar.
@MainActor
struct IngestDecisionCard: View {
    let item: IngestItemView
    let featured: Bool
    let selected: Bool
    let decided: Bool
    let actions: NoteScreenActions
    let choose: (Bool) -> Void
    let open: (String) -> Void

    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                IngestPill(label: item.label, featured: featured)
                Spacer(minLength: 4)
                if let path = item.open {
                    Button {
                        open(path)
                    } label: {
                        Image(systemName: "arrow.up.right.square")
                            .font(.body)
                            .foregroundStyle(Theme.accent)
                            .frame(width: 44, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("„\(item.title)“ öffnen")
                }
            }
            title
            if let claim = item.claim, !claim.isEmpty {
                Text(NoteScreenInline.attributed(claim, style: NoteScreenTextStyle(textStyle: .subheadline, color: Theme.text2)))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let summary = item.summary, !summary.isEmpty {
                Text(NoteScreenInline.attributed(summary, style: NoteScreenTextStyle(textStyle: .subheadline, color: Theme.text2)))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let why = item.warum, !why.isEmpty {
                Text(NoteScreenInline.attributed(why, style: NoteScreenTextStyle(textStyle: .footnote, color: Theme.text2)))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !item.beteiligte.isEmpty {
                Text(IngestRefText.involved(item.beteiligte))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let blocks = item.body, !blocks.isEmpty {
                DisclosureGroup(isExpanded: $expanded) {
                    NoteScreenBlocks(blocks: blocks, actions: actions, prefix: "\(item.id)-")
                        .padding(.top, 6)
                } label: {
                    Text(item.bodyLabel(featured: featured))
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                }
                .tint(Theme.text2)
            }
            if let advice = item.recommendation {
                (Text("Claude rät: \(advice.take ? "aufnehmen" : "weglassen"). ").fontWeight(.semibold).foregroundColor(Theme.text)
                    + Text(advice.reason ?? "").foregroundColor(Theme.text2))
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                choice(take: false)
                choice(take: true)
            }
            .padding(.top, 2)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
                .strokeBorder(decided && selected ? Theme.accentLine : Theme.lineStrong, lineWidth: featured && !decided ? 1.5 : 1)
        }
        .opacity(decided && !selected ? 0.7 : 1)
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: selected)
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: decided)
    }

    @ViewBuilder private var title: some View {
        if let relation = item.relation {
            (Text(relation).italic().foregroundColor(Theme.text2) + Text(" ") + Text(item.title).fontWeight(.semibold).foregroundColor(Theme.text))
                .font(.body)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Text(item.title)
                .font(.headline)
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let slug = item.slug {
            Text("neu: \(slug)")
                .font(.caption.monospaced())
                .foregroundStyle(Theme.text2)
        } else if let target = item.extendedSlug {
            Text("ergänzt: \(target)")
                .font(.caption.monospaced())
                .foregroundStyle(Theme.text2)
        }
    }

    /// „Weglassen“ bzw. „Aufnehmen“; gewählt (nach einer Entscheidung) ist der Knopf gefüllt.
    private func choice(take: Bool) -> some View {
        let active = decided && selected == take
        // Ohne Rat sehen beide gleich aus: Die Farbe soll nichts nahelegen, was niemand empfohlen hat.
        let recommended = !decided && item.recommendation?.take == take
        return Button {
            choose(take)
        } label: {
            HStack(spacing: 6) {
                if active {
                    Image(systemName: "checkmark")
                        .font(.subheadline.weight(.bold))
                        .accessibilityHidden(true)
                }
                VStack(spacing: 0) {
                    Text(take ? "Aufnehmen" : "Weglassen")
                    if item.recommendation?.take == take {
                        Text("empfohlen")
                            .font(.caption2)
                    }
                }
            }
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(active ? (take ? Theme.onAccent : Theme.text) : (recommended ? Theme.accent : Theme.text))
            .background(
                active ? (take ? Theme.accent : Theme.lineStrong) : (recommended ? Theme.accentSoft : Theme.surface2),
                in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(PressScaleButtonStyle(scale: 0.97))
        .accessibilityLabel("\(item.title): \(take ? "aufnehmen" : "weglassen")\(item.recommendation?.take == take ? ", empfohlen" : "")")
        .accessibilityAddTraits(active ? [.isSelected] : [])
    }
}

// MARK: Läuft automatisch mit

/// Alle Kernaussagen, zugeklappt (oben stehen nur die neuen bzw. die ersten drei).
@MainActor
struct IngestKernRow: View {
    let lines: [[NoteInline]]

    @State private var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    IngestBullet(content: line, style: NoteScreenTextStyle(textStyle: .subheadline))
                }
            }
            .padding(.top, 10)
        } label: {
            Text(lines.count == 1 ? "Die Kernaussage" : "Alle \(lines.count) Kernaussagen")
                .font(.headline)
                .foregroundStyle(Theme.text)
        }
        .tint(Theme.text2)
        .cardStyle()
    }
}
