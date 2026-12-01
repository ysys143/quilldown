import XCTest
@testable import Quilldown

final class PlainTextStyleTests: XCTestCase {
    private func parse(_ json: String) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    }

    func testDefaultsLeaveFontAndColorsToMarkdownStyle() {
        let o = parse(PlainTextStyle.json(font: "default", size: 14, line: 1.5, bg: "default", custom: "#ffffff"))
        XCTAssertNil(o["font"])
        XCTAssertNil(o["bg"])
        XCTAssertNil(o["color"])
        XCTAssertEqual(o["size"] as? Double, 14)
        XCTAssertEqual(o["lineHeight"] as? Double, 1.5)
    }

    func testPresetSetsBackgroundAndMatchingText() {
        let o = parse(PlainTextStyle.json(font: "mono", size: 18, line: 1.8, bg: "dark", custom: "#ffffff"))
        XCTAssertEqual(o["bg"] as? String, "#1e1e1e")
        XCTAssertEqual(o["color"] as? String, "#d4d4d4")
        XCTAssertTrue((o["font"] as? String ?? "").contains("monospace"))
    }

    func testCustomBackgroundPicksReadableText() {
        let light = parse(PlainTextStyle.json(font: "default", size: 14, line: 1.5, bg: "custom", custom: "#fff8c6"))
        XCTAssertEqual(light["bg"] as? String, "#fff8c6")
        XCTAssertEqual(light["color"] as? String, "#1f2328")
        let dark = parse(PlainTextStyle.json(font: "default", size: 14, line: 1.5, bg: "custom", custom: "#101820"))
        XCTAssertEqual(dark["color"] as? String, "#e6e6e6")
    }

    func testBadCustomColorFallsBackToDefaultBackground() {
        let o = parse(PlainTextStyle.json(font: "default", size: 14, line: 1.5, bg: "custom", custom: "not-a-color"))
        XCTAssertNil(o["bg"])
    }

    func testSizeAndLineAreClamped() {
        let o = parse(PlainTextStyle.json(font: "default", size: 99, line: 9, bg: "default", custom: "#ffffff"))
        XCTAssertEqual(o["size"] as? Double, 32)
        XCTAssertEqual(o["lineHeight"] as? Double, 2.4)
    }
}
