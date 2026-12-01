import SwiftUI
import UniformTypeIdentifiers
import WebKit

extension Notification.Name {
    static let reloadDocument = Notification.Name("reloadDocument")
}

@main
struct QuilldownApp: App {

    @NSApplicationDelegateAdaptor(DocumentAppDelegate.self) private var appDelegate
    @AppStorage(AppAppearance.key) private var followSystem = false

    init() {
        // Pre-warm a WKWebView with render.html fully loaded so the first
        // document window can skip the ~600ms cold-start entirely. Runs on
        // the main actor but returns immediately — the async load completes
        // while the user is still picking a file in Finder.
        Task { @MainActor in
            WebViewStore.shared.warmup()
        }
    }

    var body: some Scene {
        Settings { PlainTextSettingsView() }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New") { NSDocumentController.shared.newDocument(nil) }
                    .keyboardShortcut("n", modifiers: .command)
                Button("Open...") { NSDocumentController.shared.openDocument(nil) }
                    .keyboardShortcut("o", modifiers: .command)
                Menu("Open Recent") {
                    ForEach(NSDocumentController.shared.recentDocumentURLs, id: \.self) { url in
                        Button(url.lastPathComponent) {
                            NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, _ in }
                        }
                    }
                }
            }
            CommandGroup(replacing: .saveItem) {
                Button("Save") { NSDocumentController.shared.currentDocument?.save(nil) }
                    .keyboardShortcut("s", modifiers: .command)
                Button("Save As...") { NSDocumentController.shared.currentDocument?.saveAs(nil) }
                    .keyboardShortcut("s", modifiers: [.command, .shift])
            }
            CommandGroup(after: .toolbar) {
                // The app is light (cream) by default. Dark follows the system only when asked for.
                Toggle("Match System Dark Mode", isOn: Binding(get: { followSystem }, set: { followSystem = $0; AppAppearance.apply() }))
                Button("Zoom In") {
                    if let pdf = NSDocumentController.shared.currentDocument as? PDFViewerDocument {
                        pdf.pdfView.zoomIn(nil)
                    } else if let wv = WebViewStore.shared.activeWebView {
                        wv.magnification = min(wv.magnification + 0.1, 3.0)
                    }
                }
                .keyboardShortcut("+", modifiers: .command)

                Button("Zoom Out") {
                    if let pdf = NSDocumentController.shared.currentDocument as? PDFViewerDocument {
                        pdf.pdfView.zoomOut(nil)
                    } else if let wv = WebViewStore.shared.activeWebView {
                        wv.magnification = max(wv.magnification - 0.1, 0.5)
                    }
                }
                .keyboardShortcut("-", modifiers: .command)

                Button("Actual Size") {
                    if let pdf = NSDocumentController.shared.currentDocument as? PDFViewerDocument {
                        pdf.pdfView.autoScales = true
                    } else {
                        WebViewStore.shared.activeWebView?.magnification = 1.0
                    }
                }
                .keyboardShortcut("0", modifiers: .command)

                Divider()

                Button("Reload") {
                    NotificationCenter.default.post(name: .reloadDocument, object: nil)
                }
                .keyboardShortcut("r", modifiers: .command)
            }

            CommandGroup(after: .printItem) {
                Button("Export as PDF...") {
                    exportPDF()
                }
                .keyboardShortcut("e", modifiers: [.command, .shift])
            }
        }
    }

    private func exportPDF() {
        guard let webView = WebViewStore.shared.activeWebView else { return }

        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = "Exported.pdf"

        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }

            let pdfConfig = WKPDFConfiguration()
            webView.createPDF(configuration: pdfConfig) { result in
                switch result {
                case .success(let data):
                    try? data.write(to: url)
                case .failure(let error):
                    print("PDF export failed: \(error.localizedDescription)")
                }
            }
        }
    }
}

final class DocumentAppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        _ = NSDocumentController.shared
        AppAppearance.apply()
    }

    func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool { true }

    func applicationOpenUntitledFile(_ sender: NSApplication) -> Bool {
        NSDocumentController.shared.newDocument(nil)
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, error in
                if let error { application.presentError(error) }
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { NSDocumentController.shared.newDocument(nil) }
        return true
    }
}

/// Light (cream) is the default look. Following the system dark appearance is opt-in.
enum AppAppearance {
    static let key = "followSystemAppearance"
    static func apply() {
        NSApp.appearance = UserDefaults.standard.bool(forKey: key) ? nil : NSAppearance(named: .aqua)
    }
}
