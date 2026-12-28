import CockpitShared
import SwiftUI

/// Tagesplanung oder Tagesabschluss: ausfüllen, abschicken, danach die Auswertung und alles, was
/// der Server eingetragen hat, jeweils mit „Rückgängig“.
@MainActor
struct SheetScreen: View {
    let model: AppModel
    let session: CockpitSession
    let kind: SheetKind

    @State private var renews = false

    private var store: SheetStore { session.sheets }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(store.outdated(kind)) { draft in
                    SheetRejected(draft: draft, error: draft.error ?? "Der Bogen wurde neu vorbereitet. Deine Antworten auf die alte Fassung kannst du in die neue übernehmen.", store: store, canResend: false, canAdopt: true)
                }
                if let sheet = store.sheet(kind), store.creating != kind {
                    content(sheet)
                } else if store.isPreparing(kind) {
                    preparing
                } else {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(kind.isRitual ? "Der Bogen ist noch nicht vorbereitet." : "Der Bogen für \(span) ist noch nicht vorbereitet.")
                        Button("Jetzt vorbereiten") { Task { _ = await store.create(kind) } }
                            .buttonStyle(InkButton(filled: true, wide: true))
                    }
                    .padding(.top, 24)
                }
            }
            .foregroundStyle(Ink.ink)
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Ink.paper)
        .tint(Ink.ink)
        .refreshable { await store.refresh() }
        .toasts(session.toasts)
        .toolbar(.hidden, for: .tabBar)
        .navigationTitle(kind.title)
        .navigationSubtitle(span)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if store.sheet(kind) != nil, store.creating == nil {
                Menu {
                    Button("Neu vorbereiten", systemImage: "arrow.clockwise") { renews = true }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Mehr")
            }
        }
        .confirmationDialog("Bogen neu vorbereiten?", isPresented: $renews, titleVisibility: .visible) {
            Button("Neu vorbereiten") { Task { _ = await store.create(kind, renew: true) } }
        } message: {
            Text("Der bisherige Bogen wird aufgehoben. Schon Eingetragenes bleibt, wie es ist.")
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            SpokenStrip(dictation: session.dictation, capture: session.week.capture)
                .padding(.horizontal, 20)
                // Leer wäre die Leiste nur so breit wie ihr Rand und stünde als Fleck über dem Text.
                .frame(maxWidth: .infinity)
                .background(Ink.paper)
        }
    }

    /// Tag oder Woche, um die es geht.
    private var span: String {
        if kind.isRitual { return store.day?.ritual(kind)?.title ?? "" }
        guard kind.isWeekly else { return CockpitFormat.fullDay(store.date) }
        let slot = kind == .weekPlan ? store.day?.weekly?.plan : store.day?.weekly?.review
        guard let monday = slot?.date ?? store.sheet(kind)?.date else { return "die Woche" }
        return "die Woche ab \(CockpitFormat.shortDay(monday))"
    }

    private var preparing: some View {
        VStack(alignment: .leading, spacing: 12) {
            ProgressView()
            Text("Claude liest Aufgaben, Termine und Notizen und stellt den Bogen zusammen.")
            Text("Das dauert meist unter einer Minute. Du kannst die App solange verlassen.").font(.subheadline).foregroundStyle(Ink.muted)
        }
        .padding(.top, 24)
    }

    @ViewBuilder private func content(_ sheet: DaySheet) -> some View {
        let draft = store.draft(for: sheet)
        if let draft, let error = draft.error {
            SheetRejected(draft: draft, error: error, store: store, canResend: sheet.state == .open)
        }
        if draft?.isSubmitted == true, sheet.state == .open {
            note("Abgeschickt. Der Bogen wartet auf dem Gerät und geht mit Netz von selbst raus.")
            Button("Jetzt senden") { Task { await store.refresh() } }.buttonStyle(InkButton()).padding(.top, 12)
        } else if sheet.state == .open, sheet.interview?.steps.isEmpty == false {
            interview(sheet)
        } else if sheet.state == .open {
            form(sheet, draft: draft)
        } else {
            SheetResult(sheet: sheet, store: store, model: model)
        }
    }

    private var submitTitle: String {
        switch kind {
        case .plan: "Tag festlegen"
        case .review: "Tag abschließen"
        case .weekPlan: "Woche festlegen"
        case .weekReview: "Woche abschließen"
        case .stormReview: "Feuersturm abschließen"
        case .ashes: "Festhalten"
        case .eraReview: "Jahr abschließen"
        case .stormPlan: "Feuersturm festlegen"
        case .flightPlan: "Flug festlegen"
        case .cycleRetro: "Zyklus abschließen"
        case .unknown: "Abschicken"
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).padding(.top, 24)
    }

    @ViewBuilder private func form(_ sheet: DaySheet, draft: SheetDrafts.Draft?) -> some View {
        let confirmed = sheet.blocks.filter { store.answer($0, in: sheet).confirmed }.count
        let open = sheet.blocks.filter { $0.suggestion != nil && !store.answer($0, in: sheet).confirmed }
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: sheet.situation).font(.body)
            if sheet.source == "short" {
                Text("Kurzer Bogen: Claude war beim Vorbereiten nicht erreichbar.").font(.footnote).foregroundStyle(Ink.muted)
            }
        }
        .padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { InkLine() }
        ForEach(sheet.blocks) { block in
            SheetBlockView(block: block, sheet: sheet, store: store, dictation: session.dictation)
        }
        // Ohne Wochenziel gibt es keine Feuer-Notiz; der Server nähme den Bogen nicht an.
        let missesGoal = kind == .weekPlan && !sheet.blocks.contains { $0.use == "goal" && store.answer($0, in: sheet).confirmed }
        VStack(alignment: .leading, spacing: 12) {
            if missesGoal { Text("Es fehlt noch, worum es diese Woche geht.").font(.subheadline) }
            if let error = store.storageError { Text(error).font(.footnote).foregroundStyle(Ink.signal) }
            Text("\(confirmed) von \(sheet.blocks.count) beantwortet\(open.isEmpty ? "" : ". Nicht bestätigte Vorschläge zählen nicht").")
                .font(.subheadline)
                .foregroundStyle(Ink.muted)
            if !open.isEmpty {
                Button(open.count == 1 ? "Vorschlag übernehmen" : "Alle \(open.count) Vorschläge übernehmen") {
                    for block in open { store.set(store.answer(block, in: sheet).value, for: block, in: sheet) }
                }
                .buttonStyle(InkButton(wide: true))
            }
            Button(sheet.free && !kind.isRitual ? "Festhalten" : submitTitle) {
                if !sheet.free, kind == .plan || kind == .weekPlan { UsageDays().note(.planned) }
                Task { await store.submit(sheet) }
            }
            .buttonStyle(InkButton(filled: true, wide: true))
            .disabled(confirmed == 0 || missesGoal || session.dictation.recording != nil || session.dictation.transcribing != nil)
        }
        .padding(.top, 20)
    }
}

