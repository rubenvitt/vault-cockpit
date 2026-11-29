import SwiftUI
import UIKit

/// Bausteine des Redesigns (VCP-153): Liquid Glass für alles, was über dem Inhalt schwebt
/// (Leisten, Knöpfe, Chips), dazu Federn, Fortschrittsring und das Kürzel einer Quelle. Der Inhalt
/// selbst (Karten, Text) bleibt Papier in den Farben aus `Theme`.
extension Theme {
    /// Radius der Karten im Kartenstapel und großer Flächen.
    static let deckRadius: CGFloat = 30
    /// Radius schwebender Tafeln (Auswahl, „Gelesen“, Darstellung).
    static let panelRadius: CGFloat = 24
    /// Fläche in einer Karte (Vorschlag, Themen).
    static let wash = Color(light: 0xF4F0E9, dark: 0x262320)
    /// „Auf den Stapel“.
    static let stack = Color(light: 0x2F6F4E, dark: 0x4ADE80)
    /// „In den Vault“.
    static let vault = Color(light: 0x3B5B92, dark: 0x93B4EE)
    /// Hinterlegung einer Markierung im Text.
    static let mark = Color(light: 0xFBDDB5, dark: 0x6B4216)
}

/// Federn für die kleinen Bewegungen; mit „Bewegung reduzieren“ ein kurzes Überblenden.
enum Motion {
    /// Knöpfe, Chips, Zahlen.
    static let snap = Animation.spring(response: 0.3, dampingFraction: 0.82)
    /// Karten rücken nach, Tafeln kommen herein.
    static let settle = Animation.spring(response: 0.42, dampingFraction: 0.8)
    /// Mit etwas Nachschwingen (Stempel, Häkchen).
    static let bounce = Animation.spring(response: 0.36, dampingFraction: 0.6)

    static func of(_ animation: Animation, reduced: Bool) -> Animation {
        reduced ? .easeOut(duration: 0.15) : animation
    }
}

/// Knopf, der beim Drücken kurz nachgibt; die Form bringt das Label mit (z. B. `glassEffect`).
struct PressScaleButtonStyle: ButtonStyle {
    var scale: CGFloat = 0.94

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? scale : 1)
            .animation(.snappy(duration: 0.16), value: configuration.isPressed)
    }
}

/// Runder Glas-Knopf mit einem Symbol (Leisten im Eingang und in der Leseansicht).
struct GlassIconButtonStyle: ButtonStyle {
    var size: CGFloat = 48
    /// Farbe des Glases; nil = neutral.
    var tint: Color?
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(width: size, height: size)
            .contentShape(Circle())
            .glassEffect(glass, in: .circle)
            .opacity(isEnabled ? 1 : 0.4)
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.snappy(duration: 0.16), value: configuration.isPressed)
    }

    private var glass: Glass {
        tint.map { Glass.regular.tint($0).interactive() } ?? Glass.regular.interactive()
    }
}

/// Glas-Kapsel mit Text (und Symbol); `tint` färbt das Glas (Hauptaktion).
struct GlassCapsuleButtonStyle: ButtonStyle {
    var tint: Color?
    var height: CGFloat = 44
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(tint == nil ? Theme.text : Theme.onAccent)
            .lineLimit(1)
            .padding(.horizontal, 16)
            .frame(minHeight: height)
            .contentShape(Capsule())
            .glassEffect(glass, in: .capsule)
            .opacity(isEnabled ? 1 : 0.4)
            .scaleEffect(configuration.isPressed ? 0.95 : 1)
            .animation(.snappy(duration: 0.16), value: configuration.isPressed)
    }

    private var glass: Glass {
        tint.map { Glass.regular.tint($0).interactive() } ?? Glass.regular.interactive()
    }
}

extension View {
    /// Schwebende Tafel aus Glas (Auswahl-Leiste, „Gelesen“, Meldungen).
    func glassPanel(cornerRadius: CGFloat = Theme.panelRadius) -> some View {
        glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
    }
}

/// Fortschritt als Ring (Eingang „heute“, Leseansicht „noch n min“).
struct ProgressRing: View {
    /// 0…1
    let value: Double
    var tint: Color = Theme.ok
    var lineWidth: CGFloat = 3.5
    var size: CGFloat = 22

    var body: some View {
        ZStack {
            Circle()
                .stroke(Theme.lineStrong.opacity(0.7), lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: min(1, max(0, value)))
                .stroke(tint, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: size, height: size)
        .animation(Motion.settle, value: value)
        .accessibilityHidden(true)
    }
}

/// Kürzel einer Quelle: ihr erster Buchstabe auf einer Farbe, die aus dem Namen folgt (dieselbe
/// Quelle hat immer dieselbe Farbe).
struct SourceMonogram: View {
    let name: String
    var size: CGFloat = 30

    var body: some View {
        Text(Self.letter(name))
            .font(.system(size: size * 0.5, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Self.color(name), in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
            .accessibilityHidden(true)
    }

    static func letter(_ name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let host = trimmed.hasPrefix("www.") ? String(trimmed.dropFirst(4)) : trimmed
        return host.first(where: { $0.isLetter || $0.isNumber }).map { String($0).uppercased() } ?? "·"
    }

    /// Gedeckte Farben, die auf Papier und auf Dunkel mit weißer Schrift lesbar bleiben.
    static let palette: [UInt32] = [0x2F6F4E, 0x3B5B92, 0x8A5A2B, 0x6B4E8A, 0x9A3B3B, 0x2C7A7B, 0x7A6A1F, 0x4A5568]

    static func index(_ name: String) -> Int {
        // Eigene Streuung statt `hashValue`: die ist je Start der App anders.
        var hash: UInt32 = 5381
        for scalar in name.lowercased().unicodeScalars {
            hash = (hash &* 33) ^ scalar.value
        }
        return Int(hash % UInt32(palette.count))
    }

    static func color(_ name: String) -> Color {
        Color(uiColor: UIColor(hex: palette[index(name)]))
    }
}
