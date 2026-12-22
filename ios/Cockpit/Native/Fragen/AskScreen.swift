import CockpitShared
import SwiftUI

/// Start von „Fragen“ (`/fragen` im Web): Frage an den Vault, die Skills aus dem Vault und die
/// bisherigen Gespräche. Ältere Server kennen keine Skills, dann gibt es nur Fragen.
@MainActor
struct AskScreen: View {
    let model: AppModel
    let session: CockpitSession

    @State private var question = ""
    @State private var skill: AskSkill?

    private var store: AskStore { session.ask }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                AskStaleNote(state: store.state)
                if let missing = store.model?.missing {
                    Text(verbatim: missing).foregroundStyle(Ink.signal)
                } else {
                    AskField(placeholder: "Was willst du wissen?", submit: "Fragen", lines: 4...12, text: $question, isSending: store.isSending) { web in
                        guard let id = await store.ask(question, web: web) else { return false }
                        model.askPath = [.thread(id)]
                        return true
                    }
                }
                if let overview = store.model {
                    skills(overview)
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
        .sheet(item: $skill) { AskSkillSheet(skill: $0, model: model, session: session) }
        .task { if store.model == nil { await store.load() } else { await store.refresh() } }
        .reloading(while: store.model?.threads.contains(where: \.busy) == true) { await store.refresh() }
    }

    @ViewBuilder private func skills(_ overview: AskOverview) -> some View {
        let main = overview.skills.filter { $0.main == true }
        if !overview.skills.isEmpty {
            InkSection(title: "Skills") {
                ForEach(main) { item in
                    AskSkillRow(skill: item) { skill = item }
                    InkLine()
                }
                if main.count < overview.skills.count {
                    Button { model.askPath.append(.skills) } label: {
                        AskRow(title: "Weitere Skills", note: "\(overview.skills.count - main.count)")
                    }
                    .buttonStyle(.plain)
                    InkLine()
                }
            }
            .disabled(overview.missing != nil)
        }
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

/// „Weitere Skills“: alles, was nicht auf dem Start steht, mit Suche.
@MainActor
struct AskSkillsScreen: View {
    let model: AppModel
    let session: CockpitSession

    @State private var search = ""
    @State private var skill: AskSkill?

    var body: some View {
        let found = (session.ask.model?.skills ?? []).filter { $0.main != true && $0.matches(search) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(found) { item in
                    AskSkillRow(skill: item) { skill = item }
                    InkLine()
                }
                if found.isEmpty { Text("Kein Skill gefunden.").foregroundStyle(Ink.muted).padding(.vertical, 14) }
            }
            .askPage()
        }
        .background(Ink.paper)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Skill suchen")
        .navigationTitle("Weitere Skills")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $skill) { AskSkillSheet(skill: $0, model: model, session: session) }
    }
}

/// Einen Skill starten, mit oder ohne Material.
@MainActor
struct AskSkillSheet: View {
    let skill: AskSkill
    let model: AppModel
    let session: CockpitSession

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""

    private var store: AskStore { session.ask }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: skill.title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if let subtitle = skill.subtitle { Text(verbatim: subtitle).foregroundStyle(Ink.ink2) }
                        if let limits = skill.limits { Text(verbatim: limits).font(.footnote).foregroundStyle(Ink.muted) }
                    }
                    TextField("Worum geht es? Material hier einfügen", text: $text, axis: .vertical)
                        .lineLimit(6...16)
                        .askFrame()
                        .disabled(store.isSending)
                    Button { Task { await start() } } label: {
                        if store.isSending { ProgressView() } else { Text("Start") }
                    }
                    .buttonStyle(InkButton(filled: true, wide: true))
                    .disabled(store.isSending)
                }
                .askPage()
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Ink.paper)
            .toasts(session.toasts)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
            }
        }
        .tint(Ink.ink)
        .interactiveDismissDisabled(!text.isEmpty)
    }

    private func start() async {
        guard let id = await store.ask(text, skill: skill.name) else { return }
        dismiss()
        model.askPath = [.thread(id)]
    }
}

// MARK: Bausteine der Oberfläche

struct AskSkillRow: View {
    let skill: AskSkill
    let action: () -> Void

    var body: some View {
        Button(action: action) { AskRow(title: skill.title, detail: skill.subtitle, hint: skill.limits) }
            .buttonStyle(.plain)
    }
}

/// Ruhige Zeile: Titel, darunter Angaben, rechts der Pfeil.
struct AskRow: View {
    let title: String
    var detail: String?
    var hint: String?
    var note: String?

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                if let detail, !detail.isEmpty { Text(verbatim: detail).font(.subheadline).foregroundStyle(Ink.muted) }
                if let hint { Text(verbatim: hint).font(.footnote).foregroundStyle(Ink.muted) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if let note { Text(verbatim: note).font(.subheadline.monospacedDigit()).foregroundStyle(Ink.muted) }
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
