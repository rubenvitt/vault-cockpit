import AVFAudio
import Foundation
import WatchConnectivity
import WatchLink

/// Verbindung zum iPhone. Übertragungen laufen im System weiter, auch wenn die App zu ist.
@MainActor
final class PhoneLink: NSObject, MemoCourier {
    weak var store: MemoStore?

    func activate() {
        WCSession.default.delegate = self
        WCSession.default.activate()
        // Anruf oder Siri beenden die Aufnahme; was gesagt wurde, bleibt.
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            Task { @MainActor in self?.store?.finish() }
        }
    }

    var isReady: Bool { WCSession.default.activationState == .activated }

    var underway: Set<String> {
        Set(WCSession.default.outstandingFileTransfers.compactMap { SpokenMemo(metadata: $0.file.metadata)?.id })
    }

    func send(_ file: URL, memo: SpokenMemo) {
        WCSession.default.transferFile(file, metadata: memo.metadata)
    }
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.store?.sendWaiting() }
    }

    nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        guard let memo = SpokenMemo(metadata: fileTransfer.file.metadata) else { return }
        Task { @MainActor in self.store?.transferred(memo, error: error) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let receipt = MemoReceipt(userInfo: userInfo) else { return }
        Task { @MainActor in self.store?.received(receipt) }
    }
}
