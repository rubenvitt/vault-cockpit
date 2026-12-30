import AppIntents
import CockpitShared
import SwiftUI
import WidgetKit

@main
struct LaterneWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        SpeakControl()
    }
}

/// Aufnahmeknopf für Kontrollzentrum, Sperrbildschirm und Aktionstaste.
struct SpeakControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.rubeen.cockpit.speak") {
            ControlWidgetButton(action: SpeakIntent()) { Label("Sprechen", systemImage: "mic") }
        }
        .displayName("Sprechen")
        .description("Öffnet Laterne und nimmt auf.")
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "dev.rubeen.cockpit.today", provider: GlanceProvider()) { entry in
            GlanceView(glance: entry.glance)
                .widgetURL(URL(string: "dev.rubeen.cockpit://heute"))
                .containerBackground(Color(.systemBackground), for: .widget)
        }
        .configurationDisplayName("Heute")
        .description("Sturmwoche, worum es diese Woche geht, was zuerst dran ist und der nächste Termin.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

struct GlanceEntry: TimelineEntry {
    let glance: Glance
    var date: Date { glance.date }
}

struct GlanceProvider: TimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry { GlanceEntry(glance: Glance(day: nil, savedAt: nil, now: .now)) }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (GlanceEntry) -> Void) {
        Task {
            let (day, savedAt) = await Self.loader().load()
            completion(GlanceEntry(glance: Glance(day: day, savedAt: savedAt, now: .now)))
        }
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<GlanceEntry>) -> Void) {
        Task {
            let (day, savedAt) = await Self.loader().load()
            let now = Date.now
            let entries = Glance.moments(day: day, now: now).map { GlanceEntry(glance: Glance(day: day, savedAt: savedAt, now: $0)) }
            // iOS teilt Aktualisierungen zu; öfter als halbstündlich bringt nichts.
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(1800))))
        }
    }

    private static func loader() -> GlanceLoader {
        let config = AppConfiguration()
        let token = (try? KeychainStore(accessGroup: config.keychainGroup).token()) ?? nil
        return GlanceLoader(api: token.map { CockpitAPI(baseURL: config.serverURL, token: $0) }, snapshots: GlanceLoader.snapshots(appGroup: config.appGroup))
    }
}

/// Linienstil wie das Blatt: Tinte auf Papier, keine Zahlen, keine Wertung.
struct GlanceView: View {
    let glance: Glance
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryInline: Text(verbatim: short).privacySensitive()
        case .accessoryRectangular: lock
        case .systemSmall: small
        default: medium
        }
    }

    private var event: String? { glance.event.map { "\($0.from ?? "") \($0.title)" } }
    private var short: String { event ?? glance.task ?? glance.goal ?? empty }
    private var empty: String { glance.isFree ? "Freier Tag" : glance.isCurrent ? "Heute steht nichts an" : "Laterne öffnen" }

    private var lock: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: glance.task ?? glance.goal ?? empty).font(.headline).lineLimit(event == nil ? 3 : 2)
            if let event { Text(verbatim: event).font(.subheadline).lineLimit(1) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .privacySensitive()
    }

    private var small: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            Text(verbatim: glance.task ?? glance.goal ?? empty).font(.headline).lineLimit(3).minimumScaleFactor(0.85)
            Spacer(minLength: 0)
            if let event { Text(verbatim: event).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            if let goal = glance.goal ?? glance.direction { Text(verbatim: goal).font(.headline).lineLimit(2).minimumScaleFactor(0.85) }
            Spacer(minLength: 0)
            HStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 4) {
                    if let task = glance.task {
                        Label { Text(verbatim: task) } icon: { Image(systemName: glance.isFlame ? "flame" : "square") }
                    }
                    if let event { Label { Text(verbatim: event) } icon: { Image(systemName: "calendar") } }
                    if glance.task == nil, event == nil, glance.goal == nil { Text(verbatim: empty) }
                }
                .font(.subheadline)
                .lineLimit(1)
                Spacer(minLength: 8)
                Button(intent: SpeakIntent()) {
                    Image(systemName: "mic")
                        .font(.body.weight(.medium))
                        .frame(width: 44, height: 44)
                        .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Color(.separator)) }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Sprechen")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
    }

    private var header: some View {
        HStack(spacing: 4) {
            Text(glance.date, format: .dateTime.weekday(.wide))
            if let week = glance.stormWeek { Text(verbatim: "· \(week)") }
            if let asOf = glance.asOf { Text("Stand \(asOf, format: .dateTime.hour().minute())") }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}
