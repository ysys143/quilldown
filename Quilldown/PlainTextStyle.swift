import SwiftUI
import AppKit

/// Text (.txt) view settings. Changed in the Settings window (Cmd+,); the preview web view receives them via setPlainStyle() in render.html.
/// Never applied to Markdown documents. Defaults match the Markdown body (default font, 14px, line height 1.5, system background).
enum PlainTextStyle {
    static let fontKey = "plainFont"
    static let sizeKey = "plainSize"
    static let lineKey = "plainLineHeight"
    static let bgKey = "plainBg"
    static let customKey = "plainCustomBg"

    static let defaultSize = 14.0
    static let defaultLine = 1.5

    struct Font { let id: String; let label: String; let css: String? }
    struct Preset { let id: String; let label: String; let bg: String?; let fg: String? }

    static let fonts: [Font] = [
        Font(id: "default", label: "Default (same as Markdown)", css: nil),
        Font(id: "serif", label: "Serif", css: "\"Nanum Myeongjo\",\"AppleMyungjo\",\"Noto Serif KR\",\"Noto Serif CJK KR\",Georgia,serif"),
        Font(id: "mono", label: "Monospace", css: "ui-monospace,SFMono-Regular,Menlo,Consolas,\"Noto Sans Mono\",monospace"),
    ]

    static let presets: [Preset] = [
        Preset(id: "default", label: "Default", bg: nil, fg: nil),
        Preset(id: "white", label: "White", bg: "#ffffff", fg: "#1f2328"),
        Preset(id: "cream", label: "Cream", bg: "#f4ecd8", fg: "#433422"),
        Preset(id: "gray", label: "Gray", bg: "#e5e5e5", fg: "#222222"),
        Preset(id: "dark", label: "Dark", bg: "#1e1e1e", fg: "#d4d4d4"),
        Preset(id: "black", label: "Black", bg: "#000000", fg: "#cfcfcf"),
    ]

    /// Pick a readable text color from the background brightness (for custom backgrounds).
    static func foreground(forBackground hex: String) -> String {
        guard let (r, g, b) = rgb(hex) else { return "#1f2328" }
        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        return luma > 0.5 ? "#1f2328" : "#e6e6e6"
    }

    static func rgb(_ hex: String) -> (Double, Double, Double)? {
        var h = hex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        return (Double((v >> 16) & 0xFF) / 255, Double((v >> 8) & 0xFF) / 255, Double(v & 0xFF) / 255)
    }

    /// JSON passed to setPlainStyle(): the full current settings.
    static func json(font: String, size: Double, line: Double, bg: String, custom: String) -> String {
        var o: [String: Any] = [
            "size": min(max(size, 10), 32),
            "lineHeight": min(max(line, 1.0), 2.4),
        ]
        if let css = fonts.first(where: { $0.id == font })?.css { o["font"] = css }
        if bg == "custom", rgb(custom) != nil {
            o["bg"] = custom
            o["color"] = foreground(forBackground: custom)
        } else if let p = presets.first(where: { $0.id == bg }), let b = p.bg, let f = p.fg {
            o["bg"] = b
            o["color"] = f
        }
        let data = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{}".utf8)
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

extension Color {
    init?(hex: String) {
        guard let (r, g, b) = PlainTextStyle.rgb(hex) else { return nil }
        self.init(.sRGB, red: r, green: g, blue: b, opacity: 1)
    }

    var hexString: String {
        let c = NSColor(self).usingColorSpace(.sRGB) ?? .white
        return String(format: "#%02x%02x%02x", Int(round(c.redComponent * 255)), Int(round(c.greenComponent * 255)), Int(round(c.blueComponent * 255)))
    }
}

/// Settings window (Cmd+,): text (.txt) view.
struct PlainTextSettingsView: View {
    @AppStorage(PlainTextStyle.fontKey) private var font = "default"
    @AppStorage(PlainTextStyle.sizeKey) private var size = PlainTextStyle.defaultSize
    @AppStorage(PlainTextStyle.lineKey) private var line = PlainTextStyle.defaultLine
    @AppStorage(PlainTextStyle.bgKey) private var bg = "default"
    @AppStorage(PlainTextStyle.customKey) private var custom = "#ffffff"

    private var customColor: Binding<Color> {
        Binding(get: { Color(hex: custom) ?? .white }, set: { custom = $0.hexString; bg = "custom" })
    }

    private var previewBg: Color {
        if bg == "custom" { return Color(hex: custom) ?? .white }
        if let hex = PlainTextStyle.presets.first(where: { $0.id == bg })?.bg, let c = Color(hex: hex) { return c }
        return Color(nsColor: .textBackgroundColor)
    }

    private var previewFg: Color {
        if bg == "custom" { return Color(hex: PlainTextStyle.foreground(forBackground: custom)) ?? .primary }
        if let hex = PlainTextStyle.presets.first(where: { $0.id == bg })?.fg, let c = Color(hex: hex) { return c }
        return .primary
    }

    var body: some View {
        Form {
            Section("Text files (.txt)") {
                Picker("Font", selection: $font) {
                    ForEach(PlainTextStyle.fonts, id: \.id) { Text($0.label).tag($0.id) }
                }
                HStack {
                    Text("Font size")
                    Slider(value: $size, in: 10...32, step: 1)
                    Text("\(Int(size))px").monospacedDigit().frame(width: 44, alignment: .trailing)
                }
                HStack {
                    Text("Line spacing")
                    Slider(value: $line, in: 1.0...2.4, step: 0.1)
                    Text(String(format: "%.1f", line)).monospacedDigit().frame(width: 44, alignment: .trailing)
                }
                Picker("Background", selection: $bg) {
                    ForEach(PlainTextStyle.presets, id: \.id) { Text($0.label).tag($0.id) }
                    Text("Custom").tag("custom")
                }
                if bg == "custom" {
                    ColorPicker("Color", selection: customColor, supportsOpacity: false)
                }
                Text("Applies to text files only. Markdown documents are not affected.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Section("Preview") {
                Text("The quick brown fox 123\nLine breaks and *symbols* are shown as written.")
                    .font(previewFont)
                    .lineSpacing(CGFloat((line - 1.0) * size))
                    .foregroundStyle(previewFg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(previewBg, in: RoundedRectangle(cornerRadius: 8))
            }
            HStack {
                Spacer()
                Button("Reset to Defaults") {
                    font = "default"; size = PlainTextStyle.defaultSize; line = PlainTextStyle.defaultLine
                    bg = "default"; custom = "#ffffff"
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 460)
        .padding(.vertical, 8)
    }

    private var previewFont: SwiftUI.Font {
        switch font {
        case "serif": return .system(size: size, design: .serif)
        case "mono": return .system(size: size, design: .monospaced)
        default: return .system(size: size)
        }
    }
}
