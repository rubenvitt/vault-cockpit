import CockpitShared
import SwiftUI

/// Was im Eingang mit der obersten Karte geschehen kann: die drei Entscheidungen und „Im Vault
/// ablegen“. Jede hat ihre Wischrichtung, Farbe und ihr Symbol.
enum TriageMove: Hashable, CaseIterable {
    case weg, stapel, lesen, vault

    /// Entscheidung für `/aktion/lesen/sortieren`; „Ablegen“ ist eine eigene Aktion.
    var decision: InboxDecision? {
        switch self {
        case .weg: .weg
        case .stapel: .stapel
        case .lesen: .lesen
        case .vault: nil
        }
    }

    init(_ decision: InboxDecision) {
        switch decision {
        case .weg: self = .weg
        case .stapel: self = .stapel
        case .lesen: self = .lesen
        }
    }

    /// Stempel auf der Karte und Beschriftung des Knopfs.
    var label: String {
        switch self {
        case .weg: "Weg"
        case .stapel: "Stapel"
        case .lesen: "Lesen"
        case .vault: "In den Vault"
        }
    }

    var accessibilityLabel: String {
        switch self {
        case .weg: "Weg"
        case .stapel: "Auf den Stapel"
        case .lesen: "Jetzt lesen"
        case .vault: "Im Vault ablegen"
        }
    }

    var symbol: String {
        switch self {
        case .weg: "xmark"
        case .stapel: "arrow.down.to.line"
        case .lesen: "arrow.right"
        case .vault: "archivebox"
        }
    }

    /// Weg rot, Stapel grün, Lesen Akzent, Vault blau.
    var color: Color {
        switch self {
        case .weg: Theme.danger
        case .stapel: Theme.stack
        case .lesen: Theme.accent
        case .vault: Theme.vault
        }
    }
}

/// Wischen auf der Karte: links weg, rechts lesen, nach unten auf den Stapel, nach oben in den
/// Vault (nur, wo „Ablegen“ geht). Die Richtung steht nach 14 pt fest und muss 1,4-mal überwiegen
/// (schräg bleibt die Karte liegen); ausgelöst wird ab 28 % der Kartenbreite bzw. 110 pt nach
/// oben oder unten. Am Rand (24 pt) gehört die Berührung der Zurück-Geste von iOS.
struct EingangSwipe: Equatable {
    enum Axis: Equatable { case horizontal, vertical }

    static let edge: CGFloat = 24
    static let lock: CGFloat = 14
    static let dominance: CGFloat = 1.4
    static let commit: CGFloat = 0.28
    static let verticalCommit: CGFloat = 110

    /// Festgelegte Richtung, nil = noch offen.
    private(set) var axis: Axis?
    /// Schräg oder am Rand begonnen: Die Karte bleibt liegen, bis der Finger loslässt.
    private(set) var isRejected: Bool
    /// Verschiebung der Karte, nur entlang der Achse (nach oben nur mit `allowsUp`).
    private(set) var offset: CGSize = .zero
    /// „Im Vault ablegen“ geht für diese Karte.
    let allowsUp: Bool

    /// `startX`: wo der Finger aufsetzte, `width`: Breite des Bildschirms (beides global).
    init(startX: CGFloat, width: CGFloat, allowsUp: Bool = false) {
        isRejected = startX < Self.edge || startX > width - Self.edge
        self.allowsUp = allowsUp
    }

    /// Neue Strecke des Fingers seit dem Aufsetzen.
    mutating func update(_ translation: CGSize) {
        guard !isRejected else { return }
        let dx = translation.width, dy = translation.height
        if axis == nil {
            guard (dx * dx + dy * dy).squareRoot() >= Self.lock else { return }
            if abs(dx) > Self.dominance * abs(dy) {
                axis = .horizontal
            } else if abs(dy) > Self.dominance * abs(dx), dy > 0 || allowsUp {
                axis = .vertical
            } else {
                isRejected = true
                return
            }
        }
        offset = axis == .horizontal ? CGSize(width: dx, height: 0) : CGSize(width: 0, height: allowsUp ? dy : max(0, dy))
    }

    /// Drehung in Grad um die Unterkante, höchstens 14°.
    var rotation: Double { max(-14, min(14, Double(offset.width / 24))) }

