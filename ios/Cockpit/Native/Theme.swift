import SwiftUI
import UIKit

/// Farben im Linienstil des Blatts (`Ink`, wie in Zunder); Grün, Gelb und Rot nur als Signal.
enum Theme {
    static let bg = Color(uiColor: .cockpitBackground)
    static let bgSunk = Color(light: 0xF5F5F5, dark: 0x161616)
    static let surface = Color(light: 0xFFFFFF, dark: 0x121212)
    static let surface2 = Color(light: 0xFAFAFA, dark: 0x1A1A1A)
    static let text = Color(light: 0x0A0A0A, dark: 0xFAFAFA)
    static let text2 = Color(light: 0x3D3D3D, dark: 0xC9C9C9)
    static let text3 = Color(light: 0x6E6E6E, dark: 0x8F8F8F)
    static let line = Color(light: 0xE6E6E6, dark: 0x242424)
    static let lineStrong = Color(light: 0xCFCFCF, dark: 0x3A3A3A)

    static let accent = Color(uiColor: .cockpitAccent)
    static let accentSoft = Color(light: 0xF5F5F5, dark: 0x1F1F1F)
    static let accentLine = Color(light: 0xCFCFCF, dark: 0x3A3A3A)
    static let onAccent = Color(light: 0xFFFFFF, dark: 0x0A0A0A)
    static let ok = Color(light: 0x15803D, dark: 0x4ADE80)
    static let okSoft = Color(light: 0xE8F5EC, dark: 0x13251A)
    static let warn = Color(light: 0xB45309, dark: 0xFBBF24)
    static let warnSoft = Color(light: 0xFDF3E1, dark: 0x2A2112)
    static let danger = Color(light: 0xB91C1C, dark: 0xF87171)
    static let dangerSoft = Color(light: 0xFDECEB, dark: 0x2C1616)

    /// Radien für Felder und Karten.
    static let radius: CGFloat = 8
    static let cardRadius: CGFloat = 10
}

extension Color {
    /// Farbe, die dem Hell- und Dunkelmodus folgt, aus zwei Hex-Werten (`0xRRGGBB`).
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor(light: light, dark: dark))
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }

    convenience init(light: UInt32, dark: UInt32) {
        self.init { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
        }
    }

    static let cockpitBackground = UIColor(light: 0xFFFFFF, dark: 0x0A0A0A)
    static let cockpitAccent = UIColor(light: 0x0A0A0A, dark: 0xFAFAFA)
}
