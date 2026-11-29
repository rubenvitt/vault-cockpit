import CockpitShared
import SwiftUI

/// Bereiche des Lesens (`MAIN` und `MORE` in src/lesen/pages.js), alle nativ. Eingang und Weiter
/// sind eigene Reiter der App („Sichten“, „Weiter“), die übrigen sind Bereiche des Reiters
/// „Lesen“ (`library`). „Ingest“ steht dort nur, wenn der Server ihn eingerichtet hat.
enum LesenSection: String, CaseIterable, Hashable, Identifiable {
    case weiter, eingang, stapel, folgen, ingest, markiert, wiedersehen, wissen, feeds

    /// Bereiche des Reiters „Lesen“, in der Reihenfolge der Chips.
    static let library: [LesenSection] = [.stapel, .folgen, .markiert, .wiedersehen, .ingest, .wissen, .feeds]

    var id: String { rawValue }

    var label: String {
        switch self {
        case .weiter: "Weiter"
        case .eingang: "Eingang"
        case .stapel: "Stapel"
        case .folgen: "Folgen"
        case .ingest: "Ingest"
        case .markiert: "Markiert"
        case .wiedersehen: "Wiedersehen"
        case .wissen: "Wissen"
        case .feeds: "Feeds"
        }
    }

    /// Zeile unter dem Namen im Menü „Mehr“ (wie im Web).
    var hint: String {
        switch self {
        case .ingest: "Entwürfe fürs Wiki abhaken"
        case .markiert: "Alle Markierungen nach Quelle und Thema"
        case .wiedersehen: "Markierungen wiederholen"
        case .wissen: "Im Vault suchen"
        case .feeds: "Abos verwalten"
        default: ""
        }
    }

    var symbol: String {
        switch self {
        case .weiter: "arrow.forward.circle"
        case .eingang: "tray"
        case .stapel: "books.vertical"
        case .folgen: "headphones"
        case .ingest: "checklist"
        case .markiert: "highlighter"
        case .wiedersehen: "arrow.clockwise.circle"
        case .wissen: "magnifyingglass"
        case .feeds: "dot.radiowaves.up.forward"
        }
    }
}

/// Reiter „Lesen“ nativ: oben die Bereiche als Glas-Chips (Stapel, Folgen, Markiert, Wiedersehen,
/// Ingest, Wissen, Feeds), darunter der gewählte Bereich. Leseansicht und „Neue Folge“ kommen auf
/// den Stapel des Reiters (`AppModel.libraryPath`), Links aus anderen Reitern landen über
/// `AppModel.open(reading:)` hier. Braucht einen `NavigationStack` (`LibraryTab`).
@MainActor
struct LesenScreen: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        section(model.readingSection)
            .id(model.readingSection)
            .transition(.opacity)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    LesenSectionBar(model: model, session: session)
                    LesenPufferBanner(buffer: session.reading, toasts: session.toasts)
                }
                .animation(.snappy, value: session.reading.entries.isEmpty)
            }
            .navigationTitle(model.readingSection.label)
            .toolbarTitleDisplayMode(.inlineLarge)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.readingSection)
    }

    @ViewBuilder
    private func section(_ section: LesenSection) -> some View {
        switch section {
        case .stapel, .weiter, .eingang:
            // Weiter und Eingang sind eigene Reiter; hier steht dann der Stapel.
            StapelScreen(model: model, store: session.stack, ingest: session.ingest, toasts: session.toasts)
        case .ingest:
            IngestScreen(model: model, store: session.ingest, toasts: session.toasts)
        case .folgen:
            FolgenScreen()
        case .markiert:
            MarkiertScreen()
        case .wiedersehen:
            // Neu, wenn ein Link eine andere Woche verlangt (Rückblick „wiedersehen“).
            WiedersehenScreen(week: model.reviewWeek)
                .id(model.reviewWeek ?? "")
        case .wissen:
            // Neu, wenn ein Link eine Frage oder einen Filter mitbringt (`/wissen?q=…`).
            WissenScreen(query: model.wissenQuery)
                .id(model.wissenQuery)
        case .feeds:
            FeedsScreen()
        }
    }
}

/// Bereiche des Reiters „Lesen“ als seitlich scrollende Glas-Chips; der gewählte in Akzentfarbe.
/// Die Zahl bereiter Ingest-Entwürfe steht an „Ingest“.
@MainActor
struct LesenSectionBar: View {
    let model: AppModel
    let session: CockpitSession

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        ForEach(sections) { section in
                            chip(section)
                                .id(section)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                }
            }
            .onChange(of: model.readingSection) { _, section in
                withAnimation(.snappy) { proxy.scrollTo(section, anchor: .center) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Bereiche")
    }

    private func chip(_ section: LesenSection) -> some View {
        let selected = current == section
        return Button {
            select(section)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: section.symbol)
                    .font(.footnote.weight(.semibold))
                    .accessibilityHidden(true)
                Text(section.label)
                    .lineLimit(1)
                if let count = count(section) {
                    LesenTabBadge(count: count)
                }
            }
            .font(.subheadline.weight(selected ? .semibold : .medium))
            .foregroundStyle(selected ? Theme.onAccent : Theme.text)
            .padding(.horizontal, 14)
            .frame(minHeight: 38)
            .contentShape(Capsule())
        }
        .buttonStyle(PressScaleButtonStyle())
        .glassEffect(selected ? Glass.regular.tint(Theme.accent).interactive() : Glass.regular.interactive(), in: .capsule)
        .animation(.snappy, value: selected)
        .accessibilityLabel(count(section).map { "\(section.label), \($0) bereit" } ?? section.label)
        .accessibilityHint(section.hint)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Gewählter Bereich; steht das Modell auf einem der Reiter, gilt der Stapel.
    private var current: LesenSection {
        LesenSection.library.contains(model.readingSection) ? model.readingSection : .stapel
    }

    private func select(_ section: LesenSection) {
        guard current != section || !model.libraryPath.isEmpty else { return }
        session.toasts.signal(.selection)
        // Wie der Link der Unternavigation im Web: Wiedersehen zeigt die laufende Woche.
        if section == .wiedersehen { model.reviewWeek = nil }
        if section == .wissen { model.wissenQuery = WissenQuery() }
        model.show(section)
    }

    /// Ingest nur, wenn der Server ihn kennt (vor dem ersten Laden noch nicht).
    private var sections: [LesenSection] {
        LesenSection.library.filter { $0 != .ingest || session.ingest.isEnabled == true || model.readingSection == .ingest }
    }

    /// Bereite Ingest-Entwürfe an „Ingest“ (ohne bereite keine Zahl, wie im Web).
    private func count(_ section: LesenSection) -> Int? {
        section == .ingest ? session.ingest.readyCount.flatMap { $0 > 0 ? $0 : nil } : nil
    }
}

/// Kleine Zahl am Chip (`.subnav-count` im Web).
struct LesenTabBadge: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 5)
            .frame(minWidth: 17, minHeight: 17)
            .background(Theme.accent, in: Capsule())
            .contentTransition(.numericText(value: Double(count)))
            .accessibilityHidden(true)
    }
}
