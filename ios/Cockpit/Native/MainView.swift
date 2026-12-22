import CockpitShared
import SwiftUI

/// Rahmen nach dem Login: die Reiter Heute, Lesen und Fragen. Die Tableiste ist Liquid Glass und zieht sich beim
/// Scrollen zusammen.
/// Notiz, Graph, Suche, Zustand und die Einstellungen kommen als Blatt mit eigenem Stapel
/// (`AppModel.pageSheet`), „Hinzufügen“ als Blatt über allen Reitern. App und Sitzung stehen im
/// Environment (`@Environment(AppModel.self)`, `@Environment(CockpitSession.self)`).
@MainActor
struct MainView: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        TabView(selection: $model.tab) {
            Tab("Heute", systemImage: "square.and.pencil", value: AppTab.today) {
                TodayTab(model: model, session: session)
            }
            Tab("Lesen", systemImage: "book", value: AppTab.reading) {
                LibraryTab(model: model, session: session)
            }
            Tab("Fragen", systemImage: "questionmark.bubble", value: AppTab.ask) {
                AskTab(model: model, session: session)
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tint(Theme.accent)
        .sensoryFeedback(.selection, trigger: model.tab)
        // Haptik der Stores (Abhaken, Fehler, Auswahl), wie `{type: 'haptik'}` im Web.
        .sensoryFeedback(trigger: session.toasts.haptic) { _, event in
            guard let event else { return nil }
            switch event.intent {
            case .selection: return SensoryFeedback.selection
            case .success: return SensoryFeedback.success
            case .error: return SensoryFeedback.error
            }
        }
        .sheet(item: $model.pageSheet) { sheet in
            // App, Sitzung und Lesedienste ausdrücklich auch im Blatt (Notiz, Graph, Zustand …).
            PageSheetView(model: model, sheet: sheet)
                .environment(model)
                .environment(session)
                .readerServices(ReaderServices(context: session.context, buffer: session.reading, ingest: session.ingest))
        }
        .sheet(isPresented: $model.showsAdd) {
            HinzufuegenSheet(model: model, store: session.inbox, toasts: session.toasts)
        }
        .environment(model)
        .environment(session)
        // Kontext und Puffer für Leseansichten, auch aus Blättern heraus.
        .readerServices(ReaderServices(context: session.context, buffer: session.reading, ingest: session.ingest))
        // Ob es den Ingest gibt und die Zahl bereiter Entwürfe an seinem Chip.
        .task {
            if session.ingest.model == nil { await session.ingest.load() }
        }
    }
}

// MARK: Reiter

/// Reiter „Lesen“ mit seinen Bereichen (`AppModel.readingSection`).
@MainActor
struct LibraryTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.libraryPath) {
            LesenScreen(model: model, session: session)
                .toolbar { RootToolbar(model: model, toasts: session.toasts) }
                .readingDestinations(model: model, session: session)
        }
    }
}

/// Reiter „Heute“: das Blatt; darauf liegen die Bögen für Tag und Woche.
@MainActor
struct TodayTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.todayPath) {
            TodayScreen(model: model, session: session)
                .navigationDestination(for: TodayDestination.self) { destination in
                    switch destination {
                    case .sheet(let kind):
                        SheetScreen(model: model, session: session, kind: kind)
                    }
                }
        }
        .tint(Ink.ink)
    }
}

/// Reiter „Fragen“: Start mit Eingabe, Skills und Gesprächen, darauf ein Gespräch.
@MainActor
struct AskTab: View {
    @Bindable var model: AppModel
    let session: CockpitSession

    var body: some View {
        NavigationStack(path: $model.askPath) {
            AskScreen(model: model, session: session)
                .navigationDestination(for: AskDestination.self) { destination in
                    switch destination {
                    case .thread(let id): AskThreadScreen(model: model, session: session, id: id).id(id)
                    case .skills: AskSkillsScreen(model: model, session: session)
                    }
                }
        }
        .tint(Ink.ink)
    }
}

