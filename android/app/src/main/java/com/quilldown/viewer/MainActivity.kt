package com.quilldown.viewer

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toolbar
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/**
 * Single-screen markdown viewer. Loads the same `render.html` + bundled
 * markdown-it / KaTeX / Prism assets used by the macOS build, so rendering
 * fidelity is identical. Markdown and plain text can be edited as plain text and saved in place. No ads, no network.
 *
 * Three entry points to open a file:
 *  1. External `ACTION_VIEW` intent (file manager, Drive, share sheet)
 *  2. "Open File" button → `ACTION_OPEN_DOCUMENT` (system file picker)
 *  3. Tapping an item in the recent-files list on the empty screen
 */
class MainActivity : androidx.activity.ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var pdfWeb: WebView
    private lateinit var slidesWeb: WebView
    private lateinit var slides: SlidesViewer
    private lateinit var hwpWeb: WebView
    private lateinit var hwp: HwpViewer
    private lateinit var pdf: PdfViewer
    private lateinit var emptyState: View
    private lateinit var recentList: LinearLayout
    private lateinit var toolbar: Toolbar

    private lateinit var recent: RecentFilesStore
    private var pendingMarkdown: String? = null
    /** 지금 연 파일이 .txt면 마크다운으로 해석하지 않고 원문 그대로 보인다(render.html renderPlain). */
    private var plainText = false
    private lateinit var plainStyle: PlainTextStyle
    private var pageLoaded = false

    private val pickFile = registerForActivityResult(
        object : androidx.activity.result.contract.ActivityResultContract<Unit, Uri?>() {
            override fun createIntent(context: android.content.Context, input: Unit): Intent {
                return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    // No EXTRA_MIME_TYPES on purpose: some pickers (Samsung My Files, Google Files) use that list as an allow-list and grey
                    // out files whose MIME is not in it, and .hwpx is often reported as application/octet-stream or a vendor type.
                    // Opening is decided by the file name and content, so every file is offered.
                    // Write access too, so a picked file can be renamed or deleted from the Recent list.
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                }
            }

            override fun parseResult(resultCode: Int, intent: Intent?): Uri? {
                if (resultCode != Activity.RESULT_OK) return null
                return intent?.data
            }
        },
    ) { uri: Uri? ->
        if (uri != null) openUri(uri, persistGrant = true)
    }

    /** Light (cream) is the default look. The system dark mode is followed only when the user turns that on. */
    override fun attachBaseContext(base: Context) {
        val follow = base.getSharedPreferences("app_theme", Context.MODE_PRIVATE).getBoolean("follow_dark", false)
        if (follow) { super.attachBaseContext(base); return }
        val cfg = android.content.res.Configuration(base.resources.configuration)
        cfg.uiMode = (cfg.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or android.content.res.Configuration.UI_MODE_NIGHT_NO
        super.attachBaseContext(base.createConfigurationContext(cfg))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        recent = RecentFilesStore(this)
        setContentView(R.layout.activity_main)

        toolbar = findViewById(R.id.toolbar)
        webView = findViewById(R.id.web_view)
        editor = findViewById(R.id.text_editor)
        editor.typeface = android.graphics.Typeface.MONOSPACE
        pdfWeb = findViewById(R.id.pdf_web)
        pdf = PdfViewer(this, pdfWeb).also { it.setup() }
        hwpWeb = findViewById(R.id.hwp_web)
        hwp = HwpViewer(this, hwpWeb).also {
            it.dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            it.setup()
        }
        // Once the first screen is up and the main thread is idle, load the PDF viewer page so the first PDF opens fast.
        android.os.Looper.myQueue().addIdleHandler { pdf.warmup(); false }
        slidesWeb = findViewById(R.id.slides_web)
        slides = SlidesViewer(this, slidesWeb).also {
            it.dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            it.setup()
        }
        emptyState = findViewById(R.id.empty_state)
        recentList = findViewById(R.id.recent_list)

        toolbar.title = getString(R.string.app_name)
        toolbar.inflateMenu(R.menu.main_menu)
        plainStyle = PlainTextStyle(this)
        findViewById<android.widget.EditText>(R.id.filter_input).addTextChangedListener(object : android.text.TextWatcher {
            override fun afterTextChanged(e: android.text.Editable?) { renderEmptyState() }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        toolbar.setOnMenuItemClickListener(::onMenu)
        val settingsFab = findViewById<View>(R.id.fab_settings)
        settingsFab.setOnClickListener { showSettingsSheet() }
        findViewById<View>(R.id.fab_rotate).setOnClickListener { toggleOrientation() }
        attachDrag(settingsFab, settingsFab, "g", true)
        attachDrag(findViewById(R.id.fab_rotate), findViewById(R.id.fab_rotate), "r", false)
        toolbar.post { toolbar.findViewById<View>(R.id.action_settings)?.let { attachDrag(it, settingsFab, "g", true) }; applyChrome() }
        slides.onFullscreenChanged = { applyChrome() }
        val markFab = findViewById<android.widget.ImageView>(R.id.fab_bookmark)
        markFab.setOnClickListener { pdf.toggleBookmark() }
        markFab.setOnLongClickListener { pdf.showBookmarks(); true }
        pdf.onMark = { on -> markFab.setImageResource(if (on) R.drawable.ic_bookmark_fill else R.drawable.ic_bookmark) }
        applyBars(null)
        findViewById<View>(R.id.open_button).setOnClickListener { pickFile.launch(Unit) }

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = false
            loadWithOverviewMode = false
        }
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoaded = true
                pendingMarkdown?.let {
                    inject(it)
                    pendingMarkdown = null
                }
            }
        }
        webView.loadUrl("file:///android_asset/render.html")

        renderEmptyState()
        intent?.data?.let { openUri(it, persistGrant = false) }
    }

    /** Back leaves full screen first; a second Back goes on as usual. */
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (::slides.isInitialized && slides.fullscreen) { slides.exitFullscreen(); return }
        // From a document, Back goes to the Recent list; from the list it leaves the app.
        if (editing) { finishEditing(); return }
        if (docKind != "home") { showHome(); return }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun onPause() {
        super.onPause()
        if (pdfWeb.visibility == View.VISIBLE) pdf.flush()
        if (hwpWeb.visibility == View.VISIBLE) hwp.flush()
    }

    private fun onMenu(item: android.view.MenuItem): Boolean {
        return when (item.itemId) {
            R.id.action_settings -> { showSettingsSheet(); true }
            R.id.action_edit -> { if (editing) finishEditing() else startEditing(); true }
            R.id.action_save -> { saveText(); true }
            R.id.action_search -> {
                val f = findViewById<android.widget.EditText>(R.id.filter_input)
                if (f.visibility == View.VISIBLE) { f.setText(""); f.visibility = View.GONE }
                else {
                    f.visibility = View.VISIBLE; f.requestFocus()
                    (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).showSoftInput(f, 0)
                }
                true
            }
            else -> false
        }
    }

    // -----------------------------------------------------------------
    // Floating buttons (settings, rotate, bookmark) and the settings sheet
    // -----------------------------------------------------------------

    private var docKind = "home"
    private var barFg = 0 // current top-bar icon color, set by applyBars
    private var currentIsTxt = false
    private var currentText = ""
    /** The open text document: where Save writes, and its name for the permission prompt. */
    private var currentUri: Uri? = null
    private var currentName = ""
    private lateinit var editor: android.widget.EditText
    /** True while the Markdown / plain-text page is swapped for the editor. */
    private var editing = false
    private val editorDirty get() = editing && editor.text.toString() != currentText
    private val chrome by lazy { getSharedPreferences("chrome", MODE_PRIVATE) }
    private val dp by lazy { resources.displayMetrics.density }
    private val buttonsHidden get() = chrome.getBoolean("hidden", false)
    private val gearDocked get() = chrome.getBoolean("docked", false)

    private fun setKind(kind: String) { docKind = kind; applyChrome() }

    /** Closes the open document and shows the Recent list. */
    /** Leaving a Hangul document with edits that are not in the copy asks first; nothing is lost without a question. */
    private fun confirmLeaveHwp(then: () -> Unit) {
        if (hwp.autoSave) {
            hwp.saveNow { ok -> if (ok) then() else android.widget.Toast.makeText(this, "Could not save the copy. Stayed on the document.", android.widget.Toast.LENGTH_LONG).show() }
            return
        }
        android.app.AlertDialog.Builder(this)
            .setTitle("Save a copy before leaving?")
            .setMessage("Your changes are not in the original file. They can be saved as a copy (-qd) in Download/Quilldown.")
            .setPositiveButton("Save copy") { _, _ -> hwp.saveNow { ok -> if (ok) then() } }
            .setNegativeButton("Discard") { _, _ -> then() }
            .setNeutralButton("Cancel", null)
            .show()
    }

    private fun showHome() {
        if (docKind == "hwp" && hwp.dirty) { confirmLeaveHwp { goHome() }; return }
        if (editorDirty) { confirmLeaveText { goHome() }; return }
        goHome()
    }

    private fun goHome() {
        stopEditing()
        if (slides.fullscreen) slides.exitFullscreen()
        if (pdfWeb.visibility == View.VISIBLE) pdf.flush()
        webView.visibility = View.GONE
        pdfWeb.visibility = View.GONE
        slidesWeb.visibility = View.GONE
        hwpWeb.visibility = View.GONE
        slides.release()
        requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        emptyState.visibility = View.VISIBLE
        toolbar.title = getString(R.string.app_name)
        toolbar.subtitle = null
        renderEmptyState()
    }

    /**
     * Where each button lives. Home: settings sits in the top bar. Documents: settings, rotate and (PDF) bookmark float at
     * the lower right. "Hide floating buttons" moves settings into the top bar and removes the others; dragging the
     * settings button into the top bar docks only the settings button. Slides in full screen show none of them.
     */
    private fun applyChrome() {
        if (!::toolbar.isInitialized) return
        val open = docKind != "home"
        val fs = docKind == "slides" && slides.fullscreen
        // A back arrow on documents returns to the Recent list.
        toolbar.navigationIcon = if (open) getDrawable(R.drawable.ic_arrow_left)?.mutate() else null
        if (barFg != 0) toolbar.navigationIcon?.setTint(barFg)
        toolbar.setNavigationOnClickListener { showHome() }
        toolbar.menu.findItem(R.id.action_edit)?.apply { isVisible = docKind == "text"; title = if (editing) "Done" else "Edit" }
        toolbar.menu.findItem(R.id.action_save)?.isVisible = docKind == "text" && editing
        val inBar = docKind == "home" || buttonsHidden || gearDocked
        toolbar.menu.findItem(R.id.action_settings)?.isVisible = inBar && !fs
        val gear = findViewById<View>(R.id.fab_settings)
        val rot = findViewById<View>(R.id.fab_rotate)
        val mark = findViewById<View>(R.id.fab_bookmark)
        gear.visibility = if (open && !inBar && !fs && !editing) View.VISIBLE else View.GONE
        rot.visibility = if (open && !buttonsHidden && !fs && !editing) View.VISIBLE else View.GONE
        mark.visibility = if (docKind == "pdf" && !buttonsHidden && !fs) View.VISIBLE else View.GONE
        // Lower-right buttons snap into tidy slots instead of floating freely. See normalizeSlots().
        val gFloating = gear.visibility == View.VISIBLE
        val rShown = rot.visibility == View.VISIBLE
        val (gs, rs) = effectiveSlots(gFloating, rShown, chrome.getString("gslot", "C")!!, chrome.getString("rslot", "L")!!, ' ')
        placeFab(gear, gs, "g")
        placeFab(rot, rs, "r")
        val rows = (if (listOf(gs, rs).any { it == "C" || it == "L" }) 1 else 0) + (if (listOf(gs, rs).any { it == "U" }) 1 else 0)
        // bookmark sits above whatever occupies the right-hand column
        animateTo(mark, 0f, -(rows * 52 * dp).coerceAtLeast(0f) + 0f)
        // the slides page keeps its own buttons clear of the native ones
        slides.setBottomInset(16 + 52 * rows)
        // The toolbar rebuilds its button views when items appear or disappear, so the drag handler is attached again each time.
        toolbar.post { toolbar.findViewById<View>(R.id.action_settings)?.let { attachDrag(it, gear, "g", true) } }
    }

    /** Swaps landscape and portrait whatever the system auto-rotate setting is. */
    private fun toggleOrientation() {
        val land = findViewById<View>(R.id.root).let { it.width > it.height }
        requestedOrientation = if (land) android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT else android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
    }

    /** Slot offsets from the corner (C), in dp: L is left of the corner, U is above it. */
    private fun slotOffset(slot: String): Pair<Float, Float> = when (slot) {
        "L" -> -52f * dp to 0f
        "U" -> 0f to -52f * dp
        else -> 0f to 0f
    }

    private fun animateTo(v: View, tx: Float, ty: Float) {
        if (v.visibility != View.VISIBLE || v.width == 0) { v.translationX = tx; v.translationY = ty; return }
        v.animate().translationX(tx).translationY(ty).setDuration(160).start()
    }

    private fun placeFab(v: View, slot: String?, key: String) {
        when (slot) {
            null -> {}
            "F" -> animateTo(v, chrome.getFloat(key + "x", 0f), chrome.getFloat(key + "y", 0f))
            else -> { val (x, y) = slotOffset(slot); animateTo(v, x, y) }
        }
    }

    /**
     * Where the two buttons end up. S is settings, R is rotate; each is in a slot (C corner, L left of the corner, U above
     * the corner) or F (free, dropped outside the lower-right area). [moved] is who was just dropped ('S', 'R' or ' ').
     * - If one is up (U) the other goes to the corner.
     * - If both are in the bottom row, settings is on the right (corner) and rotate on its left.
     * - If one is free (or settings is in the top bar), the other sits in the corner.
     */
    private fun normalizeSlots(s: String, r: String, moved: Char): Pair<String, String> {
        if (s == "F" && r == "F") return s to r
        if (s == "F") return s to "C"
        if (r == "F") return "C" to r
        if (s == "U" && r == "U") return if (moved == 'R') "C" to "U" else "U" to "C"
        if (s == "U") return "U" to "C"
        if (r == "U") return "C" to "U"
        return "C" to "L"
    }

    /** [gFloating] false means settings is in the top bar, so only rotate is down here. */
    private fun effectiveSlots(gFloating: Boolean, rShown: Boolean, s: String, r: String, moved: Char): Pair<String?, String?> {
        if (!gFloating && !rShown) return null to null
        if (!gFloating) return null to (if (r == "F") "F" else "C")
        if (!rShown) return (if (s == "F") "F" else "C") to null
        val n = normalizeSlots(s, r, moved)
        return n.first to n.second
    }

    /**
     * Long-press a floating button, then drag it. [target] is the floating view that moves (for the settings button in the
     * top bar it is the floating one, which appears under the finger). The position is saved under [key]x / [key]y.
     * With [dockable], dropping on the top bar docks the button there instead of leaving it floating.
     */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun attachDrag(v: View, target: View, key: String, dockable: Boolean) {
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        var dragging = false
        var downX = 0f; var downY = 0f
        val longPress = Runnable {
            dragging = true
            v.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
            target.visibility = View.VISIBLE
        }
        fun moveTo(rawX: Float, rawY: Float) {
            val parent = target.parent as View
            val loc = IntArray(2); parent.getLocationOnScreen(loc)
            // Where the view sits with no translation (its layout position), so the offset is right wherever the stack puts it.
            val cx = loc[0] + target.left + target.width / 2f
            val cy = loc[1] + target.top + target.height / 2f
            target.translationX = (rawX - cx).coerceIn(-target.left.toFloat(), (parent.width - target.right).toFloat())
            target.translationY = (rawY - cy).coerceIn(-target.top.toFloat(), (parent.height - target.bottom).toFloat())
        }
        v.tooltipText = null
        if (v.id == R.id.action_settings) v.setOnLongClickListener { true }
        v.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX; downY = e.rawY; dragging = false
                    handler.postDelayed(longPress, android.view.ViewConfiguration.getLongPressTimeout().toLong())
                    false
                }
                android.view.MotionEvent.ACTION_MOVE -> {
                    if (!dragging && Math.hypot((e.rawX - downX).toDouble(), (e.rawY - downY).toDouble()) > 12 * dp) handler.removeCallbacks(longPress)
                    if (dragging) { moveTo(e.rawX, e.rawY); true } else false
                }
                android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
                    handler.removeCallbacks(longPress)
                    if (dragging) {
                        dragging = false
                        val parent = target.parent as View
                        val cx = target.left + target.width / 2f + target.translationX
                        val cy = target.top + target.height / 2f + target.translationY
                        val relX = (parent.width - cx) / dp   // distance of the button's centre from the right / bottom edge
                        val relY = (parent.height - cy) / dp
                        val edit = chrome.edit()
                        val tl = IntArray(2); toolbar.getLocationOnScreen(tl)
                        val onBar = dockable && e.rawY < tl[1] + toolbar.height
                        val mine = if (key == "g") "gslot" else "rslot"
                        val other = if (key == "g") "rslot" else "gslot"
                        if (onBar) {
                            edit.putBoolean("docked", true)
                        } else {
                            if (dockable) edit.putBoolean("docked", false)
                            // Dropping a settings button outside the bar also shows the buttons again if they were hidden.
                            if (dockable) edit.putBoolean("hidden", false)
                            val inArea = relX <= 190 && relY <= 200
                            val slot = if (inArea) listOf("C" to (36f to 36f), "L" to (88f to 36f), "U" to (36f to 88f))
                                .minByOrNull { (_, p) -> Math.hypot((relX - p.first).toDouble(), (relY - p.second).toDouble()) }!!.first else "F"
                            var sSlot = chrome.getString("gslot", "C")!!; var rSlot = chrome.getString("rslot", "L")!!
                            if (key == "g") sSlot = slot else rSlot = slot
                            val (ns, nr) = normalizeSlots(sSlot, rSlot, if (key == "g") 'S' else 'R')
                            edit.putString("gslot", ns).putString("rslot", nr)
                            edit.putFloat(key + "x", target.translationX).putFloat(key + "y", target.translationY)
                        }
                        edit.apply()
                        applyChrome()
                        true
                    } else false
                }
                else -> false
            }
        }
    }

    /** One sheet with only settings. What it lists depends on the open document. */
    private fun showSettingsSheet() {
        val dlg = android.app.Dialog(this, R.style.QDDialog)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.bg_sheet)
            setPadding(0, (8 * dp).toInt(), 0, (12 * dp).toInt())
        }
        fun row(title: String, checked: Boolean? = null, action: () -> Unit) {
            val r = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = android.view.Gravity.CENTER_VERTICAL
                setPadding((22 * dp).toInt(), 0, (22 * dp).toInt(), 0)
                minimumHeight = (50 * dp).toInt()
                setBackgroundResource(android.R.drawable.list_selector_background)
                setOnClickListener { dlg.dismiss(); action() }
            }
            r.addView(TextView(this).apply { text = title; textSize = 15f; setTextColor(getColor(R.color.qd_text)) }, LinearLayout.LayoutParams(0, -2, 1f))
            if (checked != null) r.addView(TextView(this).apply {
                text = if (checked) "On" else "Off"; textSize = 13f
                setTextColor(getColor(if (checked) R.color.qd_accent else R.color.qd_text2))
            })
            root.addView(r)
        }
        fun group(title: String) = root.addView(TextView(this).apply {
            text = title; textSize = 11f; letterSpacing = 0.08f; setTypeface(typeface, android.graphics.Typeface.BOLD)
            setTextColor(getColor(R.color.qd_text2)); setPadding((22 * dp).toInt(), (12 * dp).toInt(), (22 * dp).toInt(), (4 * dp).toInt())
        })
        val follow = getSharedPreferences("app_theme", MODE_PRIVATE)
        group("APPEARANCE")
        row("Match system dark mode", follow.getBoolean("follow_dark", false)) {
            follow.edit().putBoolean("follow_dark", !follow.getBoolean("follow_dark", false)).apply(); recreate()
        }
        if (docKind == "text" && currentIsTxt) {
            val prefs = getSharedPreferences("app_theme", MODE_PRIVATE)
            row("Format .txt files as Markdown", prefs.getBoolean("txt_markdown", false)) {
                prefs.edit().putBoolean("txt_markdown", !prefs.getBoolean("txt_markdown", false)).apply()
                plainText = currentIsTxt && !prefs.getBoolean("txt_markdown", false)
                if (pageLoaded) inject(currentText)
                applyBars(plainStyle.pageBackground())
            }
        }
        if (docKind == "text") row("Text and background settings") {
            plainStyle.showDialog(this) {
                if (pageLoaded) webView.evaluateJavascript("setPlainStyle(${plainStyle.json()});", null)
                applyBars(plainStyle.pageBackground())
            }
        }
        if (docKind == "slides") {
            group("SLIDES")
            val label = mapOf("v" to "Up / down", "h" to "Left / right", "b" to "Both")
            row("Swipe to change slide: " + label[slides.swipe]) {
                slides.swipe = when (slides.swipe) { "v" -> "h"; "h" -> "b"; else -> "v" }
                android.widget.Toast.makeText(this, "Swipe: " + label[slides.swipe], android.widget.Toast.LENGTH_SHORT).show()
            }
        }
        if (docKind == "pdf") {
            group("PDF")
            row("Auto-save copy (-qd)", pdf.autoSave) { pdf.autoSave = !pdf.autoSave }
            row("Save copy with markup now") { pdf.saveNow() }
            row("Share PDF") { pdf.shareOriginal() }
            row("Share with markup") { pdf.shareWithMarkup() }
        }
        if (docKind == "hwp") {
            group("HANGUL")
            row("Auto-save copy (-qd)", hwp.autoSave) { hwp.autoSave = !hwp.autoSave }
            row("Save copy now") { hwp.saveNow { } }
        }
        if (docKind != "home") {
            group("BUTTONS")
            row("Rotate screen") { toggleOrientation() }
            row(getString(if (gearDocked) R.string.settings_float else R.string.settings_in_bar)) {
                chrome.edit().putBoolean("docked", !gearDocked).putString("gslot", "C").apply(); applyChrome()
            }
            row("Reset button positions") {
                chrome.edit().putString("gslot", "C").putString("rslot", "L").putBoolean("docked", false).apply(); applyChrome()
            }
            row(getString(if (buttonsHidden) R.string.show_buttons else R.string.hide_buttons)) {
                chrome.edit().putBoolean("hidden", !buttonsHidden).apply(); applyChrome()
            }
        }
        dlg.setContentView(root)
        dlg.window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            setGravity(android.view.Gravity.BOTTOM)
            setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        dlg.show()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.data?.let { openUri(it, persistGrant = false) }
    }

    // -----------------------------------------------------------------
    // File handling
    // -----------------------------------------------------------------

    /** A PDF whose name has no ".pdf" ending still starts with "%PDF-". */
    private fun hasPdfHeader(uri: Uri): Boolean = runCatching {
        contentResolver.openInputStream(uri)?.use { i ->
            val b = ByteArray(5); (i.read(b) == 5) && String(b, Charsets.ISO_8859_1) == "%PDF-"
        }
    }.getOrNull() == true

    /**
     * Makes the system bars and the toolbar follow the page behind them. [pageBg] is the reading background of a text
     * file with a custom theme; null means the app theme. Without this a dark page under a light bar looks broken.
     */
    private fun applyBars(pageBg: Int?) {
        val bg = pageBg ?: getColor(R.color.qd_bg)
        val dark = pageBg?.let { androidx_luma(it) < 0.5 }
            ?: ((resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES)
        val fg = if (pageBg != null) (if (dark) 0xFFF2F2F3.toInt() else 0xFF1C1C1E.toInt()) else getColor(R.color.qd_text)
        val fg2 = if (pageBg != null) (if (dark) 0xFFA2A2AB.toInt() else 0xFF6A6A71.toInt()) else getColor(R.color.qd_text2)
        findViewById<View>(R.id.root).setBackgroundColor(bg)
        toolbar.setBackgroundColor(bg)
        toolbar.setTitleTextColor(fg)
        toolbar.setSubtitleTextColor(fg2)
        barFg = fg
        toolbar.navigationIcon?.mutate()?.setTint(fg)
        toolbar.overflowIcon?.mutate()?.setTint(fg2)
        for (i in 0 until toolbar.menu.size()) toolbar.menu.getItem(i).icon?.mutate()?.setTint(fg2)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (dark) 0 else mask, mask)
        } else {
            @Suppress("DEPRECATION")
            var f = window.decorView.systemUiVisibility
            val light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or (if (android.os.Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
            f = if (dark) f and light.inv() else f or light
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = f
        }
    }

    private fun androidx_luma(c: Int) = (0.2126 * android.graphics.Color.red(c) + 0.7152 * android.graphics.Color.green(c) + 0.0722 * android.graphics.Color.blue(c)) / 255.0

    private fun readable(uri: Uri) =
        runCatching { contentResolver.openInputStream(uri)?.use { true } }.getOrNull() == true

    /**
     * Opens [uri]. If the original can no longer be read (the grant was only temporary and is gone), falls back to the
     * private copy made when the file was last opened. Only when neither works is the recent entry dropped.
     */
    private fun openUri(uri: Uri, persistGrant: Boolean) {
        if (docKind == "hwp" && hwp.dirty) { confirmLeaveHwp { openUriNow(uri, persistGrant) }; return }
        if (editorDirty) { confirmLeaveText { openUriNow(uri, persistGrant) }; return }
        openUriNow(uri, persistGrant)
    }

    private fun openUriNow(uri: Uri, persistGrant: Boolean) {
        stopEditing()
        // A grant from the picker is persistable. A VIEW intent sometimes offers one too; take it when it does.
        runCatching { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
            .recoverCatching { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        val entryName = recent.load().firstOrNull { it.uri == uri }?.name
        val cached = recent.cacheFile(uri)
        val src = when {
            readable(uri) -> uri
            cached.exists() -> Uri.fromFile(cached)
            else -> null
        }
        if (src == null) {
            android.widget.Toast.makeText(this, "Cannot open this file any more. Open it again with Open File.", android.widget.Toast.LENGTH_LONG).show()
            recent.remove(uri)
            renderEmptyState()
            return
        }
        val fromCopy = src != uri
        val (qName, qSize) = if (fromCopy) (entryName ?: uri.lastPathSegment.orEmpty()) to cached.length() else queryNameAndSize(uri)
        val type = if (fromCopy) null else contentResolver.getType(uri)
        if (qName.lowercase().endsWith(".pdf") || type == "application/pdf" || hasPdfHeader(src)) {
            openPdf(uri, src, qName, qSize)
            return
        }
        if (qName.lowercase().endsWith(".pptx") || type == "application/vnd.openxmlformats-officedocument.presentationml.presentation") {
            openSlides(uri, src, qName, qSize)
            return
        }
        if (qName.lowercase().endsWith(".hwp") || qName.lowercase().endsWith(".hwpx") ||
            type in setOf("application/x-hwp", "application/haansofthwp", "application/vnd.hancom.hwp", "application/hwp+zip", "application/x-hwpx")) {
            openHwp(uri, src, qName, qSize)
            return
        }
        if (qName.lowercase().endsWith(".ppt") || type == "application/vnd.ms-powerpoint") {
            android.widget.Toast.makeText(this, "Old .ppt files are not supported. Save the deck as .pptx and open that.", android.widget.Toast.LENGTH_LONG).show()
            return
        }
        if (slides.fullscreen) slides.exitFullscreen()
        slidesWeb.visibility = View.GONE
        hwpWeb.visibility = View.GONE
        pdfWeb.visibility = View.GONE
        toolbar.subtitle = null
        val text = runCatching {
            contentResolver.openInputStream(src)?.bufferedReader()?.use { it.readText() }
        }.getOrNull()
        if (text == null) {
            android.widget.Toast.makeText(this, "Could not read this file.", android.widget.Toast.LENGTH_LONG).show()
            renderEmptyState()
            return
        }

        // Only a ".txt" file is shown as plain text, and the settings can turn that off. Anything else (including a file
        // shared without an extension, or with the generic text/plain type) is rendered as Markdown, which looks like
        // ordinary paragraphs when the text has no markup.
        currentIsTxt = qName.lowercase().endsWith(".txt")
        plainText = currentIsTxt && !getSharedPreferences("app_theme", MODE_PRIVATE).getBoolean("txt_markdown", false)
        currentText = text
        currentUri = uri
        currentName = qName
        recent.add(uri, qName, qSize, makePreview(text))
        if (!fromCopy && text.length <= RecentFilesStore.MAX_COPY_BYTES) runCatching { cached.writeText(text) }
        toolbar.title = qName
        applyBars(plainStyle.pageBackground())
        setKind("text")

        emptyState.visibility = View.GONE
        toolbar.menu.findItem(R.id.action_search)?.isVisible = false
        webView.visibility = View.VISIBLE
        if (pageLoaded) inject(text) else pendingMarkdown = text
    }

    private fun openPdf(uri: Uri, src: Uri, name: String, size: Long) {
        var recordedPages = 0
        pdf.onPage = { _, total ->
            // Page count becomes the row description in Recent (once per open).
            if (total > 0 && total != recordedPages) {
                recordedPages = total
                recent.add(uri, name, size, if (total == 1) "1 page" else "$total pages")
            }
        }
        pdf.open(src, name, key = uri.toString()) { err ->
            if (err != null) {
                android.widget.Toast.makeText(this, err, android.widget.Toast.LENGTH_LONG).show()
                renderEmptyState()
                return@open
            }
            recent.add(uri, name, size, "PDF")
            if (src == uri) pdf.copyOpenTo(recent.cacheFile(uri))
            toolbar.title = name
            applyBars(null)
            setKind("pdf")
            emptyState.visibility = View.GONE
        toolbar.menu.findItem(R.id.action_search)?.isVisible = false
            webView.visibility = View.GONE
            hwpWeb.visibility = View.GONE
            pdfWeb.visibility = View.VISIBLE
        }
    }

    private fun openHwp(uri: Uri, src: Uri, name: String, size: Long) {
        hwp.open(src, uri.toString(), name) { err ->
            if (err != null) {
                android.widget.Toast.makeText(this, err, android.widget.Toast.LENGTH_LONG).show()
                renderEmptyState()
                return@open
            }
            recent.add(uri, name, size, "HWP")
            if (src == uri) hwp.copyOpenTo(recent.cacheFile(uri))
            toolbar.title = name
            toolbar.subtitle = null
            applyBars(null)
            setKind("hwp")
            emptyState.visibility = View.GONE
            toolbar.menu.findItem(R.id.action_search)?.isVisible = false
            webView.visibility = View.GONE
            pdfWeb.visibility = View.GONE
            slidesWeb.visibility = View.GONE
            hwpWeb.visibility = View.VISIBLE
        }
    }

    private fun openSlides(uri: Uri, src: Uri, name: String, size: Long) {
        slides.open(src, uri.toString()) { err ->
            if (err != null) {
                android.widget.Toast.makeText(this, err, android.widget.Toast.LENGTH_LONG).show()
                renderEmptyState()
                return@open
            }
            recent.add(uri, name, size, "Slides")
            if (src == uri) slides.copyOpenTo(recent.cacheFile(uri))
            toolbar.title = name
            toolbar.subtitle = null
            applyBars(null)
            setKind("slides")
            emptyState.visibility = View.GONE
            toolbar.menu.findItem(R.id.action_search)?.isVisible = false
            webView.visibility = View.GONE
            pdfWeb.visibility = View.GONE
            hwpWeb.visibility = View.GONE
            slidesWeb.visibility = View.VISIBLE
        }
    }


    private fun queryNameAndSize(uri: Uri): Pair<String, Long> {
        val cols = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        contentResolver.query(uri, cols, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                val n = if (nameIdx >= 0) c.getString(nameIdx) else null
                val s = if (sizeIdx >= 0) c.getLong(sizeIdx) else -1L
                if (!n.isNullOrEmpty()) return n to s
            }
        }
        val fallback = uri.lastPathSegment?.substringAfterLast('/')?.ifEmpty { null }
            ?: uri.toString()
        return fallback to -1L
    }

    private fun makePreview(markdown: String): String {
        // Strip common markdown punctuation so the snippet reads like a
        // summary rather than raw source — similar to Samsung's auto-summary.
        val cleaned = markdown
            .replace(Regex("^#{1,6}\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("\\*\\*|\\*|~~|`"), "")
            .replace(Regex("\\[([^\\]]+)\\]\\([^)]+\\)"), "$1")
            .replace(Regex("^[-*+]\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("^>\\s*", RegexOption.MULTILINE), "")
            .replace(Regex("\\s+"), " ")
            .trim()
        return cleaned.take(200)
    }

    // -----------------------------------------------------------------
    // Editing Markdown and plain text. Save writes the original file in place, as on macOS.
    // -----------------------------------------------------------------

    private fun startEditing() {
        if (docKind != "text") return
        editing = true
        val bg = plainStyle.pageBackground()
        editor.setTextColor(if (barFg != 0) barFg else getColor(R.color.qd_text))
        if (bg != null) editor.setBackgroundColor(bg) else editor.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        editor.setText(currentText)
        webView.visibility = View.GONE
        editor.visibility = View.VISIBLE
        editor.requestFocus()
        editor.setSelection(0)
        (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).showSoftInput(editor, 0)
        applyChrome()
    }

    /** Leaves the editor and shows the page again. Unsaved changes ask first. */
    private fun finishEditing() {
        if (editorDirty) { confirmLeaveText { stopEditing(); webView.visibility = View.VISIBLE; inject(currentText) }; return }
        stopEditing()
        webView.visibility = View.VISIBLE
        inject(currentText)
    }

    /** Hides the editor without asking; callers have already dealt with unsaved text. */
    private fun stopEditing() {
        if (!::editor.isInitialized || !editing) return
        editing = false
        (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).hideSoftInputFromWindow(editor.windowToken, 0)
        editor.visibility = View.GONE
        applyChrome()
    }

    private fun confirmLeaveText(then: () -> Unit) {
        android.app.AlertDialog.Builder(this)
            .setTitle("Save changes?")
            .setMessage("\"$currentName\" has changes that are not saved.")
            .setPositiveButton("Save") { _, _ -> saveText(then) }
            .setNegativeButton("Discard") { _, _ -> then() }
            .setNeutralButton("Cancel", null)
            .show()
    }

    private var afterSave: (() -> Unit)? = null

    private fun saveText(then: (() -> Unit)? = null) {
        val uri = currentUri ?: return
        afterSave = then
        writeText(uri, editor.text.toString(), canAsk = true)
    }

    private fun writeText(uri: Uri, text: String, canAsk: Boolean) {
        when (val r = FileActions.writeText(this, uri, text)) {
            is FileActions.Outcome.Done -> {
                currentText = text
                val cached = recent.cacheFile(uri)
                if (text.length <= RecentFilesStore.MAX_COPY_BYTES) runCatching { cached.writeText(text) }
                recent.add(uri, currentName, text.toByteArray(Charsets.UTF_8).size.toLong(), makePreview(text))
                toast("Saved")
                afterSave?.also { afterSave = null }?.invoke()
            }
            FileActions.Outcome.Denied -> {
                if (!canAsk) { afterSave = null; toast("Android did not allow saving this file.", long = true); return }
                val entry = recent.load().firstOrNull { it.uri == uri }
                    ?: RecentFilesStore.Entry(uri, currentName, System.currentTimeMillis(), 0, "")
                android.app.AlertDialog.Builder(this)
                    .setTitle("Allow Quilldown to save this file?")
                    .setMessage("Android needs your permission to change \"$currentName\". Pick the same file in the next screen.")
                    .setPositiveButton("Allow") { _, _ ->
                        // Size 0: the check against the picked file compares names only (the saved text may change the size later).
                        pending = Pending(entry.copy(size = 0), "save", null, text)
                        regrantLauncher.launch(uri)
                    }
                    .setNegativeButton("Cancel") { _, _ -> afterSave = null }
                    .show()
            }
            is FileActions.Outcome.Failed -> { afterSave = null; toast("Could not save: ${r.reason}", long = true) }
        }
    }

    private fun inject(markdown: String) {
        // JSONObject.quote gives us bullet-proof JS string escaping — mirrors
        // the JSONEncoder approach used on the macOS side.
        val md = JSONObject.quote(markdown)
        val base = JSONObject.quote("")
        webView.evaluateJavascript("setPlainStyle(${plainStyle.json()}); render($md, $base, $plainText);", null)
    }

    // -----------------------------------------------------------------
    // Empty state UI (welcome + recent files list)
    // -----------------------------------------------------------------

    private fun renderEmptyState() {
        toolbar.menu.findItem(R.id.action_search)?.isVisible = true
        applyBars(null)
        setKind("home")
        slidesWeb.visibility = View.GONE
        hwpWeb.visibility = View.GONE
        slides.release()
        val q = findViewById<android.widget.EditText>(R.id.filter_input).text.toString().trim().lowercase()
        val entries = recent.load().filter { q.isEmpty() || it.name.lowercase().contains(q) }
        recentList.removeAllViews()
        val lead = findViewById<TextView>(R.id.empty_lead)
        lead.visibility = if (entries.isEmpty()) View.VISIBLE else View.GONE
        if (entries.isEmpty()) return
        val inflater = LayoutInflater.from(this)
        fun dayStart(t: Long) = java.util.Calendar.getInstance().apply {
            timeInMillis = t; set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0)
            set(java.util.Calendar.SECOND, 0); set(java.util.Calendar.MILLISECOND, 0)
        }.timeInMillis
        val today = dayStart(System.currentTimeMillis())
        val day = 24L * 60 * 60 * 1000
        fun group(at: Long) = when {
            at >= today -> "TODAY"
            at >= today - day -> "YESTERDAY"
            else -> "EARLIER"
        }
        var lastGroup = ""
        entries.forEach { entry ->
            val g = group(entry.openedAt)
            if (g != lastGroup) {
                lastGroup = g
                (inflater.inflate(R.layout.item_section, recentList, false) as TextView).also { it.text = g; recentList.addView(it) }
            }
            val row = inflater.inflate(R.layout.item_recent, recentList, false)
            row.findViewById<TextView>(R.id.item_name).text = entry.name
            val icon = row.findViewById<android.widget.ImageView>(R.id.item_icon)
            val lower = entry.name.lowercase()
            val color = when {
                entry.preview == "PDF" || entry.preview.endsWith(" pages") || entry.preview == "1 page" || lower.endsWith(".pdf") -> R.color.qd_pdf
                lower.endsWith(".pptx") || lower.endsWith(".ppt") || entry.preview == "Slides" -> R.color.qd_slides
                lower.endsWith(".hwp") || lower.endsWith(".hwpx") || entry.preview == "HWP" -> R.color.qd_hwp
                lower.endsWith(".txt") -> R.color.qd_txt
                else -> R.color.qd_accent
            }
            icon.setImageResource(if (lower.endsWith(".txt")) R.drawable.ic_file else R.drawable.ic_file_text)
            icon.imageTintList = android.content.res.ColorStateList.valueOf(getColor(color))
            row.findViewById<TextView>(R.id.item_meta).text = if (entry.size > 0) humanSize(entry.size) else ""
            row.setOnClickListener { openUri(entry.uri, persistGrant = false) }
            row.setOnLongClickListener {
                it.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
                showEntryActions(entry)
                true
            }
            recentList.addView(row)
        }
    }

    // ---------------------------------------------------------------- Recent list: long press -> share / rename / delete

    private fun showEntryActions(entry: RecentFilesStore.Entry) {
        val dlg = android.app.Dialog(this, R.style.QDDialog)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.bg_sheet)
            setPadding(0, (8 * dp).toInt(), 0, (12 * dp).toInt())
        }
        root.addView(TextView(this).apply {
            text = entry.name; textSize = 13f; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
            setTextColor(getColor(R.color.qd_text2)); setPadding((22 * dp).toInt(), (12 * dp).toInt(), (22 * dp).toInt(), (6 * dp).toInt())
        })
        fun row(title: String, color: Int = R.color.qd_text, action: () -> Unit) = root.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding((22 * dp).toInt(), 0, (22 * dp).toInt(), 0)
            minimumHeight = (50 * dp).toInt()
            setBackgroundResource(android.R.drawable.list_selector_background)
            setOnClickListener { dlg.dismiss(); action() }
            addView(TextView(context).apply { text = title; textSize = 15f; setTextColor(getColor(color)) })
        })
        row("Share") { shareEntry(entry) }
        row("Rename") { renameEntry(entry) }
        row("Delete", R.color.qd_pdf) { deleteEntry(entry) }
        dlg.setContentView(root)
        dlg.window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            setGravity(android.view.Gravity.BOTTOM)
            setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        dlg.show()
    }

    private fun toast(t: String, long: Boolean = false) =
        android.widget.Toast.makeText(this, t, if (long) android.widget.Toast.LENGTH_LONG else android.widget.Toast.LENGTH_SHORT).show()

    private fun shareEntry(entry: RecentFilesStore.Entry) {
        val ok = runCatching { FileActions.share(this, entry.uri, entry.name, recent.cacheFile(entry.uri)) }.getOrDefault(false)
        if (!ok) toast("Cannot share this file any more. Open it again with Open File.", long = true)
    }

    // A file the app has no write access to can still be renamed or deleted once the user allows it: they pick that same file
    // again and the picker grants write access. (MediaStore's own consent dialog only works for images, audio and video.)
    private data class Pending(val entry: RecentFilesStore.Entry, val action: String, val newName: String?, val text: String? = null)
    private var pending: Pending? = null

    private val regrantLauncher = registerForActivityResult(
        object : androidx.activity.result.contract.ActivityResultContract<Uri, Uri?>() {
            override fun createIntent(context: android.content.Context, input: Uri) = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE); type = "*/*"
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                runCatching { putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, input) }
            }
            override fun parseResult(resultCode: Int, intent: Intent?): Uri? = if (resultCode == Activity.RESULT_OK) intent?.data else null
        },
    ) { picked ->
        val p = pending; pending = null
        if (picked == null || p == null) return@registerForActivityResult
        // Only the very same file may be changed: the name and, when both are known, the size must match.
        val (name, size) = queryNameAndSize(picked)
        if (name != p.entry.name || (p.entry.size > 0 && size > 0 && size != p.entry.size)) {
            toast("That is not the same file. Nothing was changed.", long = true); return@registerForActivityResult
        }
        runCatching { contentResolver.takePersistableUriPermission(picked, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        if (picked != p.entry.uri) recent.replace(p.entry.uri, picked, p.entry.name)
        val e = p.entry.copy(uri = picked)
        when (p.action) {
            "delete" -> doDelete(e, canAsk = false)
            "save" -> { if (currentUri == p.entry.uri) currentUri = picked; writeText(picked, p.text ?: return@registerForActivityResult, canAsk = false) }
            else -> doRename(e, p.newName ?: return@registerForActivityResult, canAsk = false)
        }
    }

    /** Asks the user's permission to change a file the app cannot change yet, then continues with the same action. */
    private fun askAccess(entry: RecentFilesStore.Entry, action: String, newName: String?) {
        val verb = if (action == "delete") "delete" else "rename"
        android.app.AlertDialog.Builder(this)
            .setTitle("Allow Quilldown to $verb this file?")
            .setMessage("Android needs your permission to $verb \"${entry.name}\".")
            .setPositiveButton("Allow") { _, _ ->
                pending = Pending(entry, action, newName)
                toast("Pick the same file to allow the change.", long = true)
                regrantLauncher.launch(entry.uri)
            }
            .setNeutralButton("Remove from list") { _, _ -> recent.remove(entry.uri); renderEmptyState() }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun renameEntry(entry: RecentFilesStore.Entry) {
        val input = android.widget.EditText(this).apply {
            setText(entry.name); setSingleLine(); setTextColor(getColor(R.color.qd_text))
            val dot = entry.name.lastIndexOf('.')
            post { requestFocus(); setSelection(0, if (dot > 0) dot else entry.name.length) }
        }
        val box = android.widget.FrameLayout(this).apply {
            setPadding((22 * dp).toInt(), (8 * dp).toInt(), (22 * dp).toInt(), 0); addView(input)
        }
        android.app.AlertDialog.Builder(this)
            .setTitle("Rename")
            .setView(box)
            .setPositiveButton("Rename") { _, _ ->
                val name = FileActions.cleanName(entry.name, input.text.toString())
                when {
                    name == null -> toast("That name cannot be used.")
                    name == entry.name -> Unit
                    else -> doRename(entry, name, canAsk = true)
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun doRename(entry: RecentFilesStore.Entry, name: String, canAsk: Boolean) {
        when (val r = FileActions.rename(this, entry.uri, name)) {
            is FileActions.Outcome.Done -> { recent.replace(entry.uri, r.uri, name); renderEmptyState(); toast("Renamed") }
            is FileActions.Outcome.Denied ->
                if (canAsk) askAccess(entry, "rename", name) else toast("Android does not let Quilldown rename this file.", long = true)
            is FileActions.Outcome.Failed -> toast("Could not rename: " + r.reason, long = true)
        }
    }

    private fun deleteEntry(entry: RecentFilesStore.Entry) {
        android.app.AlertDialog.Builder(this)
            .setTitle("Delete this file?")
            .setMessage("\"${entry.name}\" will be deleted from your device. This cannot be undone.")
            .setPositiveButton("Delete") { _, _ -> doDelete(entry, canAsk = true) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun doDelete(entry: RecentFilesStore.Entry, canAsk: Boolean) {
        when (val r = FileActions.delete(this, entry.uri)) {
            is FileActions.Outcome.Done -> { recent.remove(entry.uri); renderEmptyState(); toast("Deleted") }
            is FileActions.Outcome.Denied ->
                if (canAsk) askAccess(entry, "delete", null) else askRemoveFromList(entry, "Android still does not let Quilldown delete this file.")
            is FileActions.Outcome.Failed -> askRemoveFromList(entry, "Could not delete the file: " + r.reason)
        }
    }

    /** When the real file cannot be deleted, the entry can still be dropped from the list. The file stays on the device. */
    private fun askRemoveFromList(entry: RecentFilesStore.Entry, why: String) {
        android.app.AlertDialog.Builder(this)
            .setTitle("The file was not deleted")
            .setMessage("$why\n\nRemove it from the Recent list instead? The file stays on your device.")
            .setPositiveButton("Remove from list") { _, _ -> recent.remove(entry.uri); renderEmptyState() }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun humanSize(bytes: Long): String {
        val kb = bytes / 1024.0
        return when {
            bytes < 1024 -> "$bytes B"
            kb < 1024.0 -> String.format(Locale.US, "%.1f KB", kb)
            else -> String.format(Locale.US, "%.2f MB", kb / 1024.0)
        }
    }
}
