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

    static let bgNS = dynamic(0xFAF9F7, 0x131315)
    static let surfaceNS = dynamic(0xFFFFFF, 0x1C1C1F)
    static let fillNS = dynamic(0xF0EEEA, 0x232327)
    static let lineNS = dynamic(0xE9E7E2, 0x27272C)
    static let textNS = dynamic(0x1C1C1E, 0xF2F2F3)
    static let text2NS = dynamic(0x8A8A90, 0x8E8E96)
    static let accentNS = dynamic(0x4457E0, 0x8E9BFF)
    static let canvasNS = dynamic(0xEFEDE9, 0x0D0D0F)
    static let inkNS = dynamic(0x1C1C1E, 0x2E2E33)
    static let ink2NS = dynamic(0xA9A9B1, 0xA9A9B1)

    static let bg = Color(nsColor: bgNS)
    static let surface = Color(nsColor: surfaceNS)
    static let fill = Color(nsColor: fillNS)
    static let canvas = Color(nsColor: canvasNS)
    static let ink = Color(nsColor: inkNS)
    static let ink2 = Color(nsColor: ink2NS)
    static let line = Color(nsColor: lineNS)
    static let text = Color(nsColor: textNS)
    static let text2 = Color(nsColor: text2NS)
    static let accent = Color(nsColor: accentNS)
}

/// Round icon button used by every toolbar (same 40pt hit area as the Android IconButton).
struct QDIconButton: View {
    let symbol: String
    var active = false
    var size: CGFloat = 28
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(active ? QD.accent : QD.text)
                .frame(width: size, height: size)
                .background(active ? QD.fill : Color.clear, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
    }
}

/// Makes the title bar and the window follow the page behind it. With a custom text theme (for example Dark on a
/// light system) the bar used to keep the system color and looked broken; now it takes the page color and
/// switches its icons between light and dark to stay readable. `hex == nil` means the app theme.
struct WindowTint: NSViewRepresentable {
    var hex: String?

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ view: NSView, context: Context) {
        DispatchQueue.main.async {
            guard let window = view.window else { return }
            window.titlebarAppearsTransparent = true
            if let hex, let (r, g, b) = PlainTextStyle.rgb(hex) {
                window.backgroundColor = NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
                let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
                window.appearance = NSAppearance(named: luma < 0.5 ? .darkAqua : .aqua)
            } else {
                window.backgroundColor = QD.bgNS
                window.appearance = nil
            }
        }
    }
}
