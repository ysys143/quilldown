import SwiftUI
import PDFKit

/// Read-only PDF viewer document (PDFKit). Opened from Finder or Cmd+O; Markdown and text
/// files keep using MarkdownDocument.
@objc(PDFViewerDocument)
final class PDFViewerDocument: NSDocument {
    let pdfView: PDFView = {
        let v = PDFView()
        v.autoScales = true
        v.displayMode = .singlePageContinuous
        v.displayDirection = .vertical
        v.displaysPageBreaks = true
        return v
    }()

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { false }

    override func read(from url: URL, ofType typeName: String) throws {
        guard let doc = PDFDocument(url: url) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        pdfView.document = doc
    }

    override func makeWindowControllers() {
        let host = NSHostingController(rootView: PDFContentView(pdfView: pdfView))
        let window = NSWindow(contentViewController: host)
        window.setContentSize(NSSize(width: 900, height: 800))
        window.styleMask.formUnion([.titled, .closable, .miniaturizable, .resizable])
        window.center()
        window.setFrameAutosaveName("PDFViewerDocument")
        addWindowController(NSWindowController(window: window))
        unlockIfNeeded(in: window)
    }

    /// Password-protected PDFs stay blank until unlocked.
    private func unlockIfNeeded(in window: NSWindow) {
        guard let doc = pdfView.document, doc.isLocked else { return }
        DispatchQueue.main.async {
            let alert = NSAlert()
            alert.messageText = "This PDF is password protected"
            alert.addButton(withTitle: "Open")
            alert.addButton(withTitle: "Cancel")
            let field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
            alert.accessoryView = field
            alert.beginSheetModal(for: window) { response in
                if response == .alertFirstButtonReturn, doc.unlock(withPassword: field.stringValue) {
                    self.pdfView.document = doc
                } else if response == .alertFirstButtonReturn {
                    self.unlockIfNeeded(in: window)
                }
            }
        }
    }
}

private struct PDFRepresentable: NSViewRepresentable {
    let pdfView: PDFView
    func makeNSView(context: Context) -> PDFView { pdfView }
    func updateNSView(_ nsView: PDFView, context: Context) {}
}

private struct ThumbnailRepresentable: NSViewRepresentable {
    let pdfView: PDFView
    func makeNSView(context: Context) -> PDFThumbnailView {
        let t = PDFThumbnailView()
        t.pdfView = pdfView
        t.thumbnailSize = CGSize(width: 96, height: 128)
        return t
    }
    func updateNSView(_ nsView: PDFThumbnailView, context: Context) {}
}

struct PDFContentView: View {
    let pdfView: PDFView
    @State private var showThumbnails = true

    var body: some View {
        HStack(spacing: 0) {
            if showThumbnails {
                ThumbnailRepresentable(pdfView: pdfView).frame(width: 130)
                Divider()
            }
            PDFRepresentable(pdfView: pdfView)
        }
        .frame(minWidth: 500, minHeight: 400)
        .background(Button("") { showThumbnails.toggle() }.keyboardShortcut("b", modifiers: .command).opacity(0).frame(width: 0, height: 0))
    }
}
