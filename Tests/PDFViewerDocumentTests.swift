import XCTest
import PDFKit
import SwiftUI
@testable import Quilldown

final class PDFViewerDocumentTests: XCTestCase {
    /// Two-page PDF with real text ("alpha beta" on page 1, "gamma alpha" on page 2).
    private func makePDF(at url: URL) {
        var box = CGRect(x: 0, y: 0, width: 612, height: 792)
        let ctx = CGContext(url as CFURL, mediaBox: &box, nil)!
        for text in ["alpha beta", "gamma alpha"] {
            ctx.beginPDFPage(nil)
            let attr = NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 24)])
            let line = CTLineCreateWithAttributedString(attr)
            ctx.textPosition = CGPoint(x: 72, y: 700)
            CTLineDraw(line, ctx)
            ctx.endPDFPage()
        }
        ctx.closePDF()
    }

    private func openDoc() throws -> (PDFViewerDocument, URL) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("t-\(UUID().uuidString).pdf")
        makePDF(at: url)
        let doc = PDFViewerDocument()
        try doc.read(from: url, ofType: "com.adobe.pdf")
        doc.fileURL = url
        return (doc, url)
    }

    func testSearchFindsAllMatchesAndSteps() throws {
        let (doc, _) = try openDoc()
        doc.search("alpha")
        XCTAssertEqual(doc.results.count, 2)
        XCTAssertEqual(doc.resultIndex, 0)
        doc.step(1); XCTAssertEqual(doc.resultIndex, 1)
        doc.step(1); XCTAssertEqual(doc.resultIndex, 0)
        doc.search("zzz"); XCTAssertTrue(doc.results.isEmpty)
    }

    func testGoToPageAndBookmarksPersist() throws {
        let (doc, url) = try openDoc()
        doc.goTo(page: 2)
        let idx = doc.pdfView.document!.index(for: doc.pdfView.currentPage!)
        XCTAssertEqual(idx, 1)
        doc.pageIndex = 1
        doc.toggleBookmark()
        XCTAssertEqual(doc.bookmarks, [1])
        let again = PDFViewerDocument()
        try again.read(from: url, ofType: "com.adobe.pdf")
        XCTAssertEqual(again.bookmarks, [1])
        again.pageIndex = 1; again.toggleBookmark()
        XCTAssertEqual(again.bookmarks, [])
        doc.goTo(page: 99) // out of range: ignored
    }

    func testInkAndHighlightSurviveSaveAndReload() throws {
        let (doc, url) = try openDoc()
        let page = doc.pdfView.document!.page(at: 0)!
        doc.pdfView.tool = .pen
        let ink = doc.pdfView.makeInk(points: [CGPoint(x: 100, y: 100), CGPoint(x: 150, y: 130), CGPoint(x: 200, y: 110)])
        page.addAnnotation(ink)
        let sel = doc.pdfView.document!.findString("alpha", withOptions: [])[0]
        doc.pdfView.applyHighlight(sel)

        let out = url.deletingLastPathComponent().appendingPathComponent("out-\(UUID().uuidString).pdf")
        try doc.write(to: out, ofType: "com.adobe.pdf")
        let reloaded = PDFDocument(url: out)!
        let kinds = reloaded.page(at: 0)!.annotations.compactMap { $0.type }
        XCTAssertTrue(kinds.contains("Ink"), "ink missing: \(kinds)")
        XCTAssertTrue(kinds.contains("Highlight"), "highlight missing: \(kinds)")
        // Undo removes the highlight again.
        doc.undoManager?.undo()
        XCTAssertFalse(doc.pdfView.document!.page(at: 0)!.annotations.contains { $0.type == "Highlight" })
    }

    /// Renders the PDF window off screen so the layout can be looked at without screen-capture permission.
    /// Writes /tmp/qd_pdf_window_<scheme>.png and checks the image is not blank.
    @MainActor
    func testRenderWindowSnapshot() throws {
        let (doc, _) = try openDoc()
        doc.tool = .pen
        for (name, appearance) in [("light", NSAppearance.Name.aqua), ("dark", NSAppearance.Name.darkAqua)] {
            let host = NSHostingView(rootView: PDFContentView(doc: doc))
            host.frame = NSRect(x: 0, y: 0, width: 900, height: 640)
            host.appearance = NSAppearance(named: appearance)
            let win = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
            win.contentView = host
            win.appearance = NSAppearance(named: appearance)
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return XCTFail("no bitmap") }
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = rep.representation(using: .png, properties: [:])!
            try png.write(to: URL(fileURLWithPath: "/tmp/qd_pdf_window_\(name).png"))
            XCTAssertGreaterThan(png.count, 5000)
        }
    }

    func testSaveWritesACopyAndNeverTheOriginal() throws {
        let (doc, url) = try openDoc()
        let before = try Data(contentsOf: url)
        let page = try XCTUnwrap(doc.pdfView.document?.page(at: 0))
        let ink = doc.pdfView.makeInk(points: [CGPoint(x: 80, y: 600), CGPoint(x: 200, y: 620)])
        page.addAnnotation(ink)
        doc.registerAdded(ink, on: page, name: "Draw")
        XCTAssertTrue(doc.unsaved)
        let copy = try XCTUnwrap(doc.saveCopy())
        XCTAssertEqual(copy.lastPathComponent, url.deletingPathExtension().lastPathComponent + "-qd.pdf")
        XCTAssertEqual(try Data(contentsOf: url), before, "the original must stay byte-identical")
        XCTAssertFalse(doc.unsaved)
        let reopened = try XCTUnwrap(PDFDocument(url: copy))
        XCTAssertTrue(reopened.page(at: 0)!.annotations.contains { $0.type == "Ink" && $0.userName == AnnotatingPDFView.author })
    }

    func testEraserRemovesSavedMarkupAndUndoRestoresIt() throws {
        let (doc, _) = try openDoc()
        let page = try XCTUnwrap(doc.pdfView.document?.page(at: 0))
        let ink = doc.pdfView.makeInk(points: [CGPoint(x: 80, y: 600), CGPoint(x: 200, y: 620)])
        page.addAnnotation(ink)
        doc.registerAdded(ink, on: page, name: "Draw")
        let copy = try XCTUnwrap(doc.saveCopy())
        let reopened = try openDocAt(copy)
        let p2 = try XCTUnwrap(reopened.pdfView.document?.page(at: 0))
        let saved = try XCTUnwrap(p2.annotations.first { $0.type == "Ink" })
        XCTAssertTrue(AnnotatingPDFView.hit(saved, at: CGPoint(x: 140, y: 610)), "a point on the stroke hits")
        XCTAssertFalse(AnnotatingPDFView.hit(saved, at: CGPoint(x: 140, y: 700)), "a point far from the stroke misses")
        reopened.registerRemoved(saved, from: p2, name: "Erase")
        XCTAssertFalse(p2.annotations.contains { $0.type == "Ink" })
        reopened.undoManager?.undo()
        XCTAssertTrue(p2.annotations.contains { $0.type == "Ink" })
    }

    private func openDocAt(_ url: URL) throws -> PDFViewerDocument {
        let d = PDFViewerDocument()
        try d.read(from: url, ofType: "com.adobe.pdf")
        d.fileURL = url
        return d
    }
}
