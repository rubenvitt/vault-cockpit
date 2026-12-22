import CockpitShared
import SwiftUI

/// Karte wie `section` im Web: Überschrift mit Hinweis und Zähler, darunter der Inhalt.
struct CardSection<Content: View>: View {
    let title: String
    var hint: String?
    var badge: Int?
    let content: Content

    init(_ title: String, hint: String? = nil, badge: Int? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.hint = hint
        self.badge = badge
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                if let hint {
                    Text(hint)
                        .font(.footnote)
                        .foregroundStyle(Theme.text3)
                }
                if let badge, badge > 0 {
                    CountBadge(count: badge)
                }
            }
            content
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
                .strokeBorder(Theme.line)
        }
    }
}

/// Zahl in der Überschrift (`count-badge`), zählt sichtbar hoch und runter.
struct CountBadge: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(Theme.accent)
            .contentTransition(.numericText(value: Double(count)))
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .background(Theme.accentSoft, in: Capsule())
            .animation(.snappy, value: count)
            .accessibilityLabel("\(count)")
    }
}

/// Leerer Zustand (`p.empty`).
struct EmptyText: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Fehler eines Abschnitts (`p.problem`).
struct ProblemText: View {
    let message: String

    init(_ message: String) {
        self.message = message
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.triangle")
                .accessibilityHidden(true)
            Text(message)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote)
        .foregroundStyle(Theme.danger)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Haken im Kästchen (`CHECK_SVG`: `M3.5 8.5l3 3 6-7` in 16 × 16).
struct CheckShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let x = rect.minX, y = rect.minY, w = rect.width / 16, h = rect.height / 16
        path.move(to: CGPoint(x: x + 3.5 * w, y: y + 8.5 * h))
        path.addLine(to: CGPoint(x: x + 6.5 * w, y: y + 11.5 * h))
        path.addLine(to: CGPoint(x: x + 12.5 * w, y: y + 4.5 * h))
        return path
    }
}

/// Wackeln des Eingabefelds, wenn leer abgeschickt wurde (`nudge`).
struct ShakeEffect: GeometryEffect {
    var animatableData: CGFloat

    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 5 * sin(animatableData * .pi * 4), y: 0))
    }
}

/// Chips, die in die nächste Zeile umbrechen (`.chips` im Web).
struct ChipRow<Content: View>: View {
    let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        FlowLayout(spacing: 8).callAsFunction { content }
    }
}

/// Zeilen umbrechendes Layout für `ChipRow`.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += line + spacing
                x = 0
                line = 0
            }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += line + spacing
                x = bounds.minX
                line = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}