    /// Wohin die Karte gerade neigt, auch unter der Schwelle.
    var leaning: TriageMove? {
        guard !isRejected, let axis else { return nil }
        switch axis {
        case .horizontal: return offset.width < 0 ? .weg : (offset.width > 0 ? .lesen : nil)
        case .vertical: return offset.height > 0 ? .stapel : (offset.height < 0 ? .vault : nil)
        }
    }

    /// Weg bis zur Schwelle, 0…1.
    func progress(card: CGSize) -> Double {
        guard !isRejected, let axis else { return 0 }
        switch axis {
        case .horizontal:
            let threshold = card.width * Self.commit
            return threshold > 0 ? min(1, Double(abs(offset.width) / threshold)) : 0
        case .vertical:
            return min(1, Double(abs(offset.height) / Self.verticalCommit))
        }
    }

    /// Entscheidung, die das Loslassen jetzt auslösen würde.
    func target(card: CGSize) -> TriageMove? {
        progress(card: card) >= 1 ? leaning : nil
    }

    /// Entscheidung beim Loslassen: über der Schwelle, oder ein kräftiger Schwung in die Richtung,
    /// in die die Karte schon neigt (`predicted`: wo der Finger mit seinem Tempo landen würde).
    func release(card: CGSize, predicted: CGSize) -> TriageMove? {
        if let target = target(card: card) { return target }
        guard let leaning, let axis, progress(card: card) >= 0.35 else { return nil }
        switch axis {
        case .horizontal:
            let reach = card.width * Self.commit * 2
            return (leaning == .lesen ? predicted.width > reach : predicted.width < -reach) ? leaning : nil
        case .vertical:
            let reach = Self.verticalCommit * 2
            if leaning == .vault { return allowsUp && predicted.height < -reach ? leaning : nil }
            return predicted.height > reach ? leaning : nil
        }
    }
}

/// Karte, die gerade hinausfliegt.
struct EingangFlight: Equatable {
    let id: String
    let move: TriageMove
}

