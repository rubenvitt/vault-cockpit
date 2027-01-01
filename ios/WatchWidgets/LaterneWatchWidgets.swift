import AppIntents
import SwiftUI
import WidgetKit

@main
struct LaterneWatchWidgets: WidgetBundle {
    var body: some Widget {
        SpeakComplication()
        SpeakControl()
    }
}

/// Aufs Zifferblatt: ein Tipp, und die Uhr nimmt auf.
struct SpeakComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "dev.rubeen.cockpit.watch.speak", provider: StillProvider()) { _ in
            SpeakComplicationView()
                .widgetURL(URL(string: "dev.rubeen.cockpit.watch://sprechen"))
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Sprechen")
        .description("Öffnet Laterne und nimmt auf.")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline])
    }
}

struct SpeakComplicationView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryInline: Label("Laterne", systemImage: "mic.fill")
        case .accessoryCorner: Image(systemName: "mic.fill").font(.title2).widgetLabel("Laterne")
        default:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "mic.fill").font(.title2)
            }
            .accessibilityLabel("In Laterne sprechen")
        }
    }
}

/// Ändert sich nie.
struct StillProvider: TimelineProvider {
    struct Entry: TimelineEntry { let date: Date }

    func placeholder(in context: Context) -> Entry { Entry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping @Sendable (Entry) -> Void) { completion(Entry(date: .now)) }
    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now)], policy: .never))
    }
}

/// Fürs Kontrollzentrum der Uhr und die Aktionstaste der Ultra.
struct SpeakControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.rubeen.cockpit.watch.control") {
            ControlWidgetButton(action: SpeakIntent()) { Label("Sprechen", systemImage: "mic") }
        }
        .displayName("Sprechen")
        .description("Öffnet Laterne und nimmt auf.")
    }
}