// MARK: Interview

extension SheetScreen {
    /// Größere Bögen Abschnitt für Abschnitt: oben, wo man steht und wie Claude anknüpft, darunter
    /// die Bausteine des Abschnitts. Weiter sichert ihn auf dem Server, dann schärft Claude den nächsten.
    @ViewBuilder func interview(_ sheet: DaySheet) -> some View {
        let count = sheet.interview?.steps.count ?? 1
        let n = store.step(of: sheet)
        let last = n == count - 1
        VStack(alignment: .leading, spacing: 8) {
            // Wie viele Abschnitte es werden, entscheidet Claude unterwegs; sicher ist nur der letzte.
            Text(last && n > 0 ? "Abschnitt \(n + 1), der letzte" : "Abschnitt \(n + 1)").font(.footnote.weight(.medium)).foregroundStyle(Ink.muted)
            if n == 0 {
                Text(verbatim: sheet.situation).font(.body)
                if sheet.source == "short" {
                    Text("Kurzer Bogen: Claude war beim Vorbereiten nicht erreichbar.").font(.footnote).foregroundStyle(Ink.muted)
                }
            } else if let bridge = sheet.interview?.bridge(n) {
                Text(verbatim: bridge).font(.body)
            }
        }
        .padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { InkLine() }
        if n > 0 { earlier(sheet, upTo: n) }
        if store.waitsForRefinement(sheet) {
            VStack(alignment: .leading, spacing: 12) {
                ProgressView()
                Text("Claude liest deine Antworten und schärft die nächsten Fragen.")
                Button("Nicht warten") { store.skipRefinement(sheet) }.buttonStyle(InkButton())
            }
            .padding(.top, 24)
            .task(id: "\(sheet.id)/\(n)") {
                // Länger als eine halbe Minute soll niemand warten; dann gilt der vorbereitete Abschnitt.
                guard (try? await Task.sleep(for: .seconds(30))) != nil else { return }
                store.skipRefinement(sheet)
            }
        } else {
            ForEach(sheet.blocks(ofStep: n)) { block in
                SheetBlockView(block: block, sheet: sheet, store: store, dictation: session.dictation)
                    // Hat Claude den Baustein überarbeitet, beginnt seine Ansicht neu.
                    .id("\(block.id)|\(block.kind.rawValue)|\(block.question)|\(block.options.count)")
            }
            interviewButtons(sheet, step: n, last: last)
        }
    }

