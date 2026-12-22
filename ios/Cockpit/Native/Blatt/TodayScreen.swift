import CockpitShared
import SwiftUI

/// Das Blatt: worum es diese Woche geht, der Bogen, der gerade dran ist, Aufgaben in der
/// Reihenfolge aus Zunder und die Termine. Zeigt sofort den letzten Stand.
@MainActor
struct TodayScreen: View {
    let model: AppModel
    let session: CockpitSession

    @FocusState private var captureFocused: Bool

    private var store: SheetStore { session.sheets }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if store.isOff {
                    off
                } else if let day = store.day {
                    content(day)
                } else if store.state.isRefreshing {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                } else {
                    missing
                }
            }
            .foregroundStyle(Ink.ink)
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Ink.paper)
        .tint(Ink.ink)
        .refreshable { await store.refresh() }
        .toasts(session.toasts)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CaptureBar(store: session.week.capture, model: model, focused: $captureFocused)
        }
        .navigationTitle(CockpitFormat.weekday(store.date))
        .navigationSubtitle(CockpitFormat.dayAndMonth(store.date))
        .toolbarTitleDisplayMode(.inlineLarge)
        .toolbar { toolbar }
        .task { if store.day == nil { await store.load() } }
        .onChange(of: model.captureFocusRequest) { _, _ in if model.todayPath.isEmpty { captureFocused = true } }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { Task { await store.move(by: -1) } } label: { Image(systemName: "chevron.left") }
                .disabled(store.neighbour(-1) == nil)
                .accessibilityLabel("Vorheriger Tag")
            Button { Task { await store.move(by: 1) } } label: { Image(systemName: "chevron.right") }
                .disabled(store.neighbour(1) == nil)
                .accessibilityLabel("Nächster Tag")
        }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if !store.isToday { Button("Heute", systemImage: "arrow.uturn.backward") { Task { await store.load() } } }
                if store.day?.free == true, store.day?.plan?.state != .done {
                    Button("Trotzdem planen", systemImage: "list.bullet") {
                        model.todayPath.append(.sheet(.plan))
                        Task { _ = await store.create(.plan, free: false, renew: store.day?.plan != nil) }
                    }
                }
                Button("Woche", systemImage: "calendar") { model.showWeek(nil) }
                Button("Hinzufügen", systemImage: "plus") { model.showsAdd = true }
                Button("Einstellungen", systemImage: "gearshape") { model.open(page: .settings(section: nil)) }
            } label: {
                Image(systemName: "ellipsis")
            }
            .accessibilityLabel("Mehr")
        }
    }

    // MARK: Inhalt

    @ViewBuilder private func content(_ day: SheetDay) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            status(day)
            if let goal = day.goal, !day.free {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Diese Woche").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
                    Text(verbatim: goal).font(.title3.weight(.semibold))
                }
                .accessibilityElement(children: .combine)
            }
            if day.free { Text(day.date == day.today ? "Heute ist frei." : "Dieser Tag ist frei.").font(.title3.weight(.semibold)) }
            sheets(day)
        }
        inbox(day)
        if !day.free { tasks(day) }
        events(day)
    }

    /// Woher der Stand kommt, nur wenn es etwas zu sagen gibt.
    @ViewBuilder private func status(_ day: SheetDay) -> some View {
        let offline = store.state.isStale && !store.state.isRefreshing
        if offline, let updated = store.state.lastUpdated {
            Label("Ohne Verbindung. Stand von \(CockpitFormat.savedAt(updated))", systemImage: "wifi.slash")
                .font(.footnote).foregroundStyle(Ink.muted)
        }
        if !day.missingSources.isEmpty {
            Text("Gerade nicht erreichbar: \(day.missingSources.joined(separator: ", ")).").font(.footnote).foregroundStyle(Ink.signal)
        }
    }

    // MARK: Bögen

    /// Der Bogen, der jetzt dran ist: ab dem Abend und für vergangene Tage der Abschluss.
    private func current(_ day: SheetDay) -> SheetKind {
        if day.date < day.today { return .review }
        if day.date > day.today { return .plan }
        return Calendar.current.component(.hour, from: .now) >= day.reviewHour ? .review : .plan
    }

    /// Sonntag und Montag: Die Woche wechselt, da stehen ihre Bögen oben.
    private func isTurnOfWeek(_ day: SheetDay) -> Bool {
        guard let date = CockpitFormat.day(from: day.date, in: .current) else { return false }
        return [1, 2].contains(Calendar.current.component(.weekday, from: date))
    }

    /// Rückblick vor Planung; Fertiges verschwindet, sobald die Woche läuft.
    private func weeklyKinds(_ day: SheetDay) -> [SheetKind] {
        guard let weekly = day.weekly else { return [] }
        return [(SheetKind.weekReview, weekly.review), (.weekPlan, weekly.plan)]
            .filter { $1.ok && (isTurnOfWeek(day) || $1.sheet?.state != .done) }
            .map(\.0)
    }

    @ViewBuilder private func sheets(_ day: SheetDay) -> some View {
        let kind = current(day)
        let isTurn = isTurnOfWeek(day)
        let weekly = weeklyKinds(day)
        ForEach(weekly, id: \.self) { SheetCard(kind: $0, store: store, model: model, isMain: isTurn && $0 == weekly.first && store.sheet($0)?.state != .done) }
        if isTurn, let hint = day.weekly?.plan.hint { Text(verbatim: hint).font(.footnote).foregroundStyle(Ink.muted) }
        // Am freien Tag drängt sich nichts auf.
        SheetCard(kind: kind, store: store, model: model, isMain: !day.free)
        if !day.free, kind == .review || day.review != nil {
            SheetCard(kind: kind == .review ? .plan : .review, store: store, model: model, isMain: false)
        }
        ForEach(store.unfinished + store.rejected.filter { store.openingDay($0.sheet) != day.date }) { draft in
            Button {
                Task {
                    await store.load(store.openingDay(draft.sheet))
                    model.todayPath.append(.sheet(draft.sheet.kind))
                }
            } label: {
                line("\(draft.sheet.kind.title) vom \(CockpitFormat.shortDay(draft.sheet.date))", draft.error == nil ? "angefangen" : "nicht angekommen")
            }
            .buttonStyle(.plain)
        }
    }

    private func line(_ title: String, _ state: String) -> some View {
        HStack {
            Text(verbatim: title)
            Spacer()
            Text(verbatim: state).foregroundStyle(Ink.muted)
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.muted).accessibilityHidden(true)
        }
        .font(.subheadline)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    // MARK: Eingang

    /// Was eingegangen ist und wo es liegt; ein Tipp lenkt um. Offenes steht oben.
    @ViewBuilder private func inbox(_ day: SheetDay) -> some View {
        let items = (day.inbox ?? []).filter { $0.state != .removed }
        if !items.isEmpty {
            InkSection(title: "Eingang") {
                ForEach(items.filter { $0.state != .filed } + items.filter { $0.state == .filed }) { item in
                    inboxRow(item)
                    InkLine()
                }
            }
        }
    }

    private func inboxRow(_ item: InboxItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: item.text).lineLimit(3)
            Text(verbatim: inboxState(item)).font(.footnote).foregroundStyle(item.error == nil ? Ink.muted : Ink.signal)
            if item.state != .sorting {
                HStack(spacing: 6) {
                    ForEach(CapturePlace.targets, id: \.self) { place in
                        InkChip(text: place.title, isOn: item.state == .filed && item.place == place) { Task { await store.move(item, to: place) } }
                    }
                    Spacer(minLength: 0)
                    Button { Task { await store.remove(item) } } label: {
                        Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Zurücknehmen")
                }
                .disabled(store.busy.contains(item.id))
            }
        }
        .padding(.vertical, 12)
    }

    private func inboxState(_ item: InboxItem) -> String {
        if let error = item.error { return "Noch nicht abgelegt: \(error)" }
        switch item.state {
        case .sorting: return "Wird eingeordnet"
        case .answer: return "Antwort auf: \(item.location ?? "")"
        case .filed where item.target == "answer": return "Steht im Bogen: \(item.location ?? "")"
        case .filed: return item.location ?? "Abgelegt"
        case .open, .removed: return "Wohin damit?"
        }
    }

    // MARK: Aufgaben und Termine

    @ViewBuilder private func tasks(_ day: SheetDay) -> some View {
        InkSection(title: "Aufgaben", note: day.tasks.isEmpty ? nil : "\(day.tasks.filter { !$0.isDone }.count)") {
            if day.tasks.isEmpty, day.done.isEmpty {
                Text("Für diesen Tag steht nichts an.").foregroundStyle(Ink.muted).padding(.vertical, 14)
            }
            ForEach(day.tasks + day.done) { task in
                row(task)
                InkLine()
            }
        }
    }

    private func row(_ task: SheetTask) -> some View {
        HStack(spacing: 0) {
            Button {
                Task { await store.toggle(task) }
            } label: {
                InkCheck(isOn: task.isDone).frame(width: 44, height: 48).contentShape(Rectangle())
            }
            .disabled(store.busy.contains(task.id))
            .accessibilityLabel(task.isDone ? "\(task.title) wieder öffnen" : "\(task.title) erledigen")
            .padding(.leading, -12)
            Button {
                if let url = task.url { ExternalLink.openApp(url) }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: task.title)
                        .fontWeight(task.flame ? .semibold : .regular)
                        .strikethrough(task.isDone)
                        .foregroundStyle(task.isDone ? Ink.muted : Ink.ink)
                    if let detail = detail(task) { Text(verbatim: detail).font(.footnote).foregroundStyle(Ink.muted) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityHint("Öffnet die Aufgabe in Zunder")
        }
        .buttonStyle(.plain)
    }

    private func detail(_ task: SheetTask) -> String? {
        let parts = [task.running ? "Flamme brennt" : task.flame ? "Flamme" : nil, task.forWhom == "andere" ? "für andere" : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    @ViewBuilder private func events(_ day: SheetDay) -> some View {
        if !day.events.isEmpty || !day.upcoming.isEmpty {
            InkSection(title: "Termine") {
                if day.events.contains(where: { !$0.allDay }) {
                    DayAxis(events: day.events, slot: flameSlot(day), now: day.date == day.today ? .now : nil).padding(.top, 14)
                }
                ForEach(day.events) { event(verbatimTime: $0.time, $0) }
                if !day.upcoming.isEmpty {
                    Text("Danach").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted).padding(.top, 18).padding(.bottom, 4)
                    ForEach(day.upcoming) { event(verbatimTime: "\(CockpitFormat.shortDay($0.date)) \($0.from ?? "")", $0) }
                }
            }
        }
    }

    private func flameSlot(_ day: SheetDay) -> (from: String, to: String)? {
        guard let plan = day.plan, plan.state != .open, let block = plan.blocks.first(where: { $0.kind == .timeslot }),
              let answer = plan.answers[block.id], let from = answer.from, let to = answer.to
        else { return nil }
        return (from, to)
    }

    private func event(verbatimTime time: String, _ event: SheetEvent) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: time).font(Ink.mono).foregroundStyle(Ink.muted).frame(width: 104, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: event.title)
                if let location = event.location, !location.isEmpty { Text(verbatim: location).font(.footnote).foregroundStyle(Ink.muted) }
            }
        }
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }

    // MARK: Leer

    private var off: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Der Tagesbogen ist ausgeschaltet.").font(.title3.weight(.semibold))
            Text("Eingeschaltet bereitet Claude Planung und Abschluss jeden Tag vor.").foregroundStyle(Ink.muted)
            Button("Einstellungen öffnen") { model.open(page: .settings(section: "lesestapel")) }.buttonStyle(InkButton(filled: true, wide: true))
            Button("Woche ansehen") { model.showWeek(nil) }.buttonStyle(InkButton(wide: true))
        }
        .padding(.top, 24)
    }

    @ViewBuilder private var missing: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Für diesen Tag liegt nichts auf dem Gerät.").font(.title3.weight(.semibold))
            if let error = store.state.error { Text(verbatim: error.message).foregroundStyle(Ink.muted) }
            Button("Erneut laden") { Task { await store.refresh() } }.buttonStyle(InkButton(wide: true))
            ForEach(SheetKind.allCases.filter { store.sheet($0) != nil }, id: \.self) { kind in
                Button { model.todayPath.append(.sheet(kind)) } label: { line(kind.title, "auf dem Gerät") }.buttonStyle(.plain)
            }
        }
        .padding(.top, 24)
    }
}

