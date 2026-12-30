import CockpitShared
import SwiftUI

/// Phönix-Übersicht (`/phoenix` im Web): von oben Feuersturm mit seinen Wochen, Flug, Ära und die
/// vergangenen Stürme. Jede Zeile öffnet ihre Notiz. Lädt beim Öffnen und beim Ziehen neu; was im
/// Vault fehlt, fällt weg. Braucht einen `NavigationStack` und die Sitzung im Environment.
@MainActor
struct PhoenixScreen: View {
    @Environment(CockpitSession.self) private var session
    @Environment(AppModel.self) private var model

    @State private var overview: PhoenixOverview?
    @State private var failure: String?
    @State private var loading = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                if let failure { Text(verbatim: failure).font(.footnote).foregroundStyle(Ink.signal) }
                if let overview {
                    content(overview)
                } else if loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .foregroundStyle(Ink.ink)
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .background(Ink.paper)
        .navigationTitle("Phönix")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            overview = try await session.context.api.phoenix()
            failure = nil
        } catch {
            failure = overview == nil ? "Die Übersicht lässt sich gerade nicht laden." : "Ohne Verbindung, das ist der letzte Stand."
        }
    }

    // MARK: Inhalt

    @ViewBuilder private func content(_ o: PhoenixOverview) -> some View {
        if o.isEmpty {
            Text("Im Vault gibt es noch keine Notizen zu Ära, Flug oder Feuersturm.").foregroundStyle(Ink.muted)
        }
        if let storm = o.storm { self.storm(storm) }
        if let flight = o.flight { self.flight(flight, current: o.storm?.label) }
        if let era = o.era {
            InkSection(title: era.title) {
                VStack(alignment: .leading, spacing: 12) {
                    field("Langzeitvision", era.vision)
                    open(era.path)
                }
                .padding(.top, 12)
            }
        }
        if !o.past.isEmpty {
            InkSection(title: "Vergangene Stürme", note: "\(o.past.count)") {
                VStack(spacing: 0) {
                    ForEach(o.past) { p in
                        row(path: p.review?.path ?? p.path, title: p.label, text: p.direction, side: [p.span, p.review == nil ? nil : "Rückblick"].compactMap { $0 }.joined(separator: " · "))
                    }
                }
            }
        }
    }

    private func storm(_ storm: PhoenixOverview.Storm) -> some View {
        InkSection(title: "Feuersturm \(storm.label)", note: storm.when) {
            VStack(alignment: .leading, spacing: 12) {
                field("Richtung", storm.direction)
                field("Woran man es sieht", storm.sign)
                list("Aufwinde", storm.upwinds)
                list("Reisewochen", storm.travel)
                list("Außerdem", storm.also)
                list("Bewusst später", storm.later)
                field("Erster Zug", storm.firstMove)
                open(storm.path)
                if !storm.fires.isEmpty {
                    Text("Wochen").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted).padding(.top, 8)
                    VStack(spacing: 0) {
                        ForEach(storm.fires) { w in
                            row(path: w.path, title: w.number.map { "W\($0)" }, text: w.goal ?? "ohne Fokus",
                                side: [w.start.flatMap(PhoenixCompass.Storm.day), w.review.map { $0.decision ?? "Rückblick" }].compactMap { $0 }.joined(separator: " · "),
                                current: w.number != nil && w.number == storm.number)
                        }
                    }
                }
            }
            .padding(.top, 12)
        }
    }

    private func flight(_ flight: PhoenixOverview.Flight, current: String?) -> some View {
        InkSection(title: flight.title, note: flight.startsOn.flatMap(PhoenixCompass.Storm.day).map { "beginnt am \($0)" }) {
            VStack(alignment: .leading, spacing: 12) {
                field("Kurs", flight.course)
                if !flight.themes.isEmpty {
                    Text("Themen je Sturm").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted).padding(.top, 4)
                    VStack(spacing: 0) {
                        ForEach(flight.themes, id: \.self) { t in
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                (Text(verbatim: t.storm).bold() + Text(verbatim: " \(t.theme ?? "")"))
                                    .fontWeight(t.storm == current ? .semibold : .regular)
                                Spacer(minLength: 8)
                                if let status = t.status { Text(verbatim: status).font(.footnote).foregroundStyle(Ink.muted) }
                            }
                            .padding(.vertical, 10)
                            InkLine()
                        }
                    }
                }
                list("Feste Termine", flight.dates)
                list("Was draußen bleibt", flight.outside)
                open(flight.path)
            }
            .padding(.top, 12)
        }
    }

    // MARK: Bausteine

    @ViewBuilder private func field(_ label: String, _ text: String?) -> some View {
        if let text, !text.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
                Text(verbatim: text)
            }
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private func list(_ label: String, _ items: [String]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "–").foregroundStyle(Ink.muted)
                        Text(verbatim: item)
                    }
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func open(_ path: String) -> some View {
        Button("Notiz öffnen") { model.open(page: .note(path: path, anchor: nil)) }
            .font(.subheadline).foregroundStyle(Ink.muted).underline().buttonStyle(.plain)
    }

    private func row(path: String, title: String?, text: String?, side: String, current: Bool = false) -> some View {
        Button { model.open(page: .note(path: path, anchor: nil)) } label: {
            VStack(spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Group {
                        if let title { Text(verbatim: title).bold() + Text(verbatim: text.map { " \($0)" } ?? "") } else { Text(verbatim: text ?? "") }
                    }
                    .fontWeight(current ? .semibold : .regular)
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 8)
                    if !side.isEmpty { Text(verbatim: side).font(.footnote).foregroundStyle(Ink.muted).fixedSize() }
                }
                .padding(.vertical, 10)
                InkLine()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Notiz öffnen")
    }
}
