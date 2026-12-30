import CockpitShared
import SwiftUI

/// Das Blatt: worum es diese Woche geht, der Bogen, der gerade dran ist, Aufgaben in der
/// Reihenfolge aus Zunder und die Termine. Zeigt sofort den letzten Stand. Ohne Tagesbogen
/// (`/api/blatt` lehnt dann ab) kommen Aufgaben und Termine von heute aus der Woche.
@MainActor
struct TodayScreen: View {
    let model: AppModel
    let session: CockpitSession

    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var captureFocused: Bool
    @State private var compassOpen = false

    private var store: SheetStore { session.sheets }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                alert
                if store.isOff {
                    off
                    weekToday
                } else if let day = store.day {
                    content(day)
                } else if store.state.isRefreshing {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                } else {
                    missing
                    weekToday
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
        .refreshable {
            await store.refresh()
            if store.isOff || store.day == nil { await session.week.refresh() }
        }
        .toasts(session.toasts)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CaptureBar(store: session.week.capture, model: model, focused: $captureFocused)
        }
        .navigationTitle(CockpitFormat.weekday(store.date))
        .navigationSubtitle(CockpitFormat.dayAndMonth(store.date))
        .toolbarTitleDisplayMode(.inlineLarge)
        .toolbar { toolbar }
        .task { if store.day == nil { await store.load() } }
        .task(id: scenePhase) { if scenePhase == .active { UsageDays().note(.seen) } }
        .task { if session.week.model == nil { await session.week.load() } }
        // Zurück aus den Einstellungen: vielleicht ist der Tagesbogen jetzt an.
        .onChange(of: model.pageSheet == nil) { _, closed in
            if closed, store.isOff { Task { await store.refresh() } }
        }
        .onChange(of: model.captureFocusRequest) { _, _ in if model.todayPath.isEmpty { captureFocused = true } }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            // Ohne Tagesbogen gibt es nur heute.
            Button { Task { await store.move(by: -1) } } label: { Image(systemName: "chevron.left") }
                .disabled(store.isOff || store.neighbour(-1) == nil)
                .accessibilityLabel("Vorheriger Tag")
            Button { Task { await store.move(by: 1) } } label: { Image(systemName: "chevron.right") }
                .disabled(store.isOff || store.neighbour(1) == nil)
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
                Button("Phönix", systemImage: "flame") { model.open(page: .phoenix) }
                Button("Suche", systemImage: "magnifyingglass") { model.open(page: .search("")) }
                Button("Hinzufügen", systemImage: "plus") { model.showsAdd = true }
                Button("Einstellungen", systemImage: "gearshape") { model.open(page: .settings(section: nil)) }
                Section("Letzte 7 Tage auf diesem Gerät") {
                    Text("An \(UsageDays().count(.seen)) angesehen, an \(UsageDays().count(.planned)) geplant")
                }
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
            if let compass = day.compass, !day.free { self.compass(compass) }
            if let goal = day.goal, !day.free {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Diese Woche").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
                    Text(verbatim: goal).font(.title3.weight(.semibold))
                }
                .accessibilityElement(children: .combine)
                focusList("Außerdem", day.also)
                focusList("Bewusst später", day.later)
            }
            if day.free { Text(day.date == day.today ? "Heute ist frei." : "Dieser Tag ist frei.").font(.title3.weight(.semibold)) }
            sheets(day)
        }
        inbox(day)
        if !day.free { tasks(day) }
        events(day)
    }

    /// „Außerdem“ oder „Bewusst später“ unter dem Fokus, nur wenn die Feuer-Notiz dort etwas hat.
    @ViewBuilder private func focusList(_ label: String, _ items: [String]?) -> some View {
        if let items, !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: label).font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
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

    /// Phönix-Kompass: eingeklappt eine Zeile (Flug → Sturm · Woche), aufgeklappt Kurs, Richtung
    /// und Aufwinde. Fehlt eine Ebene, fällt ihre Zeile weg; der Name öffnet die Notiz.
    @ViewBuilder private func compass(_ compass: PhoenixCompass) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { compassOpen.toggle() }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("Phönix").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted)
                    Text(verbatim: compass.summary).font(.subheadline).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Ink.muted)
                        .rotationEffect(.degrees(compassOpen ? 90 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(compassOpen ? "Zuklappen" : "Kurs und Richtung zeigen")
            if compassOpen {
                if let flight = compass.flight {
                    compassRow("Kurs", flight.title, path: flight.path, text: flight.course,
                               extra: flight.startsOn.flatMap { PhoenixCompass.Storm.day($0) }.map { ["beginnt am \($0)"] } ?? [])
                }
                if let storm = compass.storm {
                    compassRow("Richtung", storm.label, path: storm.path, text: storm.direction, extra: [])
                    focusList("Aufwinde", storm.upwinds)
                }
                Button("Ganze Übersicht") { model.open(page: .phoenix) }
                    .font(.subheadline).foregroundStyle(Ink.muted).underline().buttonStyle(.plain)
            }
            Divider().overlay(Ink.line)
        }
    }

    private func compassRow(_ label: String, _ title: String, path: String, text: String?, extra: [String]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Button { model.open(page: .note(path: path, anchor: nil)) } label: {
                Text(verbatim: "\(label) · \(title)").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted).underline()
            }
            .buttonStyle(.plain)
            .accessibilityHint("Notiz öffnen")
            if let text { Text(verbatim: text) }
            ForEach(extra, id: \.self) { Text(verbatim: $0).font(.footnote).foregroundStyle(Ink.muted) }
        }
    }

    /// Woher der Stand kommt, nur wenn es etwas zu sagen gibt.
    @ViewBuilder private func status(_ day: SheetDay) -> some View {
        let offline = store.state.isStale && !store.state.isRefreshing
        if offline, let updated = store.state.lastUpdated { self.offline(updated) }
        if !day.missingSources.isEmpty {
            Text("Gerade nicht erreichbar: \(day.missingSources.joined(separator: ", ")).").font(.footnote).foregroundStyle(Ink.signal)
        }
    }

    private func offline(_ updated: Date) -> some View {
        Label("Ohne Verbindung. Stand von \(CockpitFormat.savedAt(updated))", systemImage: "wifi.slash")
            .font(.footnote).foregroundStyle(Ink.muted)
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
        ForEach(store.rituals, id: \.self) { SheetCard(kind: $0, store: store, model: model, isMain: !day.free && weekly.isEmpty && store.sheet($0)?.state != .done) }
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
                row(task.title, detail: detail(task), isDone: task.isDone, isFlame: task.flame, url: task.url, isBusy: store.busy.contains(task.id)) { await store.toggle(task) }
                InkLine()
            }
        }
    }

    private func row(_ title: String, detail: String?, isDone: Bool, isFlame: Bool, url: URL?, isBusy: Bool, toggle: @escaping @MainActor () async -> Void) -> some View {
        HStack(spacing: 0) {
            Button {
                Task { await toggle() }
            } label: {
                InkCheck(isOn: isDone).frame(width: 44, height: 48).contentShape(Rectangle())
            }
            .disabled(isBusy)
            .accessibilityLabel(isDone ? "\(title) wieder öffnen" : "\(title) erledigen")
            .padding(.leading, -12)
            Button {
                if let url { ExternalLink.openApp(url) }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title)
                        .fontWeight(isFlame ? .semibold : .regular)
                        .strikethrough(isDone)
                        .foregroundStyle(isDone ? Ink.muted : Ink.ink)
                    if let detail { Text(verbatim: detail).font(.footnote).foregroundStyle(Ink.muted) }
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
                ForEach(day.events) { event($0.time, $0.title, $0.location) }
                if !day.upcoming.isEmpty {
                    Text("Danach").font(.subheadline.weight(.medium)).foregroundStyle(Ink.muted).padding(.top, 18).padding(.bottom, 4)
                    ForEach(day.upcoming) { event("\(CockpitFormat.shortDay($0.date)) \($0.from ?? "")", $0.title, $0.location) }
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

    private func event(_ time: String, _ title: String, _ location: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: time).font(Ink.mono).foregroundStyle(Ink.muted).frame(width: 104, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                if let location, !location.isEmpty { Text(verbatim: location).font(.footnote).foregroundStyle(Ink.muted) }
            }
        }
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }

    // MARK: Ohne Tagesbogen

    /// Gestörte Dienste, führt zum Zustand.
    @ViewBuilder private var alert: some View {
        let failing = session.week.alert
        if !failing.isEmpty {
            Button { model.open(page: .health) } label: {
                Label("Störung: \(failing.map(\.name).joined(separator: ", "))", systemImage: "exclamationmark.triangle")
                    .font(.subheadline).foregroundStyle(Ink.signal)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Öffnet den Zustand der Dienste")
        }
    }

    private var off: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Der Tagesbogen ist ausgeschaltet.").font(.title3.weight(.semibold))
            Text("Eingeschaltet bereitet Claude Planung und Abschluss für Tag und Woche vor: Einstellungen → Lesestapel → Tagesbogen.").foregroundStyle(Ink.muted)
            Button("Einstellungen öffnen") { model.open(page: .settings(section: "lesestapel")) }.buttonStyle(InkButton(wide: true))
        }
        .padding(.top, 8)
    }

    /// Aufgaben und Termine von heute aus der Woche; ein gespeicherter Stand von gestern zählt nicht.
    @ViewBuilder private var weekToday: some View {
        let state = session.week.state
        if store.isToday, let week = session.week.model, week.today == store.date || !state.isStale {
            if state.isStale, !state.isRefreshing, let updated = state.lastUpdated { offline(updated) }
            tasks(week)
            events(week)
        } else if store.isOff {
            if state.isRefreshing {
                ProgressView().frame(maxWidth: .infinity)
            } else if let error = state.error {
                Text(verbatim: error.message).foregroundStyle(Ink.muted)
                Button("Erneut laden") { Task { await session.week.load() } }.buttonStyle(InkButton(wide: true))
            }
        }
    }

    private func tasks(_ week: WeekModel) -> some View {
        let tasks = week.todayTasks
        let error = week.rocks.error ?? week.tasks.error ?? week.flames.error
        return InkSection(title: "Aufgaben", note: tasks.isEmpty ? nil : "\(tasks.filter { !$0.isDone }.count)") {
            if let error {
                Text(verbatim: error.error).font(.footnote).foregroundStyle(error.unconfigured ? Ink.muted : Ink.signal).padding(.vertical, 14)
            } else if week.rocks.value?.partial == true {
                Text("Zunder hat nur teilweise geantwortet, es können Aufgaben fehlen.").font(.footnote).foregroundStyle(Ink.signal).padding(.vertical, 14)
            } else if tasks.isEmpty {
                Text("Heute ist nichts fällig.").foregroundStyle(Ink.muted).padding(.vertical, 14)
            }
            ForEach(tasks) { task in
                row(task.title, detail: task.running ? "Flamme brennt" : task.isFlame ? "Flamme" : task.overdue ? "überfällig" : nil, isDone: task.isDone, isFlame: task.isFlame, url: task.link, isBusy: session.week.busy.contains(task.id)) { await session.week.toggle(task) }
                InkLine()
            }
        }
    }

    private func events(_ week: WeekModel) -> some View {
        let events = week.todayCalendar?.events ?? []
        let errors = week.calendar.error.map { [$0.error] } ?? week.calendar.value?.errors.map { "\($0.calendar): \($0.error)" } ?? []
        return InkSection(title: "Termine") {
            ForEach(errors, id: \.self) { Text(verbatim: $0).font(.footnote).foregroundStyle(week.calendar.error?.unconfigured == true ? Ink.muted : Ink.signal).padding(.vertical, 14) }
            if events.isEmpty, errors.isEmpty { Text("Heute steht kein Termin an.").foregroundStyle(Ink.muted).padding(.vertical, 14) }
            ForEach(events) { event(time($0, in: week.timeZone), $0.title, $0.location) }
        }
    }

    private func time(_ event: CalendarEvent, in timeZone: TimeZone) -> String {
        guard !event.allDay, let start = event.startDate, let end = event.endDate else { return "ganztägig" }
        return "\(CockpitFormat.time(start, timeZone: timeZone))–\(CockpitFormat.time(end, timeZone: timeZone))"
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
                if let text = sheet?.evaluation?.conclusion ?? sheet?.situation { Text(verbatim: text).font(.subheadline).foregroundStyle(Ink.ink2).fixedSize(horizontal: false, vertical: true) }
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

    private var isFree: Bool { !kind.isWeekly && !kind.isRitual && isFreeDay }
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
        if isFree { return "Ein Satz für heute" }
        switch kind {
        case .plan: return "Tag planen"
        case .review: return "Tag abschließen"
        case .weekPlan: return "Woche planen"
        case .weekReview: return "Woche abschließen"
        case .stormReview: return "Feuersturm abschließen"
        case .ashes: return "Ruhewoche beginnen"
        case .eraReview: return "Aufs Jahr schauen"
        case .stormPlan: return "Feuersturm planen"
        case .flightPlan: return "Flug planen"
        case .cycleRetro: return "Zyklus abschließen"
        case .unknown: return "Öffnen"
        }
    }
}
