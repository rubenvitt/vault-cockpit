import CockpitShared
import SwiftUI
import UIKit

/// Ein Gespräch (`/fragen?id=…` im Web): Fragen, Antworten aus Bausteinen, Vorschläge zum Abhaken
/// und unten die Nachfrage. Solange Claude antwortet, lädt es alle 2,5 s neu.
@MainActor
struct AskThreadScreen: View {
    let model: AppModel
    let session: CockpitSession
    let id: String

    @State private var store: AskThreadStore
    @State private var question = ""
    @State private var deletes = false

    init(model: AppModel, session: CockpitSession, id: String) {
        self.model = model
        self.session = session
        self.id = id
        _store = State(initialValue: AskThreadStore(context: session.context, id: id))
    }

    private var isBusy: Bool { store.thread?.busy == true }
    private var missing: String? { session.ask.model?.missing }
    private var isLocked: Bool { isBusy || store.isActing || session.ask.isSending || missing != nil }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if store.isNotFound {
                        ContentUnavailableView("Dieses Gespräch gibt es nicht mehr", systemImage: "questionmark.bubble")
                    } else if let thread = store.thread {
                        AskStaleNote(state: store.state)
                        ForEach(Array(thread.turns.enumerated()), id: \.offset) { index, turn in
                            self.turn(turn, index: index, isLast: index == thread.turns.count - 1).id(index)
                        }
                        if !isBusy { crystallize(thread) }
                    } else if let error = store.state.error, !store.state.isRefreshing {
                        LoadFailedView(title: "Gespräch nicht geladen", error: error) { Task { await store.refresh() } }
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                    }
                }
                .askPage()
            }
            .scrollDismissesKeyboard(.interactively)
            // Zur neuesten Frage: beim Öffnen und nach einer Nachfrage.
            .onChange(of: store.thread?.turns.count, initial: true) { _, count in
                if let count, count > 2 { proxy.scrollTo(count - 2, anchor: .top) }
            }
        }
        .background(Ink.paper)
        .refreshable { await store.refresh() }
        .toasts(session.toasts)
        .safeAreaInset(edge: .bottom, spacing: 0) { input }
        .toolbar(.hidden, for: .tabBar)
        .navigationTitle(store.thread?.title ?? "Gespräch")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if store.thread != nil, !store.isNotFound {
                Menu {
                    Button("Gespräch löschen", systemImage: "trash", role: .destructive) { deletes = true }
                        .disabled(isBusy || store.isActing)
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Mehr")
            }
        }
        .confirmationDialog("Gespräch löschen?", isPresented: $deletes, titleVisibility: .visible) {
            Button("Löschen", role: .destructive) { Task { await delete() } }
        } message: {
            Text("Übernommene Vorschläge und gespeicherte Notizen bleiben im Vault.")
        }
        .task { if store.thread == nil { await store.load() } else { await store.refresh() } }
        .reloading(while: isBusy) { await store.refresh() }
    }

    // MARK: Fragen und Antworten

    @ViewBuilder private func turn(_ turn: AskTurn, index: Int, isLast: Bool) -> some View {
        switch turn {
        case .question(let question):
            AskQuestionView(question: question)
        case .answer(let answer) where answer.isBusy:
            AskWaitingView(answer: answer, openNote: openNote)
        case .answer(let answer) where answer.status == "fehler":
            VStack(alignment: .leading, spacing: 12) {
                Text(verbatim: answer.error ?? "Claude hat nicht geantwortet.").foregroundStyle(Ink.signal)
                Button("Erneut") { Task { await store.retry(turn: index) } }
                    .buttonStyle(InkButton())
                    .disabled(isLocked)
            }
        case .answer(let answer):
            VStack(alignment: .leading, spacing: 20) {
                ForEach(Array(answer.blocks.enumerated()), id: \.offset) { block, content in
                    AskBlockView(block: content, isLocked: store.isActing, openNote: { openNote(answer.resolve($0)) }) {
                        Task { await store.makeTasks(turn: index, block: block) }
                    }
                }
                AskProposals(answer: answer, turn: index, store: store, openNote: openNote)
                if !answer.created.isEmpty {
                    AskNoteList(title: "Neu in der Inbox", notes: answer.created, openNote: openNote)
                }
                AskSources(answer: answer, openNote: openNote)
                if let saved = answer.saved {
                    Button("Gespeicherte Notiz öffnen") { openNote(saved) }.buttonStyle(InkButton())
                } else {
                    Button("Als Notiz speichern") { Task { await store.saveNote(turn: index) } }
                        .buttonStyle(InkButton())
                        .disabled(store.isActing)
                }
                if isLast, !answer.followups.isEmpty {
                    // Untereinander: ganze Fragen brauchen oft mehr als eine Zeile, `FlowLayout` bricht sie nicht um.
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(answer.followups, id: \.self) { followup in
                            Button { Task { await ask(followup) } } label: {
                                Text(verbatim: followup)
                                    .font(.subheadline)
                                    .multilineTextAlignment(.leading)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .frame(minHeight: 44)
                                    .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.lineStrong) }
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Stellt diese Frage")
                        }
                    }
                    .disabled(isLocked)
                }
            }
            // Links im Text: Notizen in der App, eigene Seiten nativ, der Rest nach außen.
            .environment(\.openURL, OpenURLAction { url in
                if case .note(let path, _)? = NoteScreenLink.destination(of: url) { openNote(answer.resolve(path)) } else { model.open(url: url) }
                return .handled
            })
        }
    }

    @ViewBuilder private func crystallize(_ thread: AskThread) -> some View {
        if thread.canCrystallize == true {
            VStack(alignment: .leading, spacing: 8) {
                Button("Kristallisieren") { Task { await ask("", skill: AskStore.crystallize) } }
                    .buttonStyle(InkButton(wide: true))
                    .disabled(isLocked)
                Text("Claude schlägt vor, was aus diesem Gespräch ins Wiki gehört. Du prüfst es, bevor etwas geschrieben wird.")
                    .font(.footnote)
                    .foregroundStyle(Ink.muted)
            }
        }
    }

    // MARK: Eingabe

    @ViewBuilder private var input: some View {
        if store.thread != nil, !isBusy, !store.isNotFound {
            VStack(spacing: 0) {
                InkLine()
                Group {
                    if let missing {
                        Text(verbatim: missing).font(.footnote).foregroundStyle(Ink.signal).frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        AskField(placeholder: "Nachfragen", submit: "Fragen", lines: 1...6, text: $question, isSending: session.ask.isSending) { web in
                            await ask(question, web: web)
                        }
                    }
                }
                .foregroundStyle(Ink.ink)
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
                .frame(maxWidth: 640)
            }
            .frame(maxWidth: .infinity)
            .background(Ink.paper)
        }
    }

    @discardableResult
    private func ask(_ text: String, web: Bool = false, skill: String? = nil) async -> Bool {
        guard await session.ask.ask(text, web: web, skill: skill, thread: id) != nil else { return false }
        await store.load()
        return true
    }

    private func delete() async {
        guard await store.delete() else { return }
        model.askPath.removeAll { $0 == .thread(id) }
    }

    private func openNote(_ path: String) {
        session.toasts.signal(.selection)
        model.open(page: .note(path: path, anchor: nil))
    }
}

