import SwiftUI
import WatchLink

/// Laterne auf der Uhr: sprechen, fertig. Die Aufnahme geht ans iPhone, dort wird daraus Text.
@main
struct LaterneWatchApp: App {
    @State private var store: MemoStore
    private let link: PhoneLink
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let link = PhoneLink()
        let store = MemoStore(recorder: WatchRecorder(), courier: link, directory: MemoStore.defaultDirectory)
        link.store = store
        link.activate()
        self.link = link
        _store = State(initialValue: store)
    }

    var body: some Scene {
        WindowGroup {
            SpeakView(store: store)
                // Von der Komplikation. Das Schema ist nicht angemeldet, andere Apps können es nicht öffnen.
                .onOpenURL { if $0.host() == "sprechen" { SpeakRequest.shared.isPending = true } }
                .task(id: SpeakRequest.shared.isPending && scenePhase == .active) {
                    guard SpeakRequest.shared.isPending, scenePhase == .active else { return }
                    SpeakRequest.shared.isPending = false
                    await store.begin()
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { store.sendWaiting() }
                }
        }
    }
}