/// Knöpfe oben rechts im Reiter „Lesen“: Suche, Hinzufügen und Einstellungen.
@MainActor
struct RootToolbar: ToolbarContent {
    let model: AppModel
    let toasts: ToastCenter

    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
                toasts.signal(.selection)
                model.open(page: .search(""))
            } label: {
                Image(systemName: "magnifyingglass")
            }
            .accessibilityLabel("Suche")
            Button {
                toasts.signal(.selection)
                model.showsAdd = true
            } label: {
                Image(systemName: "plus")
            }
            .accessibilityLabel("Hinzufügen")
            .accessibilityHint("Adresse speichern oder PDF hochladen")
            Button {
                toasts.signal(.selection)
                model.open(page: .settings(section: nil))
            } label: {
                Image(systemName: "gearshape")
            }
            .accessibilityLabel("Einstellungen")
        }
    }
}

// MARK: Ziele des Lesens

extension View {
    /// Ziele auf dem Stapel des Reiters „Lesen“ (Leseansicht, Prüfansicht und Bereiche,
    /// die jemand als Link auf den Stapel legt).
    @MainActor
    func readingDestinations(model: AppModel, session: CockpitSession) -> some View {
        navigationDestination(for: ReadingRoute.self) { route in
            ReadingDestination(route: route, model: model, session: session)
        }
    }
}

/// Bildschirm zu einem Ziel des Lesens. Bereiche kommen nur hierher, wenn jemand sie als Link auf
/// den Stapel legt; `AppModel.open(reading:)` wählt sie sonst als Bereich.
@MainActor
struct ReadingDestination: View {
    let route: ReadingRoute
    let model: AppModel
    let session: CockpitSession

    var body: some View {
        switch route {
        case .weiter:
            WeiterScreen(model: model, store: session.weiter, toasts: session.toasts)
        case .reader(let id, let resume):
            ReaderScreen(docID: id, resume: resume)
        case .ingestReview(let id):
            IngestReviewScreen(docID: id)
                .id(id)
        case .ingest:
            IngestScreen(model: model, store: session.ingest, toasts: session.toasts)
        case .inbox:
            EingangScreen(model: model, store: session.inbox, toasts: session.toasts)
        case .stack:
            StapelScreen(model: model, store: session.stack, ingest: session.ingest, toasts: session.toasts)
        case .add:
            // Blatt über `AppModel.open(reading:)`; hier nur der Vollständigkeit halber.
            EingangScreen(model: model, store: session.inbox, toasts: session.toasts)
        }
    }
}

// MARK: Blatt mit Seiten

/// Blatt mit einer Seite (Notiz, Graph, Suche, Zustand, Einstellungen) und eigenem Stapel: Links
/// darin legen die nächste Seite obendrauf (`AppModel.open(page:)`), „Fertig“ schließt alles.
@MainActor
struct PageSheetView: View {
    @Bindable var model: AppModel
    let sheet: PageSheet

    var body: some View {
        NavigationStack(path: $model.pageSheetPath) {
            PageView(route: sheet.root)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Fertig") { model.closePageSheet() }
                    }
                }
                .navigationDestination(for: PageRoute.self) { route in
                    PageView(route: route)
                }
        }
    }
}

/// Bildschirm zu einer Seite des Cockpits (`PageRoute`). Braucht einen `NavigationStack`.
@MainActor
struct PageView: View {
    let route: PageRoute
    @Environment(AppModel.self) private var model
    @Environment(CockpitSession.self) private var session

    var body: some View {
        switch route {
        case .note(let path, let anchor):
            NoteScreen(path: path, anchor: anchor)
        case .graph(let path):
            GraphScreen(path: path)
        case .search(let query):
            SearchScreen(query: query)
        case .wholeGraph(let focus):
            // Ob es Notizseiten gibt, sagt erst eine Antwort; bis dahin wie `SearchStore.opensNotes`: ja.
            WholeGraphScreen(focus: focus, canOpenNotes: true)
        case .wissen(let query):
            WissenScreen(query: query)
                .navigationTitle("Wissen")
                .navigationBarTitleDisplayMode(.inline)
        case .health:
            HealthScreen()
        case .settings(let section):
            if let section {
                SettingsSectionScreen(sectionID: section)
            } else {
                SettingsScreen()
            }
        case .feeds:
            FeedsScreen()
                .navigationTitle("Feeds")
                .navigationBarTitleDisplayMode(.inline)
        case .ask:
            // `AppModel.open(page:)` wechselt in den Reiter; hier nur der Vollständigkeit halber.
            AskScreen(model: model, session: session)
        }
    }
}