    /// Was in den Abschnitten davor beantwortet ist, kurz; Zurück führt hin.
    @ViewBuilder private func earlier(_ sheet: DaySheet, upTo n: Int) -> some View {
        let answered = (0..<n).flatMap { sheet.blocks(ofStep: $0) }.compactMap { block -> (String, String)? in
            let answer = store.answer(block, in: sheet)
            guard answer.confirmed || answer.value.hasRemark else { return nil }
            let own = answer.value.hasRemark ? answer.value.remark : nil
            return (block.question, [answer.confirmed ? Self.summary(block, answer.value) : nil, own].compactMap { $0 }.joined(separator: " – "))
        }
        if !answered.isEmpty {
            DisclosureGroup("Bisher \(answered.count) beantwortet") {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(answered.indices, id: \.self) { i in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: answered[i].0).font(.footnote).foregroundStyle(Ink.muted)
                            Text(verbatim: answered[i].1).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.top, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.subheadline)
            .padding(.vertical, 12)
        }
    }

    static func summary(_ block: SheetBlock, _ value: SheetValue) -> String {
        if let text = value.text, !text.isEmpty { return text }
        if let number = value.number { return "\(number) von \(block.max)" }
        if let option = value.option { return block.option(option)?.text ?? option }
        if let options = value.options { return options.isEmpty ? "nichts davon" : options.compactMap { block.option($0)?.text }.joined(separator: ", ") }
        return "beantwortet"
    }

