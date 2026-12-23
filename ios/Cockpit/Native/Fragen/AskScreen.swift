import CockpitShared
import SwiftUI

/// Start von „Fragen“ (`/fragen` im Web): ein Eingabefeld und die bisherigen Gespräche. Den Skill
/// aus dem Vault wählt der Server, „/name“ am Anfang nimmt einen direkt.
@MainActor
struct AskScreen: View {
    let model: AppModel
    let session: CockpitSession

    @State private var question = ""

    private var store: AskStore { session.ask }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                AskStaleNote(state: store.state)
                if let missing = store.model?.missing {
                    Text(verbatim: missing).foregroundStyle(Ink.signal)
                } else {
                    AskField(placeholder: "Frage, Auftrag oder Material", submit: "Fragen", lines: 4...12, text: $question, isSending: store.isSending) { web in
                        guard let id = await store.ask(question, web: web) else { return false }
                        model.askPath = [.thread(id)]
                        return true
                    }
                }
                if let overview = store.model {
                    threads(overview.threads)
                } else if let error = store.state.error, !store.state.isRefreshing {
                    LoadFailedView(title: "Fragen nicht geladen", error: error) { Task { await store.load() } }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .askPage()
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Ink.paper)
        .refreshable { await store.refresh() }
        .toasts(session.toasts)
        .navigationTitle("Fragen")
        .toolbarTitleDisplayMode(.inlineLarge)
        .task { if store.model == nil { await store.load() } else { await store.refresh() } }
        .reloading(while: store.model?.threads.contains(where: \.busy) == true) { await store.refresh() }
    }

    @ViewBuilder private func threads(_ threads: [AskThreadSummary]) -> some View {
        if !threads.isEmpty {
            InkSection(title: "Gespräche") {
                ForEach(threads) { thread in
                    Button { model.askPath.append(.thread(thread.id)) } label: {
                        AskRow(title: thread.title, detail: detail(thread))
                    }
                    .buttonStyle(.plain)
                    InkLine()
                }
            }
        }
    }

    private func detail(_ thread: AskThreadSummary) -> String {
        let updated = thread.updatedAt.flatMap(CockpitFormat.date(from:)).map { CockpitFormat.savedAt($0) }
        return CockpitFormat.meta([thread.skill?.title, thread.busy ? "Claude antwortet …" : updated])
    }
}

// MARK: Bausteine der Oberfläche

/// Ruhige Zeile: Titel, darunter Angaben, rechts der Pfeil.
struct AskRow: View {
    let title: String
    var detail: String?

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                if let detail, !detail.isEmpty { Text(verbatim: detail).font(.subheadline).foregroundStyle(Ink.muted) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.muted).accessibilityHidden(true)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Eingabe mit „Auch im Internet“. Der Text wird erst geleert, wenn die Frage angekommen ist.
@MainActor
struct AskField: View {
    let placeholder: String
    let submit: String
    let lines: ClosedRange<Int>
    @Binding var text: String
    let isSending: Bool
    let send: (_ web: Bool) async -> Bool

    @State private var web = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(lines)
                .focused($focused)
                .askFrame()
            HStack {
                Button { web.toggle() } label: {
                    HStack(spacing: 10) {
                        InkCheck(isOn: web)
                        Text("Auch im Internet").font(.subheadline)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(web ? [.isToggle, .isSelected] : .isToggle)
                Spacer()
                Button {
                    Task {
                        guard await send(web) else { return }
                        text = ""
                        focused = false
                    }
                } label: {
                    if isSending { ProgressView() } else { Text(submit) }
                }
                .buttonStyle(InkButton(filled: true))
                .disabled(text.allSatisfy(\.isWhitespace))
            }
        }
        .disabled(isSending)
    }
}

/// „Ohne Verbindung. Stand von …“ wie auf dem Blatt.
struct AskStaleNote: View {
    let state: LoadState

    var body: some View {
        if state.isStale, !state.isRefreshing, let updated = state.lastUpdated {
            Label("\(state.isOffline ? "Ohne Verbindung. " : "")Stand von \(CockpitFormat.savedAt(updated))", systemImage: state.isOffline ? "wifi.slash" : "clock.arrow.circlepath")
                .font(.footnote)
                .foregroundStyle(Ink.muted)
        }
    }
}

extension View {
    /// Ränder und Breite wie auf dem Blatt.
    func askPage() -> some View {
        foregroundStyle(Ink.ink)
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
    }

    /// Feiner Rahmen eines Eingabefelds.
    func askFrame() -> some View {
        padding(12)
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.lineStrong) }
    }

    /// Lädt alle 2,5 s neu, solange Claude antwortet, die Ansicht zu sehen und die App vorn ist.
    func reloading(while busy: Bool, _ reload: @escaping @MainActor () async -> Void) -> some View {
        modifier(Reloading(busy: busy, reload: reload))
    }
}

private struct Reloading: ViewModifier {
    let busy: Bool
    let reload: @MainActor () async -> Void
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content.task(id: busy && scenePhase == .active) {
            guard busy, scenePhase == .active else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2.5))
                guard !Task.isCancelled else { return }
                await reload()
            }
        }
    }
}
