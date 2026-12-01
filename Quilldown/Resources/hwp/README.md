# Hangul viewer and editor (.hwp, .hwpx)

Shared by macOS (WKWebView) and Android (WebView).

- `hwp.html`, `hwp.js`: the viewer. Pages are drawn as SVG when they come near the screen and released when far away.
- `hwp-edit.js`: the editor on top of the engine: caret, selection, IME composition, undo/redo (engine snapshots), formatting, and
  saving a `-qd` copy after a round-trip check. Body paragraphs only.
- `rhwp_bg.wasm`, `rhwp.js`: the rhwp engine v0.9.1 (https://github.com/edwardkim/rhwp, MIT), built by `scripts/build-rhwp.sh`
  (PDF import removed, size optimized). Do not edit these two files by hand.
- `LICENSE-rhwp.txt`, `THIRD_PARTY_LICENSES-rhwp.md`: licenses of rhwp and of the resources embedded in the WebAssembly.

The native shells are `Quilldown/HwpDocument.swift` and `android/.../HwpViewer.kt`. Tests: `Tests/Hwp*Tests.swift` (they use
documents made by the engine itself, `Tests/Fixtures/hello.hwp`, `hello.hwpx`).
