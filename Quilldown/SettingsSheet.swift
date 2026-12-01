import SwiftUI
import AppKit

/// One settings panel for every document window, the same entries as on Android: appearance, what the open document kind
/// needs, and the floating-button option. It opens from a round gear button in the lower right, or from a small gear in
/// the window bar once the floating button is hidden.
enum SettingsKind { case markdown, text, pdf, slides, hwp }

enum ChromePrefs {
    static let hiddenKey = "floatingSettingsHidden"
    static let txtMarkdownKey = "txtAsMarkdown"
    static var txtAsMarkdown: Bool { UserDefaults.standard.bool(forKey: txtMarkdownKey) }
}

struct SettingsPanel: View {
    let kind: SettingsKind
    var pdf: PDFViewerDocument?
    var share: (() -> Void)?
    var close: () -> Void

    @AppStorage(AppAppearance.key) private var followSystem = false
    @AppStorage(ChromePrefs.txtMarkdownKey) private var txtMarkdown = false
    @AppStorage(ChromePrefs.hiddenKey) private var hidden = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            group("APPEARANCE")
            toggleRow("Match system dark mode", $followSystem)
                .onChange(of: followSystem) { _, _ in AppAppearance.apply() }
            if kind == .text { toggleRow("Format .txt files as Markdown", $txtMarkdown) }
            if kind == .text || kind == .markdown {
                actionRow("Text and background settings") {
                    close()
                    NSApp.sendAction(Selector(("showSettingsWindow:")), to: nil, from: nil)
                }
            }
            if kind == .slides { SwipeRow() }
            if kind == .hwp { HwpAutoSaveRow() }
            if kind == .pdf, let pdf {
                group("PDF")
                PDFSettingsRows(doc: pdf, share: share, close: close)
            }
            group("BUTTONS")
            toggleRow("Hide floating button", $hidden)
        }
        .padding(.vertical, 8)
        .frame(width: 300)
        .background(QD.surface)
    }

    private func group(_ title: String) -> some View {
        Text(title).font(.system(size: 10, weight: .bold)).tracking(0.8).foregroundStyle(QD.text2)
            .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 2)
    }

    private func toggleRow(_ title: String, _ value: Binding<Bool>) -> some View {
        Toggle(isOn: value) { Text(title).font(.system(size: 13)).foregroundStyle(QD.text) }
            .toggleStyle(.switch).controlSize(.small)
            .padding(.horizontal, 18).padding(.vertical, 6)
    }

    private func actionRow(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack { Text(title).font(.system(size: 13)).foregroundStyle(QD.text); Spacer() }
                .padding(.horizontal, 18).padding(.vertical, 8).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct PDFSettingsRows: View {
    @ObservedObject var doc: PDFViewerDocument
    var share: (() -> Void)?
    var close: () -> Void

    var body: some View {
        Toggle(isOn: $doc.autoSave) { Text("Auto-save copy (-qd)").font(.system(size: 13)).foregroundStyle(QD.text) }
            .toggleStyle(.switch).controlSize(.small)
            .padding(.horizontal, 18).padding(.vertical, 6)
        row("Save copy with markup now") { close(); doc.saveCopy() }
        row("Share...") { close(); share?() }
    }

    private func row(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack { Text(title).font(.system(size: 13)).foregroundStyle(QD.text); Spacer() }
                .padding(.horizontal, 18).padding(.vertical, 8).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Round gear in the lower right.
struct FloatingGear: View {
    let kind: SettingsKind
    var pdf: PDFViewerDocument?
    var share: (() -> Void)?
    @State private var open = false

    var body: some View {
        Button { open.toggle() } label: {
            Image(systemName: "gearshape").font(.system(size: 14, weight: .medium)).foregroundStyle(Color.white)
                .frame(width: 36, height: 36).background(QD.ink, in: Circle()).contentShape(Circle())
        }
        .buttonStyle(.plain)
        .shadow(color: .black.opacity(0.28), radius: 8, y: 4)
        .help("Settings")
        .popover(isPresented: $open, arrowEdge: .top) {
            SettingsPanel(kind: kind, pdf: pdf, share: share) { open = false }
        }
    }
}

/// Small gear for the window bar, used once the floating button is hidden.
struct BarGear: View {
    let kind: SettingsKind
    var pdf: PDFViewerDocument?
    var share: (() -> Void)?
    @State private var open = false

    var body: some View {
        Button { open.toggle() } label: { Image(systemName: "gearshape").font(.system(size: 13, weight: .medium)) }
            .buttonStyle(.plain).foregroundStyle(QD.text2)
            .frame(width: 26, height: 26).contentShape(Rectangle())
            .help("Settings")
            .popover(isPresented: $open, arrowEdge: .bottom) {
                SettingsPanel(kind: kind, pdf: pdf, share: share) { open = false }
            }
    }
}

/// Swipe direction for slides. Stored with the slide viewer's own preferences so the page picks it up.
struct SwipeRow: View {
    @State private var mode = ((UserDefaults.standard.dictionary(forKey: "slidesPrefs") as? [String: String]) ?? [:])["swipe"] ?? "v"
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("SLIDES").font(.system(size: 10, weight: .bold)).tracking(0.8).foregroundStyle(QD.text2)
                .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 4)
            HStack {
                Text("Swipe to change slide").font(.system(size: 13)).foregroundStyle(QD.text)
                Spacer()
                Picker("", selection: $mode) {
                    Text("Up / down").tag("v"); Text("Left / right").tag("h"); Text("Both").tag("b")
                }
                .labelsHidden().pickerStyle(.menu).fixedSize()
                .onChange(of: mode) { _, m in
                    var prefs = (UserDefaults.standard.dictionary(forKey: "slidesPrefs") as? [String: String]) ?? [:]
                    prefs["swipe"] = m
                    UserDefaults.standard.set(prefs, forKey: "slidesPrefs")
                    NotificationCenter.default.post(name: .slidesSwipeChanged, object: m)
                }
            }
            .padding(.horizontal, 18).padding(.vertical, 6)
        }
    }
}

extension Notification.Name { static let slidesSwipeChanged = Notification.Name("slidesSwipeChanged") }

/// Auto-save for edited Hangul documents: writes the "-qd" copy a few seconds after the last change.
private struct HwpAutoSaveRow: View {
    @State private var on = ((UserDefaults.standard.dictionary(forKey: "hwpPrefs") as? [String: String]) ?? [:])["auto"] == "1"
    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { v in
            on = v
            var prefs = (UserDefaults.standard.dictionary(forKey: "hwpPrefs") as? [String: String]) ?? [:]
            prefs["auto"] = v ? "1" : "0"
            UserDefaults.standard.set(prefs, forKey: "hwpPrefs")
            NotificationCenter.default.post(name: .hwpAutoSaveChanged, object: v)
        })) { Text("Auto-save copy (-qd)").font(.system(size: 13)).foregroundStyle(QD.text) }
            .toggleStyle(.switch).controlSize(.small)
    }
}
