# Quilldown

<img src="assets/icon.png" width="96" height="96">

<img src="assets/hero.png" alt="Quilldown on Mac and Android: Markdown editing, Recent list, PDF markup and slides with notes">

A lightweight, native macOS viewer and editor for Markdown, plain text, PDF and PowerPoint (`.pptx`), built with SwiftUI and WebKit, with a matching Android app. Write, preview, annotate and present—all locally, with no network and no external dependencies.

## Features

- **Read and Edit in place**: The Read | Edit switch swaps the page where it is. The editor uses the reading page's column, type and colors, and keeps your scroll position, so the page you were reading is the page you edit. Split view (Cmd+2) is still there.
- **PDF viewer and markup**: Find, go to page, bookmarks, share, plus highlighter, pen, pencil and eraser with undo. Markup is saved into a `<name>-qd.pdf` copy next to the original; the original is never changed. Auto-save is optional.
- **Slides (`.pptx`)**: Opens PowerPoint decks with speaker notes. Show or hide the notes, change their text size, and drag the divider to resize the panel. Old `.ppt` files are not supported.
- **Hangul documents (`.hwp`, `.hwpx`)**: View and make simple edits on macOS and Android, using the open-source [rhwp](https://github.com/edwardkim/rhwp) engine (MIT) compiled to WebAssembly. Typing with Korean input, caret and selection, undo and redo, bold, italic, underline, size, color and alignment. Edits are saved into a `<name>-qd` copy; the original is never changed.
- **Text files (`.txt`)**: Shown like a Markdown paragraph, with a settings dialog for font, size, line spacing and background; the window bar follows the chosen background.
- **One design**: A cream light theme by default (system dark mode is opt-in), the same tokens on macOS, Android and in the reader. The design file is `design/quilldown.pen`.
- **Multiple View Modes**: Editor-only, preview-only, or split view with synchronized scrolling
- **Editor Syntax Highlighting**: Live Sublime-style coloring for headings, bold, italic, inline code, fenced code blocks, links, blockquotes, list markers, and math
- **QuickLook Preview**: Press Space on any `.md` file in Finder for an instant, fully rendered preview (no need to launch the app)
- **Find in Document**: Cmd+F in the toolbar — native `NSSearchField` in preview/split, NSTextView Find bar in editor; works with Korean/CJK input methods
- **Math Equations**: Full support for LaTeX via KaTeX with both inline (`$...$`) and display (`$$...$$`, `\(...\)`, `\[...\]`) syntax
- **Diagrams**: Create flowcharts, sequence diagrams, class diagrams, and more with Mermaid
- **Code Syntax Highlighting**: Code blocks with 18+ language support via Prism.js in the preview
- **Table of Contents**: Auto-generated sidebar with clickable navigation to headings
- **PDF Export**: Export rendered markdown as PDF with Cmd+Shift+E
- **Live File Watching**: External file edits automatically refresh in the app (compatible with vim, emacs, and other editors)
- **Dark Mode**: Full support for macOS dark mode with automatic detection
- **Zoom**: Adjustable zoom from 50% to 300%
- **No External Dependencies**: All rendering libraries are bundled—no internet connection or package manager required

## Screenshots

| Mac: edit in place | Mac: PDF | Mac: slides with notes |
|---|---|---|
| <img src="assets/screens/mac-editor.png" width="260"> | <img src="assets/screens/mac-pdf.png" width="260"> | <img src="assets/screens/mac-slides.png" width="260"> |

| Android: Recent (design mock-up) | Android: PDF markup | Android: slides with notes |
|---|---|---|
| <img src="assets/screens/android-recent.png" width="200"> | <img src="assets/screens/android-pdf.png" width="200"> | <img src="assets/screens/android-slides.png" width="200"> |

The Mac PDF image is an off-screen render of the window chrome without a document page. The Android Recent image is the design mock-up (`design/`); the other images are real renders of the app.

## System Requirements

- macOS 14.0 (Sonoma) or later
- Apple Silicon or Intel Mac

## Installation

### Homebrew

```bash
brew tap ysys143/tap
brew install --cask quilldown
```

### Direct Download

Download the latest DMG from [GitHub Releases](https://github.com/ysys143/quilldown/releases) and drag Quilldown to Applications.

### Build from Source

**Requirements:**
- Xcode 16.0 or later
- XcodeGen

**Steps:**

```bash
# Clone the repository
git clone https://github.com/ysys143/quilldown.git
cd quilldown

# Generate Xcode project
xcodegen generate

# Build and create DMG
./scripts/create-dmg.sh
```

The built app will be available as `Quilldown.dmg`.

**Or, using an AI coding agent:**

```bash
# Claude Code
claude --continue --dangerously-skip-permissions -p "build and copy to application folder"

# Gemini CLI
gemini -y -p "build and copy to application folder"

# OpenAI Codex
codex -a never "build and copy to application folder"
```

## Usage

### Opening Files

Open Quilldown and create a new markdown file, or drag and drop any supported file (see [Supported File Types](#supported-file-types)) onto the app.

### View Modes

Switch between three view modes using the toolbar buttons or keyboard shortcuts:

| Mode | Keyboard Shortcut | Description |
|------|-------------------|-------------|
| Editor | Cmd+1 | Edit markdown source with syntax highlighting |
| Preview | Cmd+3 | View rendered markdown |
| Split | Cmd+2 | Edit and preview side-by-side with synchronized scrolling |

### PDF

- Toolbar: page number, find (Cmd+F), save a copy (Cmd+S), share. Bookmark (Cmd+D) and settings are the round buttons in the lower right; the tool dock at the bottom holds select, highlighter, pen, pencil and eraser.
- **Saving never touches the original.** Cmd+S writes `<name>-qd.pdf` beside it. Markup made by Quilldown is tagged with the author "Quilldown", so it stays editable and erasable when you open the copy again.
- Settings (gear): auto-save the copy a few seconds after the last change, save now, share.

### Slides

Open a `.pptx` file. Use the arrow buttons, swipe or the arrow keys to move between slides. Swiping is up/down by default; the settings choose up/down, left/right or both. Lower right: the full-screen button (or `F`) shows only the slide, the notes button (or `N`) shows or hides the speaker notes, and the rotate button moves the notes beside or below the slide. `A-` / `A+` change the notes text size, and the handle above (or beside) the panel resizes it. Charts, SmartArt, animations and embedded media are not drawn; layout is close to, not identical with, PowerPoint.

### Hangul documents

Open a `.hwp` or `.hwpx` file (drop it on a window, or use Open). Scroll to read; pages are drawn when they come near the screen. Pinch to zoom on a phone.

- **Edit** (upper right) switches the page to editing in place. Tap or click to place the caret, drag or long press to select, double click selects a word. Korean composition works as you type. The round buttons beside it are save (a dot shows unsaved changes), undo and redo; **Done** goes back to reading.
- The **format dock** above the keyboard has bold, italic, underline, text size (`A-` / `A+`), text color (six colors) and alignment (each press cycles left, center, right, justify). With no selection, a choice applies to the next characters you type.
- **Saving never touches the original.** Save (or Cmd+S) writes `<name>-qd.hwp` next to the file (Android: `Download/Quilldown/`); a `.hwpx` is saved as `.hwpx`. Before writing, the saved bytes are opened again and must match the document's text and page count; if they do not, nothing is written. If the engine reports content it cannot keep, you are told. A file that already ends in `-qd` is updated in place.
- Leaving a document with unsaved changes asks whether to save a copy. Settings (gear) has auto-save, which writes the copy a few seconds after the last change.
- **Limits**: only body text is editable (no table cells, pictures, headers or footnotes); no selection handles on a phone yet; fonts of Hancom Office are not included, so line breaks can differ slightly from the original; PDF import is not included. We could not open a saved copy in Hancom Office, so check an important document there before relying on it.

### Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Editor mode | Cmd+1 |
| Split view | Cmd+2 |
| Preview mode | Cmd+3 |
| Toggle sidebar | Cmd+B |
| Find | Cmd+F |
| Zoom in | Cmd++ |
| Zoom out | Cmd+- |
| Actual size | Cmd+0 |
| Reload document | Cmd+R |
| Export as PDF | Cmd+Shift+E |
| PDF: save copy / bookmark | Cmd+S / Cmd+D |
| Slides: next / previous / notes | Right / Left / N |

### Writing Markdown

Quilldown supports standard markdown syntax plus extended features:

**Math Equations:**

Inline: $E = mc^2$ / Display:

$$\int_0^\infty e^{-x^2} dx = \frac{\sqrt{\pi}}{2}$$

**Diagrams (Mermaid):**

```mermaid
graph TD
    A[Start] --> B[Process]
    B --> C{Decision}
    C -->|Yes| D[End]
    C -->|No| B
```

**Code Blocks with Syntax Highlighting:**

```swift
let greeting = "Hello, Quilldown!"
print(greeting)
```

Supports 18+ languages including Swift, Python, JavaScript, Go, Rust, TypeScript, and more.

### Sidebar Navigation

The table of contents sidebar automatically generates from your document's headings. Click any heading to jump to that section. Toggle the sidebar with Cmd+B or the toolbar button.

### External File Watching

When you open a markdown file, Quilldown watches for changes. If the file is modified by an external editor (vim, VS Code, etc.), the app automatically refreshes the content. External changes take priority over unsaved local edits and are applied without a confirmation dialog. The editor preserves the selection and visible text position; updates received during IME composition are applied after composition ends.

### PDF Export

Export your rendered markdown as a PDF:
1. Open a markdown file
2. Press Cmd+Shift+E (or menu: File > Export as PDF...)
3. Choose save location and filename

The exported PDF includes all rendered math, diagrams, and formatted code.

## Supported File Types

- `.md` - Standard markdown
- `.markdown` - Markdown variant
- `.mdown` - Markdown variant
- `.mkd` - Markdown variant
- `.txt` - Plain text (shown as paragraphs; settings dialog)
- `.pdf` - PDF (view, search, bookmarks, markup, share)
- `.pptx` - PowerPoint presentation (view with notes). `.ppt` is not supported.
- `.hwp`, `.hwpx` - Hangul documents (view and simple edits, saved as a `-qd` copy)

## Technology Stack

- **Language**: Swift 5.9
- **UI Framework**: SwiftUI
- **Web Rendering**: WebKit (WKWebView)
- **Markdown Parser**: markdown-it
- **Math Rendering**: KaTeX
- **Syntax Highlighting**: Prism.js
- **Diagrams**: Mermaid
- **PDF**: PDFKit (macOS), pdf.js and pdf-lib (Android)
- **Slides**: a shared renderer (`Quilldown/Resources/slides`) built on JSZip
- **Hangul**: [rhwp](https://github.com/edwardkim/rhwp) v0.9.1 (MIT) built to WebAssembly by `scripts/build-rhwp.sh` (PDF import removed, size optimized: 13.1 MB instead of 27.9 MB); the editor is `Quilldown/Resources/hwp/hwp-edit.js`
- **Icons**: Lucide (ISC)

## Performance

- **App Size**: ~4.1 MB without the Hangul engine, which adds about 13 MB (WebAssembly)
- **DMG Size**: ~1.7 MB
- Minimal memory footprint with fast markdown rendering

## Architecture

Quilldown uses a modular architecture with clear separation of concerns:

- **ContentView**: Main layout managing view modes and sidebar
- **MarkdownEditorView**: Native text editor with line numbers
- **MarkdownWebView**: WebKit-based renderer with embedded rendering libraries
- **MarkdownDocument**: Document management and undo/redo support
- **FileWatcher**: Monitors external file changes and reloads content
- **SyncCoordinator**: Keeps editor and preview scrolling synchronized
- **TOCSidebarView**: Table of contents navigation

All rendering happens locally in an embedded HTML/JavaScript environment with no external dependencies.

## Privacy

Quilldown does not collect any data and does not require internet connectivity. All rendering happens locally on your machine.

## Contributing

Contributions are welcome. Please feel free to submit pull requests or open issues for bugs and feature requests.

## Troubleshooting

**Q: "Quilldown can't be opened" / Gatekeeper warning**
A: Since Quilldown is distributed outside the Mac App Store without Apple notarization, macOS may block it. To open:

- **Option 1**: Right-click the app and select "Open", then click "Open" in the dialog.
- **Option 2**: Run in Terminal:
  ```bash
  xattr -cr /Applications/Quilldown.app
  ```
- **Option 3**: Go to **System Settings > Privacy & Security**, scroll down, and click "Open Anyway" next to the Quilldown message.

**Q: The app won't open PDFs**
A: Quilldown is a markdown-focused editor, not a general document viewer. Use Preview or another PDF reader for PDF files.

**Q: Diagram/math rendering not working**
A: Ensure you're using the correct syntax. Check that markdown blocks are properly formatted with triple backticks for code and correct LaTeX delimiters for math.

**Q: External file changes not detected**
A: File watching works best with standard file write operations. Some editors with unusual save mechanisms may not trigger updates. Use Cmd+R to manually reload.

**Q: Can I use Quilldown in a terminal-only environment?**
A: No, Quilldown is a native macOS GUI application and requires a graphical display.

## Windows

A Windows version (`Quilldown.exe`) is included in the repository root and available in [Releases](https://github.com/ysys143/quilldown/releases).

> **[WARN] This executable is not code-signed.** Windows SmartScreen will likely block it on first run. You must manually allow it:
>
> 1. When the "Windows protected your PC" dialog appears, click **"More info"** -> **"Run anyway"**
> 2. Or right-click the file -> **Properties** -> check **"Unblock"** -> OK
>
> If you are uncomfortable with this, you can **build from source** instead -- see the [Development](#development) section.

## Development

### Project Structure

```
Quilldown/               # macOS native app (SwiftUI + WebKit)
├── *.swift              # Core application files
├── Resources/           # Shared web assets (HTML, CSS, JavaScript)
│   ├── slides/          # .pptx renderer shared with Android
│   └── hwp/             # .hwp/.hwpx viewer and editor, rhwp WebAssembly engine (see its README and licenses)
├── DesignTokens.swift   # Colors and shared controls (design/quilldown.pen)
├── PDFViewerDocument.swift, SlidesDocument.swift, HwpDocument.swift
├── Assets.xcassets/     # App icons and images
└── Info.plist           # App metadata
Quilldown.exe            # Windows version
android/                 # Android app (Kotlin + WebView), see android/README.md
design/                  # quilldown.pen design system and screen mock-ups
```

### Regression Tests

```bash
xcodegen generate
xcodebuild -project Quilldown.xcodeproj -scheme Quilldown -configuration Debug CODE_SIGN_IDENTITY=- test
```

The macOS tests cover Korean font fallback after editing, incremental highlighting against full highlighting, pending background work, external writes and atomic replacements, selection and scroll preservation, IME composition, saving, undo, and document window controls.

### Building for Distribution

To create a signed and notarized macOS build:

```bash
./scripts/create-dmg.sh
codesign --sign 'Developer ID Application: Your Name' Quilldown.dmg
xcrun notarytool submit Quilldown.dmg --keychain-profile 'profile' --wait
xcrun stapler staple Quilldown.dmg
```

## Changelog

### v1.2.11

- Android: `.md` and `.txt` files can be edited. **Edit** in the top bar swaps the page for a plain-text editor, **Save** writes the original file, **Done** or Back returns to reading and asks first when there are unsaved changes. A file opened from another app may be read-only to Quilldown; Save then asks you to pick the same file once to allow writing.

### v1.2.10

- Android: the Open File picker no longer greys out `.hwpx` files on pickers that treat the MIME list as an allow-list (it now offers every file; what opens is decided by the name and content).
- Android: `.hwpx` (and `.hwp`, `.pdf`, `.md`, `.txt`, `.pptx`) files now show Quilldown in "Open with" when the file name has more than one dot (for example `report.v2.hwpx`), and Hancom's other MIME types for `.hwpx` (`application/vnd.hancom.hwpx`, `application/haansofthwpx`) are recognized too. A file manager that sends a file with no extension in its address and a generic type (`application/octet-stream`) is still not offered Quilldown; use Open File in the app for those.

### v1.2.9

- Android: Rename and Delete in the Recent list no longer stop at "Android does not let Quilldown ..." for files the app has no write access to (files opened from another app, or picked before v1.2.8). Quilldown asks, you pick the same file once in the system picker, and the change is made (the picked file must have the same name and size). Files picked with Open File from now on need no extra step.

### v1.2.8

- Android: faster PDF viewer. The first page shows before every page is measured, pages are drawn when needed with a short look-ahead and a bounded cache, the file is read once, the viewer page is loaded while the app is idle, the last page and position are restored when you reopen a document, and a password prompt no longer stays over the next document. On the 300-page test PDF in the emulator the first page came up in about 265 ms instead of 445 ms and the sustained-scroll frame rate roughly doubled; real devices were not measured. The rendering resolution cap is 2048 px (it was 3000), so very large zooms and landscape pages can look slightly softer.
- Hangul (`.hwp`, `.hwpx`): view and simple edits on macOS and Android with the rhwp engine; Korean composition, caret and selection, undo and redo, bold, italic, underline, size, color and alignment; saved into a `-qd` copy after a round-trip check, with optional auto-save and a prompt when leaving unsaved changes. The engine build is reproducible with `scripts/build-rhwp.sh`.
- Android: long press a file in the Recent list for Share, Rename and Delete (delete asks first). They act on the real file when Android allows it (files picked from now on carry write access); otherwise you are told and can remove the entry from the list.
- macOS: files dropped on an open document window now open (Markdown, text, PDF, slides, Hangul windows).
- Slides: swipe to change slide, up/down by default, with a setting for left/right or both (Android settings sheet, macOS settings panel).
- macOS: the same settings panel as Android on every window (Markdown, text, PDF, slides): a round gear in the lower right opens match system dark mode, format `.txt` as Markdown, text and background settings, the PDF save options, and a switch that hides the floating gear (it then moves into the window bar).

### v1.2.7

- Android: the rotate button can be moved; settings and rotate snap into tidy slots in the lower right (settings on the right, one up sends the other to the corner); back arrow and Back key return to the Recent list.
- Background, text color and font settings now apply to Markdown too; a setting formats `.txt` files as Markdown; files that are not `.txt` always render as Markdown.

### v1.2.6

- Full screen for slides: only the slide is shown (Esc or Back leaves it); the rotate button stays available.
- Android: one settings sheet (no overflow menu); settings and rotate buttons on every file; "Hide floating buttons" moves settings to the top bar; long-press and drag the settings button to move it, onto the top bar or back out.
- Android: the slides rotate button now keeps working after the first rotation.

### v1.2.5

- Open `.pptx` presentations with speaker notes: show/hide, text size, resizable panel, rotate button. Shared renderer for macOS and Android.

### v1.2.4

- macOS: Save writes a `-qd` copy and never changes the original; new eraser removes markup, including markup in saved copies; optional auto-save; bookmark and settings buttons in the lower right.
- Android: markup in a `-qd` copy is restored as editable strokes; bookmark and settings buttons in the lower right; filter for the recent list; bars follow the text theme.
- Cream (light) is the default look; system dark mode is opt-in.

### v1.2.3

- New design: compact Recent list, glass page capsules and a dark tool dock for PDFs, shared design tokens. macOS Read | Edit swap in place.
- Android: PDF markup saved into a `-qd` copy with background auto-save; recent files open from a private copy; PDFs detected by header.

### v1.2.0 – v1.2.2

- PDF viewing (macOS PDFKit, Android pdf.js) with find, go to page, bookmarks, share and markup; `.txt` files shown like Markdown with a settings dialog.

### v1.1.2 — 2026-04-16

- Android viewer app (Kotlin + WebView) that reuses the same `render.html` + markdown-it / KaTeX / Prism bundle. File picker via Storage Access Framework, recent files list with preview snippet, `ACTION_VIEW` intent handler. Signed release APK attached to the release page.
- Fix: macOS app icon no longer shows a thin white halo in the Dock — the source PNG had a ~7px light frame that leaked through macOS's squircle mask. Re-masked with proper transparent corners (radius ~180) and regenerated every asset size.

### v1.1.1 — 2026-04-15 (performance)

**Dramatic first-open and typing improvements.** Measured against a 87.5KB document:

- **Editor first paint**: 257ms main-thread freeze -> **40ms** (-85%)
- **Editor bulk tail (main blocking)**: 208ms -> **19ms** (-91%) — regex matching now runs on a background queue, the main thread only applies attributes
- **Second document open (pool hit)**: ~830ms -> **~285ms** (-66%)
- **Cold-launch first open**: 830ms -> ~560ms (-33%)
- **Cmd+F first call**: ~300ms -> ~0ms (engine pre-warmed after initial render)

Techniques applied:

- WKWebView pool: one WKWebView is warmed with `render.html` during `App.init` and handed off to the first `MarkdownWebView`; closed documents return the instance for reuse
- Editor incremental highlighting via `NSTextStorageDelegate` + `NSString.paragraphRange` — typing in a 100KB document now re-processes only the surrounding paragraph
- Bulk highlight split: visible first 10KB applied synchronously, tail computed on a `DispatchQueue.global(qos: .userInitiated)` and applied on main as a single batched `beginEditing`/`endEditing` block
- Prism language plugins (18 files, ~40KB) and KaTeX (272KB) are now lazy-loaded via dynamic `<script>` injection, triggered only when a matching code block / math expression appears
- WKWebView `wantsLayer = true`, NSTextView `allowsNonContiguousLayout` + `backgroundLayoutEnabled`
- `WKWebView.find` engine pre-warming after initial render so the user's first Cmd+F avoids the ~300ms indexing cost
- `os_signpost` instrumentation (`com.quilldown.perf` subsystem) for before/after measurement

### v1.1.0 — 2026-04-15

- **QuickLook extension**: Finder Space preview for `.md` files with full rendering (markdown-it + KaTeX + Prism + Mermaid). Implemented via the data-based `QLPreviewProvider` / `QLPreviewReply` API so the extension generates a self-contained HTML string and QuickLook renders it — no WKWebView inside the sandboxed extension.
- **Editor syntax highlighting**: Live Sublime-style coloring powered by `NSTextStorageDelegate` + `NSRegularExpression`. Covers headings, bold/italic/strike, inline code, fenced code blocks, links, blockquotes, list markers, and inline/display math. Palette adapts to light/dark mode.
- **Find in document (Cmd+F)**:
  - Preview/split: native `NSSearchField` in the toolbar (same visual style as Notes.app), driving `WKWebView.find(_:configuration:)`.
  - Editor: dispatches `performTextFinderAction:` to surface NSTextView's built-in Find bar.
  - Intercepts via `NSEvent.addLocalMonitorForEvents` keyed on hardware `keyCode` (3 = F), so the shortcut fires even with Korean/CJK input methods active.
- **Editor layout polish**: text container inset tuned to match the preview body padding (32pt sides, 16pt top/bottom) with `lineFragmentPadding = 0` for exact alignment between editor and preview.

## License

Apache License 2.0. See [LICENSE](LICENSE) for details.