/// Karte im Eingang: Quelle · Art · Lesezeit, Titel, Auszug, Themen, der Vorschlag der
/// Vorsortierung und „Warum hier?“. Beim Ziehen sagt ein Stempel, wohin sie geht.
@MainActor
struct EingangCard: View {
    let card: InboxCard
    /// Wohin die Karte neigt (Stempel) und wie weit bis zur Schwelle (0…1).
    var leaning: TriageMove?
    var pull: Double = 0
    /// Über der Schwelle: Loslassen entscheidet.
    var isCommitted = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            meta
            Text(card.displayTitle)
                .font(.system(.title2, design: .serif).weight(.bold))
                .foregroundStyle(Theme.text)
                .lineLimit(5)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let excerpt = card.excerpt, !excerpt.isEmpty {
                Text(excerpt)
                    .font(.system(.body, design: .serif))
                    .foregroundStyle(Theme.text2)
                    .lineSpacing(4)
                    // Bei wenig Platz kürzt zuerst der Auszug.
                    .layoutPriority(-1)
            }
            if !card.topics.isEmpty {
                ChipRow {
                    ForEach(card.topics, id: \.self) { topic in
                        Text(topic)
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(Theme.wash, in: Capsule())
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Themen: \(card.topics.joined(separator: ", "))")
            }
            Spacer(minLength: 0)
            if let suggestion = card.suggestion {
                EingangSuggestionView(suggestion: suggestion)
            }
            why
        }
        .padding(22)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous)
                .strokeBorder(borderColor, lineWidth: isCommitted ? 2.5 : 0.5)
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous))
        .overlay(alignment: stampAlignment) { stamp }
        .animation(.easeOut(duration: 0.12), value: isCommitted)
    }

    /// Kürzel und Quelle (Link zum Original), rechts Art und Lesezeit.
    private var meta: some View {
        HStack(spacing: 10) {
            SourceMonogram(name: card.siteLabel ?? card.displayTitle)
            if let site = card.siteLabel, let url = URL(string: card.url), url.scheme?.hasPrefix("http") == true {
                Button { ExternalLink.open(url) } label: {
                    Text(site)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Öffnet das Original")
            } else if let site = card.siteLabel {
                Text(site)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            Text(card.readingMinutes > 0 ? "\(card.kindLabel) · \(card.readingMinutes) min" : card.kindLabel)
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .lineLimit(1)
                .layoutPriority(1)
        }
    }

    /// „Feed Beispiel-Blog, abonniert im Oktober 2026 · 23. Okt.“
    private var why: some View {
        Text([card.why, card.savedLabel].filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.footnote)
            .foregroundStyle(Theme.text3)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel("Warum hier? \(card.why), \(card.savedLabel)")
    }

    /// Stempel in der Farbe der Richtung; er wächst mit dem Zug und rastet an der Schwelle ein.
    @ViewBuilder private var stamp: some View {
        if let leaning {
            HStack(spacing: 6) {
                Image(systemName: leaning.symbol)
                    .font(.subheadline.weight(.bold))
                Text(leaning.label)
                    .font(.headline)
            }
            .foregroundStyle(leaning == .lesen ? Theme.onAccent : .white)
            .padding(.horizontal, 16)
            .frame(height: 42)
            .background(leaning.color, in: Capsule())
            .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
            .scaleEffect(CGFloat(isCommitted ? 1.08 : 0.8 + 0.2 * pull))
            .opacity(min(1, pull * 1.6))
            .padding(20)
            .animation(Motion.bounce, value: isCommitted)
            .accessibilityHidden(true)
        }
    }

    /// Der Stempel sitzt dort, wo die Karte herkommt: gegenüber der Richtung.
    private var stampAlignment: Alignment {
        switch leaning {
        case .lesen: .topLeading
        case .weg: .topTrailing
        case .stapel: .top
        case .vault: .bottom
        case nil: .top
        }
    }

    private var borderColor: Color {
        if isCommitted, let leaning { return leaning.color }
        return Theme.line
    }
}

/// Vorschlag der Vorsortierung auf der Karte: die vorgeschlagene Entscheidung mit ihrem Anteil
/// und die Verteilung über Weg, Stapel und Lesen als Balken.
struct EingangSuggestionView: View {
    let suggestion: InboxSuggestion

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("Vorschlag")
                    .font(.caption.weight(.semibold))
                    .textCase(.uppercase)
                    .kerning(0.5)
                    .foregroundStyle(Theme.text3)
                Text(suggestion.label)
                    .font(.callout.weight(.bold))
                    .foregroundStyle(Theme.text)
                Spacer(minLength: 4)
                Text(suggestion.percentLabel)
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Theme.text2)
            }
            if !suggestion.probabilities.isEmpty {
                distribution
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Theme.wash, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(suggestion.spokenLabel)
    }

    /// Drei Abschnitte, so breit wie ihr Anteil: Weg grau, Stapel grün, Lesen Akzent.
    private var distribution: some View {
        GeometryReader { proxy in
            let parts: [(Double, Color)] = [
                (suggestion.share("weg") + suggestion.share("unklar"), Theme.text3.opacity(0.55)),
                (suggestion.share("stapel"), Theme.stack),
                (suggestion.share("lesen"), Theme.accent),
            ]
            let total = max(0.0001, parts.reduce(0) { $0 + $1.0 })
            let gap: CGFloat = 3
            let width = max(0, proxy.size.width - gap * 2)
            HStack(spacing: gap) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    Capsule()
                        .fill(part.1)
                        .frame(width: max(3, width * CGFloat(part.0 / total)))
                }
            }
        }
        .frame(height: 6)
    }
}

/// Platzhalter, solange die nächste Karte lädt oder noch nichts gespeichert ist.
struct EingangPlaceholderCard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Quelle · Artikel · 5 min")
                .font(.subheadline)
            Text("Ein Titel für die nächste Karte, ungefähr so lang")
                .font(.system(.title2, design: .serif).weight(.bold))
            Text("Ein Auszug aus dem Text, ein paar Sätze lang, damit die Karte ihre Form hat.")
                .font(.system(.body, design: .serif))
            Spacer(minLength: 0)
            Text("Über den Kurzbefehl gespeichert")
                .font(.footnote)
        }
        .padding(22)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Theme.deckRadius, style: .continuous).strokeBorder(Theme.line, lineWidth: 0.5) }
        .redacted(reason: .placeholder)
        .opacity(dim ? 0.55 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Nächste Karte wird geladen")
    }
}
