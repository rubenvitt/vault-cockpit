import CockpitShared
import OSLog
import WatchConnectivity
import WatchLink

/// Nimmt Aufnahmen der Uhr an. iOS weckt die App dafür auch im Hintergrund, deshalb beginnt das
/// gleich beim Start und nicht erst mit einem Fenster. Die Uhr braucht so keine eigene Anmeldung.
@MainActor
final class WatchInbox: NSObject {
    static let shared = WatchInbox()

    /// Eine Aufnahme liegt in `DictationStore.defaultDirectory`.
    var onArrival: ((SpokenMemo) -> Void)?

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Sagt der Uhr, was verstanden wurde. Die Reihenfolge hält das System ein.
    func send(_ receipt: MemoReceipt) {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        WCSession.default.transferUserInfo(receipt.userInfo)
    }
}

extension WatchInbox: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    /// Andere Uhr gekoppelt.
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }

    /// Die Datei gibt es nur bis zum Ende dieses Aufrufs.
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        let log = Logger(subsystem: "dev.rubeen.cockpit", category: "uhr")
        guard let memo = SpokenMemo(metadata: file.metadata) else {
            log.error("Datei der Uhr ohne gültige Angaben verworfen")
            return
        }
        do {
            try DictationStore.deposit(file.fileURL, id: memo.id, created: memo.created, in: DictationStore.defaultDirectory)
        } catch {
            log.error("Aufnahme der Uhr nicht abgelegt: \(error.localizedDescription, privacy: .public)")
            return
        }
        Task { @MainActor in self.onArrival?(memo) }
    }
}
