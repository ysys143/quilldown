import XCTest
import PDFKit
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
}
