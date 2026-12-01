import XCTest
import WebKit
import CryptoKit
@testable import Quilldown

/// Saving writes a "-qd" copy next to the file and never touches the file itself.
final class HwpSaveTests: XCTestCase {
    private var dir: URL!
    private var keep: [HwpDocument] = []   // the app's document controller owns documents; the test must too

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("hwp-save-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func fixture(_ name: String, as newName: String? = nil) throws -> URL {
        let src = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/" + name)
        let dst = dir.appendingPathComponent(newName ?? name)
        try FileManager.default.copyItem(at: src, to: dst)
        return dst
    }
    private func sha(_ url: URL) throws -> String { SHA256.hash(data: try Data(contentsOf: url)).map { String(format: "%02x", $0) }.joined() }

    @MainActor
    private func open(_ url: URL) async throws -> (HwpDocument, HwpViewController, WKWebView) {
        let doc = HwpDocument()
        keep.append(doc)
        doc.fileURL = url
        try doc.read(from: try Data(contentsOf: url), ofType: "com.hancom.hwp")
        doc.makeWindowControllers()
        doc.windowControllers.first?.window?.orderBack(nil)
        let vc = try XCTUnwrap(doc.viewController)
        func find(_ v: NSView) -> WKWebView? { if let w = v as? WKWebView { return w }; for c in v.subviews { if let w = find(c) { return w } }; return nil }
        let web = try XCTUnwrap(find(vc.view))
        var n = 0
        for _ in 0..<80 {
            try await Task.sleep(nanoseconds: 250_000_000)
            n = (try? await web.evaluateJavaScript("QDHwp.count()") as? Int) ?? 0
            if n > 0 { break }
        }
        XCTAssertGreaterThan(n, 0)
        try await Task.sleep(nanoseconds: 300_000_000)
        _ = try await web.evaluateJavaScript("QDHwpEdit.setEdit(true)")
        _ = try await web.evaluateJavaScript("QDHwpEdit._setCaret({sec:0,para:0,off:0}, false)")
        return (doc, vc, web)
    }

    @MainActor
    private func save(_ vc: HwpViewController, _ web: WKWebView? = nil) async -> Bool {
        let ok = await withCheckedContinuation { c in vc.saveNow { c.resume(returning: $0) } }
        if !ok, let web {
            let t = try? await web.evaluateJavaScript("document.getElementById('toast').textContent") as? String
            XCTFail("save failed; page said: \(t ?? "nil")")
        }
        return ok
    }

    @MainActor
    private func text(_ web: WKWebView) async throws -> String {
        let s = try await web.evaluateJavaScript("JSON.stringify(QDHwpEdit._text())") as? String ?? "[]"
        return try JSONDecoder().decode([String].self, from: Data(s.utf8)).joined(separator: "\n")
    }

    @MainActor
    func testSaveWritesCopyAndLeavesOriginalUntouched() async throws {
        let orig = try fixture("hello.hwp")
        let before = try sha(orig)
        let (doc, vc, web) = try await open(orig)
        XCTAssertFalse(vc.dirty)
        _ = try await web.evaluateJavaScript("QDHwpEdit._typeText('SAVED ')")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertTrue(vc.dirty, "typing marks the document edited")
        XCTAssertTrue(doc.isDocumentEdited)
        let ok = await save(vc, web)
        XCTAssertTrue(ok)
        let copy = dir.appendingPathComponent("hello-qd.hwp")
        XCTAssertTrue(FileManager.default.fileExists(atPath: copy.path), "copy written next to the original")
        XCTAssertEqual(try sha(orig), before, "the original is byte-for-byte unchanged")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertFalse(vc.dirty, "saved: no longer edited")
        XCTAssertFalse(doc.isDocumentEdited)
        // the copy opens again and has the edit
        let (_, _, web2) = try await open(copy)
        let t = try await text(web2)
        XCTAssertTrue(t.hasPrefix("SAVED 안녕하세요"), t)
    }

    @MainActor
    func testHwpxIsSavedAsHwpx() async throws {
        let orig = try fixture("hello.hwpx")
        let before = try sha(orig)
        let (_, vc, web) = try await open(orig)
        _ = try await web.evaluateJavaScript("QDHwpEdit._typeText('X')")
        let ok = await save(vc, web)
        XCTAssertTrue(ok)
        let copy = dir.appendingPathComponent("hello-qd.hwpx")
        XCTAssertTrue(FileManager.default.fileExists(atPath: copy.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("hello-qd.hwp").path))
        XCTAssertEqual(try sha(orig), before)
        let head = try Data(contentsOf: copy).prefix(2)
        XCTAssertEqual(Array(head), [0x50, 0x4B], "zip container")
    }

    /// A file that already is a "-qd" copy is updated in place; no "-qd-qd" file appears.
    @MainActor
    func testQdCopyIsSavedInPlace() async throws {
        let copy = try fixture("hello.hwp", as: "hello-qd.hwp")
        let (_, vc, web) = try await open(copy)
        _ = try await web.evaluateJavaScript("QDHwpEdit._typeText('IN PLACE ')")
        let ok = await save(vc, web)
        XCTAssertTrue(ok)
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted()
        XCTAssertEqual(names, ["hello-qd.hwp"], "\(names)")
        let (_, _, web2) = try await open(copy)
        let t = try await text(web2)
        XCTAssertTrue(t.hasPrefix("IN PLACE "), t)
    }

    @MainActor
    func testNothingToSaveWritesNothing() async throws {
        let orig = try fixture("hello.hwp")
        let (_, vc, _) = try await open(orig)
        let ok = await save(vc)
        XCTAssertTrue(ok)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path), ["hello.hwp"])
    }

    /// With auto-save on, a change is written a few seconds later without pressing save.
    @MainActor
    func testAutoSaveWritesCopy() async throws {
        let orig = try fixture("hello.hwp")
        let (_, vc, web) = try await open(orig)
        _ = try await web.evaluateJavaScript("QDHwpEdit.setAuto(true)")
        _ = try await web.evaluateJavaScript("QDHwpEdit._typeText('AUTO ')")
        let copy = dir.appendingPathComponent("hello-qd.hwp")
        for _ in 0..<40 { if FileManager.default.fileExists(atPath: copy.path) { break }; try await Task.sleep(nanoseconds: 250_000_000) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: copy.path), "auto-save wrote the copy")
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertFalse(vc.dirty)
    }
}