    @ViewBuilder private func interviewButtons(_ sheet: DaySheet, step n: Int, last: Bool) -> some View {
        let confirmed = sheet.blocks.filter { store.answer($0, in: sheet).confirmed }.count
        let missesGoal = kind == .weekPlan && !sheet.blocks.contains { $0.use == "goal" && store.answer($0, in: sheet).confirmed }
        let speaking = session.dictation.recording != nil || session.dictation.transcribing != nil
        let open = sheet.blocks(ofStep: n).filter { $0.suggestion != nil && !store.answer($0, in: sheet).confirmed }
        VStack(alignment: .leading, spacing: 12) {
            if let error = store.storageError { Text(error).font(.footnote).foregroundStyle(Ink.signal) }
            if !open.isEmpty {
                Text("Nicht bestätigte Vorschläge zählen nicht.").font(.subheadline).foregroundStyle(Ink.muted)
                Button(open.count == 1 ? "Vorschlag übernehmen" : "Alle \(open.count) Vorschläge übernehmen") {
                    for block in open { store.set(store.answer(block, in: sheet).value, for: block, in: sheet) }
                }
                .buttonStyle(InkButton(wide: true))
            }
            if last, missesGoal { Text("Es fehlt noch, worum es diese Woche geht.").font(.subheadline) }
            HStack(spacing: 12) {
                if n > 0 {
                    Button("Zurück") { store.back(sheet) }.buttonStyle(InkButton())
                }
                if last {
                    Button(submitTitle) {
                        if kind == .weekPlan { UsageDays().note(.planned) }
                        Task { await store.submit(sheet) }
                    }
                    .buttonStyle(InkButton(filled: true, wide: true))
                    .disabled(confirmed == 0 || missesGoal || speaking)
                } else {
                    Button("Weiter") { Task { await store.next(sheet) } }
                        .buttonStyle(InkButton(filled: true, wide: true))
                        .disabled(speaking)
                }
            }
        }
        .padding(.top, 20)
    }
}

/// Der Server hat die Antworten nicht genommen; sie stehen hier, bis man sie verwirft.
@MainActor
private struct SheetRejected: View {
    let draft: SheetDrafts.Draft
    let error: String
    let store: SheetStore
    let canResend: Bool
    /// Antworten einer alten Fassung lassen sich in die neue übernehmen.
    var canAdopt = false

    @State private var drops = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Nicht eingetragen").font(.headline)
            Text(verbatim: error).font(.subheadline).foregroundStyle(Ink.signal)
            ForEach(texts, id: \.0) { question, text in
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: question).font(.footnote).foregroundStyle(Ink.muted)
                    Text(verbatim: text).textSelection(.enabled)
                }
            }
            HStack {
                if canResend { Button("Noch einmal senden") { Task { await store.submit(draft.sheet) } }.buttonStyle(InkButton()) }
                if canAdopt {
                    Button("Übernehmen") {
                        let taken = store.adopt(draft)
                        store.notify(taken == 0 ? "Nichts davon passt in die neue Fassung." : taken == 1 ? "Eine Antwort übernommen." : "\(taken) Antworten übernommen.")
                    }
                    .buttonStyle(InkButton(filled: true))
                }
                Button("Verwerfen") { drops = true }.buttonStyle(InkButton())
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Ink.signal) }
        .padding(.top, 16)
        .confirmationDialog("Diese Antworten verwerfen?", isPresented: $drops, titleVisibility: .visible) {
            Button("Verwerfen", role: .destructive) { store.drop(draft) }
        }
    }

    /// Was selbst geschrieben oder gesprochen wurde; Tipps sind schnell wiederholt.
    private var texts: [(String, String)] {
        draft.sheet.blocks.compactMap { block in
            draft.answers[block.id]?.value.text.flatMap { $0.isEmpty ? nil : (block.question, $0) }
        }
    }
}

/// Auswertung und Einträge eines abgeschickten Bogens.
@MainActor
struct SheetResult: View {
    let sheet: DaySheet
    let store: SheetStore
    let model: AppModel