// MARK: Teile

/// Frage: der Skill, der Text (langes Material gekürzt, ein Tipp zeigt alles) und „mit Internet“.
private struct AskQuestionView: View {
    let question: AskQuestion
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            InkLine().padding(.bottom, 12)
            if let skill = question.skill { Text(verbatim: skill.title).font(question.text.isEmpty ? .title3.weight(.semibold) : .subheadline).foregroundStyle(question.text.isEmpty ? Ink.ink : Ink.muted) }
            if !question.text.isEmpty {
                let isLong = question.text.count > 400
                Text(verbatim: question.text).font(isLong ? .body : .title3.weight(.semibold)).lineLimit(isLong && !isExpanded ? 6 : nil).textSelection(.enabled)
                if isLong {
                    Button(isExpanded ? "Weniger" : "Alles zeigen") { isExpanded.toggle() }
                        .font(.subheadline.weight(.medium))
                        .frame(minHeight: 44)
                }
            }
            if question.web == true { Text("mit Internet").font(.footnote).foregroundStyle(Ink.muted) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Laufende Antwort: was Claude gerade tut und was es schon gelesen hat.
private struct AskWaitingView: View {
    let answer: AskAnswer
    let openNote: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                ProgressView().accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: answer.status == "wartet" ? "Wartet, bis Claude frei ist" : answer.step ?? "Claude sucht im Vault")
                    if let count = answer.progress, count > 0 {
                        Text("\(count) \(count == 1 ? "Notiz" : "Notizen") gelesen").font(.footnote.monospacedDigit()).foregroundStyle(Ink.muted)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.updatesFrequently)
            if !answer.read.isEmpty { AskNoteList(title: "Gelesen", notes: answer.read, openNote: openNote) }
        }
    }
}

/// Gelesene Notizen und Webseiten, zugeklappt.
private struct AskSources: View {
    let answer: AskAnswer
    let openNote: (String) -> Void

    var body: some View {
        if !answer.read.isEmpty || !answer.web.isEmpty {
            DisclosureGroup {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(answer.read) { note in AskNoteLink(title: note.title) { openNote(note.path) } }
                    ForEach(Array(answer.web.enumerated()), id: \.offset) { _, page in
                        AskNoteLink(title: page.title, symbol: "arrow.up.right") {
                            // Nur Webseiten; andere Adressen hat der Server schon aussortiert.
                            if let url = URL(string: page.url), url.scheme?.hasPrefix("http") == true { ExternalLink.open(url) }
                        }
                        .accessibilityHint("Öffnet die Webseite")
                    }
                }
                .padding(.top, 4)
            } label: {
                Text(verbatim: summary).font(.subheadline).foregroundStyle(Ink.muted).multilineTextAlignment(.leading).frame(minHeight: 44)
            }
            .tint(Ink.muted)
        }
    }

    private var summary: String {
        let notes = answer.read.count, pages = answer.web.count
        return [
            notes > 0 ? "\(notes) \(notes == 1 ? "Notiz" : "Notizen") gelesen" : nil,
            pages > 0 ? "\(pages) \(pages == 1 ? "Webseite" : "Webseiten")" : nil,
        ].compactMap { $0 }.joined(separator: ", ")
    }
}

struct AskNoteList: View {
    let title: String
    let notes: [NoteRef]
    let openNote: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
            ForEach(notes) { note in AskNoteLink(title: note.title) { openNote(note.path) } }
        }
    }
}

/// Link auf eine Notiz oder Webseite als ganze Zeile.
struct AskNoteLink: View {
    let title: String
    var symbol = "chevron.right"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(verbatim: title).underline(color: Ink.lineStrong).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Image(systemName: symbol).font(.footnote).foregroundStyle(Ink.muted).accessibilityHidden(true)
            }
            .foregroundStyle(Ink.ink)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
