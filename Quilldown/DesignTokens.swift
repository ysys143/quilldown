import AppKit
import SwiftUI

/// Quilldown design tokens (design/quilldown.pen). The same values live in render.html (CSS) and in the
/// Android colors.xml, so the three surfaces look like one app. Light and dark are resolved by the appearance.
enum QD {
    private static func dynamic(_ light: UInt32, _ dark: UInt32) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            let v = isDark ? dark : light
            return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                           blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        }
    }

    static let bgNS = dynamic(0xF6F5F2, 0x121214)
    static let surfaceNS = dynamic(0xFFFFFF, 0x1C1C1F)
    static let surface2NS = dynamic(0xEEECE7, 0x27272B)
    static let lineNS = dynamic(0xE3E0D9, 0x2F2F34)
    static let textNS = dynamic(0x1B1B1D, 0xF3F3F4)
    static let text2NS = dynamic(0x6A6A71, 0xA2A2AB)
    static let accentNS = dynamic(0x4F5BD5, 0x8C96F5)
    static let accentSoftNS = dynamic(0xE7E9FB, 0x2B2E58)
    static let onAccentNS = dynamic(0xFFFFFF, 0x10112A)

    static let bg = Color(nsColor: bgNS)
    static let surface = Color(nsColor: surfaceNS)
    static let surface2 = Color(nsColor: surface2NS)
    static let line = Color(nsColor: lineNS)
    static let text = Color(nsColor: textNS)
    static let text2 = Color(nsColor: text2NS)
    static let accent = Color(nsColor: accentNS)
    static let accentSoft = Color(nsColor: accentSoftNS)
    static let onAccent = Color(nsColor: onAccentNS)
}

/// Round icon button used by every toolbar (same 40pt hit area as the Android IconButton).
struct QDIconButton: View {
    let symbol: String
    var active = false
    var size: CGFloat = 34
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(active ? QD.accent : QD.text)
                .frame(width: size, height: size)
                .background(active ? QD.accentSoft : Color.clear, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
    }
}
