import XCTest
import WebKit
import PDFKit
@testable import Quilldown

/// A dragging session that carries file URLs, enough for the views' drop handlers.
private final class FakeDrag: NSObject, NSDraggingInfo {
    let draggingPasteboard: NSPasteboard
    init(urls: [URL]) {
        draggingPasteboard = NSPasteboard(name: NSPasteboard.Name("qd-test-drag-\(UUID().uuidString)"))
        draggingPasteboard.clearContents()
        draggingPasteboard.writeObjects(urls as [NSURL])
    }
    var draggingDestinationWindow: NSWindow? { nil }
    var draggingSourceOperationMask: NSDragOperation { .copy }
    var draggingLocation: NSPoint { .zero }
    var draggedImageLocation: NSPoint { .zero }
    var draggedImage: NSImage? { nil }
    var draggingSource: Any? { nil }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation: NSDraggingFormation { get { .default } set {} }
    var animatesToDestination: Bool { get { false } set {} }
    var numberOfValidItemsForDrop: Int { get { 1 } set {} }
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }
    func slideDraggedImage(to screenPoint: NSPoint) {}
    func enumerateDraggingItems(options enumOpts: NSDraggingItemEnumerationOptions, for view: NSView?, classes classArray: [AnyClass],
                                searchOptions: [NSPasteboard.ReadingOptionKey: Any], using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
    func resetSpringLoading() {}
}

final class FileDropTests: XCTestCase {
    private func tempCopy(of name: String) throws -> URL {
        let src = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/" + name)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("drop-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dst = dir.appendingPathComponent(name)
        try FileManager.default.copyItem(at: src, to: dst)
        return dst
    }

    @MainActor
    private func waitForDocument(_ url: URL) async -> NSDocument? {
        for _ in 0..<40 {
            if let d = NSDocumentController.shared.documents.first(where: { $0.fileURL?.lastPathComponent == url.lastPathComponent }) { return d }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return nil
    }

    /// A .hwp dropped on an open viewer window opens as its own document.
    @MainActor
    func testDropOnWebViewWindowOpensDocument() async throws {
        let hwp = try tempCopy(of: "hello.hwp")
        let web = DropWKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        let drag = FakeDrag(urls: [hwp])
        XCTAssertEqual(web.draggingEntered(drag), .copy)
        XCTAssertTrue(web.performDragOperation(drag))
        let doc = await waitForDocument(hwp)
        XCTAssertTrue(doc is HwpDocument, "opened: \(String(describing: doc))")
        doc?.close()
    }

    @MainActor
    func testDropOnPDFWindowOpensDocument() async throws {
        let hwp = try tempCopy(of: "hello.hwpx")
        let view = AnnotatingPDFView()
        let drag = FakeDrag(urls: [hwp])
        XCTAssertEqual(view.draggingEntered(drag), .copy)
        XCTAssertTrue(view.performDragOperation(drag))
        let doc = await waitForDocument(hwp)
        XCTAssertTrue(doc is HwpDocument, "opened: \(String(describing: doc))")
        doc?.close()
    }
}