    @State private var ownAnswer = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            evaluation
            if !sheet.entries.isEmpty { entries }
        }
        .padding(.top, 20)
    }

    @ViewBuilder private var evaluation: some View {
        if let result = sheet.evaluation {
            VStack(alignment: .leading, spacing: 14) {
                if let score = result.score {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text("\(score)").font(.system(size: 34, weight: .semibold)).monospacedDigit()
                        if let reason = result.scoreReason { Text(verbatim: reason).font(.subheadline).foregroundStyle(Ink.muted) }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Wert \(score). \(result.scoreReason ?? "")")
                }
                Text(verbatim: result.conclusion)
                ForEach(result.patterns, id: \.self) { Text(verbatim: $0).font(.subheadline).foregroundStyle(Ink.ink2) }
                if let question = result.question { self.question(question) }
            }
            if !result.tasks.isEmpty {
                InkSection(title: "Als Aufgabe übernehmen?") {
                    ForEach(result.tasks) { proposal in
                        HStack(alignment: .top, spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: proposal.title)
                                Text(verbatim: proposal.reason).font(.footnote).foregroundStyle(Ink.muted)
                            }
                            Spacer(minLength: 0)
                            if proposal.entry != nil {
                                Label("In Zunder", systemImage: "checkmark").font(.subheadline).foregroundStyle(Ink.muted).frame(minHeight: 44)
                            } else {
                                Button("Anlegen") { Task { await store.accept(proposal, in: sheet) } }
                                    .buttonStyle(InkButton())
                                    .disabled(store.busy.contains(proposal.id))
                            }
                        }
                        .padding(.vertical, 10)
                        InkLine()
                    }
                }
            }
        } else if sheet.state == .working {
            HStack(spacing: 10) {
                ProgressView()
                Text("Eingetragen wird sofort, Claude wertet noch aus.")
            }
        }
        if let error = sheet.evaluationError {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: error).font(.subheadline).foregroundStyle(Ink.signal)
                retry("Noch einmal auswerten")
            }
        }
    }

    @ViewBuilder private func question(_ question: SheetEvaluation.Question) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: question.text).font(.headline)
            if let answer = question.answer {
                Text(verbatim: answer).foregroundStyle(Ink.ink2)
            } else {
                FlowLayout(spacing: 6) {
                    ForEach(question.options, id: \.self) { option in
                        InkChip(text: option, isOn: false) { send(option) }
                    }
                }
                HStack {
                    TextField("Eigene Antwort", text: $ownAnswer, axis: .vertical)
                        .padding(12)
                        .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.lineStrong) }
                    Button("Senden") { send(ownAnswer) }
                        .buttonStyle(InkButton())
                        .disabled(ownAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .disabled(store.busy.contains(sheet.id))
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Ink.ink) }
    }

    private func send(_ text: String) { Task { await store.answerQuestion(text, in: sheet) } }

    private var entries: some View {
        InkSection(title: "Eingetragen", note: sheet.failedEntries.isEmpty ? nil : "\(sheet.failedEntries.count) offen") {
            ForEach(sheet.entries) { entry in
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: entry.title)
                            .strikethrough(entry.state == .undone)
                            .foregroundStyle(entry.state == .undone ? Ink.muted : Ink.ink)
                        if let message = entry.message {
                            Text(verbatim: message).font(.footnote).foregroundStyle(entry.state == .failed ? Ink.signal : Ink.muted)
                        }
                        if let path = entry.path, entry.state == .applied {
                            Button("Notiz öffnen") { model.open(page: .note(path: path, anchor: nil)) }
                                .font(.footnote.weight(.medium))
                                .frame(minHeight: 32)
                        }
                    }
                    Spacer(minLength: 0)
                    status(entry)
                }
                .buttonStyle(.plain)
                .padding(.vertical, 10)
                InkLine()
            }
            if !sheet.failedEntries.isEmpty, sheet.state != .working { retry("Offenes noch einmal eintragen").padding(.top, 12) }
        }
    }

    @ViewBuilder private func status(_ entry: SheetEntry) -> some View {
        switch entry.state {
        case .applied:
            Button {
                Task { await store.undo(entry, in: sheet) }
            } label: {
                Image(systemName: "arrow.uturn.backward").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(store.busy.contains(entry.id) || sheet.state == .working)
            .accessibilityLabel("\(entry.title) rückgängig")
        case .undone: Text("Zurückgenommen").font(.footnote).foregroundStyle(Ink.muted)
        case .failed: Text("Offen").font(.footnote).foregroundStyle(Ink.signal)
        case .pending, .unknown: ProgressView().controlSize(.small)
        }
    }

    private func retry(_ title: String) -> some View {
        Button(title) { Task { await store.retry(sheet) } }
            .buttonStyle(InkButton())
            .disabled(store.busy.contains(sheet.id))
    }
}
