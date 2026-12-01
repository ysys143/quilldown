import XCTest
import WebKit
import SwiftUI
@testable import Quilldown

final class HwpDocumentTests: XCTestCase {
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/" + name))
    }

    func testRejectsOtherFiles() {
        XCTAssertThrowsError(try HwpDocument().read(from: Data("hello".utf8), ofType: "com.hancom.hwp"))
        XCTAssertNoThrow(try HwpDocument().read(from: Data([0xD0, 0xCF, 0x11, 0xE0, 0, 0]), ofType: "com.hancom.hwp"))
        XCTAssertNoThrow(try HwpDocument().read(from: Data([0x50, 0x4B, 3, 4]), ofType: "com.hancom.hwpx"))
    }

    /// The Open panel and Finder pick the document class from the file's type. On a Mac with LibreOffice or Hancom's viewer
    /// installed, .hwp resolves to their type, so the class must also be reachable by extension.
    func testHwpFilesResolveToHwpDocument() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hwp-type-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        for name in ["hello.hwp", "hello.hwpx"] {
            let url = dir.appendingPathComponent(name)
            try fixture(name).write(to: url)
            let type = try NSDocumentController.shared.typeForContents(of: url)
            XCTAssertTrue(NSDocumentController.shared.documentClass(forType: type) == HwpDocument.self, "\(name) -> \(type)")
        }
    }

    @MainActor
    private func open(_ name: String) async throws -> (HwpViewController, WKWebView) {
        let vc = HwpViewController(data: try fixture(name), key: "test-" + name)
        let win = NSWindow(contentViewController: vc)
        win.setContentSize(NSSize(width: 900, height: 900))
        win.orderBack(nil)
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        let web = try XCTUnwrap(find(vc.view))
        var count = 0
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            count = (try? await web.evaluateJavaScript("QDHwp.count()") as? Int) ?? 0
            if count > 0 { break }
        }
        XCTAssertEqual(count, 1, "\(name) page count")
        try await Task.sleep(nanoseconds: 500_000_000)
        return (vc, web)
    }

    /// Loads the real viewer page and the real WASM engine, opens the document and reads the drawn text back from the page.
    @MainActor
    func testOpensHwpAndHwpx() async throws {
        for name in ["hello.hwp", "hello.hwpx"] {
            let (_, web) = try await open(name)
            let text = try await web.evaluateJavaScript("document.querySelector('.page svg')?.textContent ?? ''") as? String
            let flat = (text ?? "").filter { !$0.isWhitespace }
            XCTAssertTrue(flat.contains("안녕하세요Quilldown한글시험문서"), "\(name) text: \(flat)")
            let pill = try await web.evaluateJavaScript("document.getElementById('pt').textContent") as? String
            XCTAssertEqual(pill, "/ 1")
            if name == "hello.hwp" {
                let snap = try await web.takeSnapshot(configuration: WKSnapshotConfiguration())
                let rep = NSBitmapImageRep(data: snap.tiffRepresentation!)!
                try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "/tmp/qd_hwp_mac.png"))
            }
        }
    }
}
