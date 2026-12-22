import SwiftUI

/// Linienstil des Blatts, wie in Zunder: Tinte auf Papier, dünne Linien, keine Flächen und
/// Schatten. Rot ist nur ein Signal (jetzt, Fehler).
enum Ink {
    static let paper = Color(light: 0xFFFFFF, dark: 0x0A0A0A)
    static let sunk = Color(light: 0xF5F5F5, dark: 0x161616)
    static let line = Color(light: 0xE6E6E6, dark: 0x242424)
    static let lineStrong = Color(light: 0xCFCFCF, dark: 0x3A3A3A)
    static let ink = Color(light: 0x0A0A0A, dark: 0xFAFAFA)
    static let ink2 = Color(light: 0x3D3D3D, dark: 0xC9C9C9)
    static let muted = Color(light: 0x6E6E6E, dark: 0x8F8F8F)
    static let signal = Color(light: 0xD92D20, dark: 0xFF6B5E)

    /// Uhrzeiten und Zahlen.
    static let mono = Font.subheadline.monospacedDigit()
    static let quick = Animation.easeOut(duration: 0.15)
}

struct InkLine: View {
    var body: some View { Rectangle().fill(Ink.line).frame(height: 1).accessibilityHidden(true) }
}

/// Abschnitt mit Überschrift über einer Linie.
struct InkSection<Content: View>: View {
    let title: String
    var note: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.subheadline.weight(.medium)).accessibilityAddTraits(.isHeader)
                Spacer()
                if let note { Text(note).font(.footnote.monospacedDigit()) }
            }
            .foregroundStyle(Ink.muted)
            .padding(.bottom, 8)
            InkLine()
            content
        }
    }
}

/// Knopf: `filled` für die eine Hauptsache des Bildschirms, sonst nur Linie.
struct InkButton: ButtonStyle {
    var filled = false
    var wide = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .foregroundStyle(filled ? Ink.paper : Ink.ink)
            .padding(.horizontal, 16)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 46)
            .background(filled ? Ink.ink : .clear, in: RoundedRectangle(cornerRadius: 6))
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(filled ? Ink.ink : Ink.lineStrong) }
            .contentShape(Rectangle())
            .opacity(isEnabled ? (configuration.isPressed ? 0.6 : 1) : 0.4)
    }
}

/// Auswahl-Kachel (Fach, Ergebnis, Skala).
struct InkChip: View {
    let text: String
    let isOn: Bool
    /// Vorschlag, noch nicht bestätigt.
    var isSuggested = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: text)
                .font(.subheadline.weight(isOn ? .medium : .regular))
                .foregroundStyle(isOn && !isSuggested ? Ink.paper : Ink.ink)
                .padding(.horizontal, 12)
                .frame(minWidth: 44, minHeight: 44)
                .background(isOn && !isSuggested ? Ink.ink : .clear, in: RoundedRectangle(cornerRadius: 6))
                .overlay {
                    RoundedRectangle(cornerRadius: 6)
                        .strokeBorder(isOn ? Ink.ink : Ink.lineStrong, style: StrokeStyle(lineWidth: 1, dash: isOn && isSuggested ? [4, 3] : []))
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityHint(isOn && isSuggested ? "Vorschlag, noch nicht bestätigt" : "")
    }
}

/// Kästchen; rund für „eines von mehreren“.
struct InkCheck: View {
    let isOn: Bool
    var isRound = false
    var isSuggested = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: isRound ? 10 : 4)
        shape
            .fill(isOn && !isSuggested ? Ink.ink : .clear)
            .overlay { shape.strokeBorder(isOn ? Ink.ink : Ink.lineStrong, style: StrokeStyle(lineWidth: 1, dash: isOn && isSuggested ? [3, 2] : [])) }
            .overlay {
                if isOn {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(isSuggested ? Ink.ink : Ink.paper)
                }
            }
            .frame(width: 20, height: 20)
            .accessibilityHidden(true)
    }
}
