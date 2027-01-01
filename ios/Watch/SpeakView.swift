import SwiftUI
import WatchLink

/// Ein Knopf: Tippen nimmt auf, noch einmal Tippen schickt ab. Darunter, was daraus geworden ist.
struct SpeakView: View {
    let store: MemoStore

    private static let signal = Color(red: 1, green: 0x6B / 255, blue: 0x5E / 255)
    private var isOn: Bool { store.recording != nil }

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                Button {
                    Task { await store.toggle() }
                } label: {
                    Image(systemName: isOn ? "stop.fill" : "mic.fill")
                        .font(.system(size: 36, weight: .medium))
                        .foregroundStyle(isOn ? Color.black : Color.white)
                        .frame(width: 96, height: 96)
                        .background(isOn ? Self.signal : Color.white.opacity(0.12), in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                // Doppeltipp mit Daumen und Zeigefinger.
                .handGestureShortcut(.primaryAction)
                .accessibilityLabel(isOn ? "Aufnahme beenden und senden" : "Sprechen")
                caption
                    .font(.footnote)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
            .padding(.top, 4)
        }
        .navigationTitle("Laterne")
        .sensoryFeedback(trigger: isOn) { _, on in on ? .start : .stop }
        .sensoryFeedback(trigger: store.status) { _, status in
            switch status {
            case .understood: .success
            case .problem: .error
            default: nil
            }
        }
    }

    @ViewBuilder private var caption: some View {
        if let recording = store.recording {
            Text(recording.created, style: .timer).font(.body.monospacedDigit())
        } else if let error = store.error {
            Text(verbatim: error).foregroundStyle(Self.signal)
        } else {
            switch store.status {
            case nil:
                Text(store.waiting.isEmpty ? "Tippen und sprechen" : "\(store.waiting.count) warten aufs iPhone").foregroundStyle(.secondary)
            case .sending: Text("Geht ans iPhone, sobald es in der Nähe ist.").foregroundStyle(.secondary)
            case .arrived: Text("Auf dem iPhone").foregroundStyle(.secondary)
            case .understood(let text): Text(verbatim: "„\(text)“").privacySensitive()
            case .problem(let problem): Text(verbatim: problem).foregroundStyle(Self.signal)
            }
        }
    }
}
