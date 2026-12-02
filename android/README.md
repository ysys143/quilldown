# Quilldown for Android

Lightweight viewer for Markdown, text, PDF and PowerPoint (`.pptx`). Reuses the exact `render.html` + markdown-it / KaTeX / Prism bundle from the macOS app, wrapped in a thin Kotlin `WebView` shell.

- No ads, no tracking, no network. All rendering is local.
- Tap a `.md`, `.txt`, `.pdf` or `.pptx` file from any file manager and it opens here. `.md` and `.txt` files can be edited: **Edit** in the top bar swaps the page for a plain text editor, **Save** writes the original file, **Done** goes back to reading (unsaved changes ask first). A file opened from another app may be read-only to Quilldown; Save then asks you to pick the same file once to allow writing.
- Single source of truth for rendering: Gradle merges `../Quilldown/Resources/` into the APK's assets so the Android build is always in lock-step with the desktop build.

## Download

Grab the signed release APK from [GitHub Releases](https://github.com/ysys143/quilldown/releases/latest) (`Quilldown-android-v*.apk`).

On first install you'll see a one-time "install unknown apps" prompt — enable it for whichever app handed you the APK (My Files, Chrome, KakaoTalk, etc.). Subsequent updates install silently because the APK is signed with a stable keystore.

## Requirements

- Android Studio Hedgehog (2023.1.1) or newer, OR `sdkmanager` + JDK 17 on the command line
- Android SDK with platform 34 and build-tools 34
- Target device: Android 8.0+ (API 26)

## Build a debug APK

```bash
cd android
./gradlew assembleDebug        # first run will ask Gradle to fetch deps
```

Output: `app/build/outputs/apk/debug/app-debug.apk` (~3-4 MB).

If you don't have a `gradlew` wrapper yet, generate it once:

```bash
cd android
gradle wrapper --gradle-version 8.7
```

## Install on your phone

### Option 1 — ADB (recommended if you have USB debugging on)

1. Enable Developer Options on your phone: Settings → About → tap Build Number 7 times.
2. Enable USB Debugging: Settings → System → Developer Options → USB debugging.
3. Plug the phone in, accept the "allow this computer" prompt.
4. ```bash
   cd android
   ./gradlew installDebug
   ```

### Option 2 — sideload the APK

1. Build the APK (above).
2. Transfer `app-debug.apk` to the phone (AirDrop-alternatives: KDE Connect, Google Drive, email to yourself, Pushbullet, etc.).
3. On the phone, tap the APK file. Accept the "Install unknown apps" prompt for your file manager.

## Usage

Open any `.md` / `.markdown` / `.mdown` / `.mkd` file from your file manager, Files app, Gmail attachment, Drive, etc. The system share/open menu will list Quilldown as a handler.

Features that carry over from the macOS build:

- GitHub-flavored Markdown rendering (markdown-it + markdown-it-task-lists)
- Math: KaTeX (inline `$...$`, display `$$...$$`, `\(...\)`, `\[...\]`) — lazy-loaded
- Code syntax highlighting: Prism.js with 18 languages — lazy-loaded per language
- Mermaid diagrams: lazy-loaded when a `mermaid` fenced block is present

Added on Android:

- **PDF** (pdf.js, bundled): find, go to page, bookmarks, highlighter / pen / pencil / eraser with undo, share. Markup is kept in the app while you draw and written to `Download/Quilldown/<name>-qd.pdf` when you press Save (or automatically a few seconds after the last change, if you turn on "Auto-save copy"). The original file is never changed. Opening a `-qd` copy turns its Quilldown markup back into editable strokes. Single-finger touch draws when a drawing tool is selected; use the Hand tool or two fingers to scroll and zoom.
- **Slides** (`.pptx`): speaker notes with show/hide, text size and a resizable panel; the rotate button switches landscape and portrait. Old `.ppt` is not supported.
- **Text files**: a settings dialog for font, size, line spacing and background; the system bars follow the page color.
- **Recent list**: grouped by day, with a filter (search icon). If the original file can no longer be read, the entry opens from a private copy.
- **Buttons**: settings and rotate buttons float at the lower right on every file (plus bookmark on PDFs). Long-press the settings button and drag to move it; drop it on the top bar to dock it there, or drag it out again. "Hide floating buttons" in the settings sheet moves settings to the top bar.
- **Look**: a cream light theme by default; "Match system dark mode" is in the settings menu. Bookmark and settings buttons sit in the lower right.

<img src="../assets/screens/android-pdf.png" width="200"> <img src="../assets/screens/android-slides.png" width="200">

Not ported (yet):

- Markdown editor with syntax highlighting and split preview (the Android editor is plain text)
- TOC sidebar
- Markdown PDF export
- File watching