/// Ein Bogen auf dem Blatt: als Kasten mit der Lage, wenn er dran ist, sonst als Zeile.
@MainActor
private struct SheetCard: View {
    let kind: SheetKind
    let store: SheetStore
    let model: AppModel
    let isMain: Bool

    var body: some View {
        let sheet = store.sheet(kind)
        let draft = sheet.flatMap { store.draft(for: $0) }
        if isMain {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    Text(kind.title).font(.headline)
                    Spacer()
                    Text(state(sheet, draft)).font(.footnote).foregroundStyle(draft?.error == nil ? Ink.muted : Ink.signal)
                }
                if let text = sheet?.evaluation?.conclusion ?? sheet?.situation { Text(verbatim: text).font(.subheadline).foregroundStyle(Ink.ink2).lineLimit(5) }
                Button(title(sheet, draft)) { open(sheet) }
                    .buttonStyle(InkButton(filled: sheet?.state == .open || sheet == nil, wide: true))
                    .disabled(sheet == nil && isPreparing)
            }
            .padding(16)
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(sheet?.state == .open || sheet == nil ? Ink.ink : Ink.lineStrong) }
        } else {
            Button { open(sheet) } label: {
                HStack {
                    Text(isFree ? "Ein Satz für den Tag" : kind.title)
                    Spacer()
                    Text(isFree && sheet == nil ? "wenn du magst" : state(sheet, draft)).foregroundStyle(Ink.muted)
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.muted).accessibilityHidden(true)
                }
                .font(.subheadline)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var isFree: Bool { !kind.isWeekly && isFreeDay }
    private var isFreeDay: Bool { store.sheet(kind)?.free ?? store.day?.free ?? false }
    private var isPreparing: Bool { store.isPreparing(kind) }

    private func open(_ sheet: DaySheet?) {
        model.todayPath.append(.sheet(kind))
        if sheet == nil, !isPreparing { Task { _ = await store.create(kind) } }
    }

    private func state(_ sheet: DaySheet?, _ draft: SheetDrafts.Draft?) -> String {
        if draft?.error != nil || !store.outdated(kind).isEmpty { return "Antworten nicht eingetragen" }
        if draft?.isSubmitted == true { return "wartet auf Netz" }
        guard let sheet else { return isPreparing ? "wird vorbereitet" : "noch nicht vorbereitet" }
        switch sheet.state {
        case .open: return (draft?.confirmedCount ?? 0) > 0 ? "angefangen" : "bereit"
        case .working: return "wird ausgewertet"
        case .done, .unknown: return sheet.failedEntries.isEmpty ? "fertig" : "\(sheet.failedEntries.count) offen"
        }
    }

    private func title(_ sheet: DaySheet?, _ draft: SheetDrafts.Draft?) -> String {
        guard let sheet else { return isPreparing ? "Wird vorbereitet" : "Vorbereiten" }
        if sheet.state != .open || draft?.isSubmitted == true { return "Ansehen" }
        if (draft?.confirmedCount ?? 0) > 0 { return "Weiter ausfüllen" }
        if sheet.free { return "Ein Satz für heute" }
        switch kind {
        case .plan: return "Tag planen"
        case .review: return "Tag abschließen"
        case .weekPlan: return "Woche planen"
        case .weekReview: return "Woche abschließen"
        }
    }
}
