package com.quilldown.viewer

import android.app.AlertDialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Spinner
import android.widget.TextView
import org.json.JSONObject

/**
 * Text (.txt) view settings: font, size, line spacing, background. Never applied to Markdown documents.
 * Defaults match the Markdown body (default font, 14px, line height 1.5, system background), so a
 * .txt file looks like a Markdown paragraph until the user changes something here.
 * The values are sent to render.html's setPlainStyle().
 */
class PlainTextStyle(context: Context) {
    private val prefs = context.getSharedPreferences("plain_text_style", Context.MODE_PRIVATE)

    var font: String
        get() = prefs.getString("font", "default")!!
        set(v) = prefs.edit().putString("font", v).apply()
    var size: Int
        get() = prefs.getInt("size", DEFAULT_SIZE)
        set(v) = prefs.edit().putInt("size", v).apply()
    /** Line height in tenths (15 = 1.5). */
    var line: Int
        get() = prefs.getInt("line", DEFAULT_LINE)
        set(v) = prefs.edit().putInt("line", v).apply()
    var bg: String
        get() = prefs.getString("bg", "default")!!
        set(v) = prefs.edit().putString("bg", v).apply()
    var custom: String
        get() = prefs.getString("custom", "#ffffff")!!
        set(v) = prefs.edit().putString("custom", v).apply()

    fun reset() { prefs.edit().clear().apply() }

    /** Background color of the reading page for a text file, or null when the app theme is used. */
    fun pageBackground(): Int? = build(font, size, line, bg, custom).optString("bg").takeIf { it.isNotEmpty() }?.let { parseColor(it) }

    /** JSON for setPlainStyle(): the full current settings. */
    fun json(): String = build(font, size, line, bg, custom).toString()

    class Font(val id: String, val label: String, val css: String?)
    class Preset(val id: String, val label: String, val bg: String?, val fg: String?)

    companion object {
        const val DEFAULT_SIZE = 14
        const val DEFAULT_LINE = 15

        val fonts = listOf(
            Font("default", "Default (same as Markdown)", null),
            Font("serif", "Serif", "\"Noto Serif KR\",\"Noto Serif CJK KR\",\"Nanum Myeongjo\",Georgia,serif"),
            Font("mono", "Monospace", "ui-monospace,SFMono-Regular,Menlo,Consolas,\"Noto Sans Mono\",monospace"),
        )
        val presets = listOf(
            Preset("default", "Default", null, null),
            Preset("white", "White", "#ffffff", "#1f2328"),
            Preset("cream", "Cream", "#f4ecd8", "#433422"),
            Preset("gray", "Gray", "#e5e5e5", "#222222"),
            Preset("dark", "Dark", "#1e1e1e", "#d4d4d4"),
            Preset("black", "Black", "#000000", "#cfcfcf"),
        )

        fun parseColor(hex: String): Int? = runCatching {
            val h = hex.trim().let { if (it.startsWith("#")) it else "#$it" }
            if (!Regex("^#[0-9a-fA-F]{6}$").matches(h)) null else Color.parseColor(h)
        }.getOrNull()

        /** Readable text color for a custom background. */
        fun foreground(bg: Int): String {
            val luma = (0.2126 * Color.red(bg) + 0.7152 * Color.green(bg) + 0.0722 * Color.blue(bg)) / 255.0
            return if (luma > 0.5) "#1f2328" else "#e6e6e6"
        }

        fun build(font: String, size: Int, line: Int, bg: String, custom: String): JSONObject {
            val o = JSONObject()
            o.put("size", size.coerceIn(10, 32))
            o.put("lineHeight", line.coerceIn(10, 24) / 10.0)
            fonts.firstOrNull { it.id == font }?.css?.let { o.put("font", it) }
            val c = if (bg == "custom") parseColor(custom) else null
            if (c != null) {
                o.put("bg", "#%06x".format(c and 0xFFFFFF))
                o.put("color", foreground(c))
            } else {
                presets.firstOrNull { it.id == bg }?.let { p ->
                    if (p.bg != null && p.fg != null) { o.put("bg", p.bg); o.put("color", p.fg) }
                }
            }
            return o
        }
    }

    /** Settings dialog. onChange runs after every change (apply live to the open file). */
    fun showDialog(context: Context, onChange: () -> Unit) {
        val dp = context.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(20), px(8), px(20), px(8))
        }
        fun label(text: String) = TextView(context).apply {
            this.text = text; textSize = 13f; setPadding(0, px(14), 0, px(4)); setTextColor(context.getColor(R.color.qd_text2))
        }
        root.addView(TextView(context).apply {
            text = "Background, text color and font apply to text and Markdown. Size and line spacing apply to text files, and to Markdown once you change them."
            textSize = 12f; setTextColor(context.getColor(R.color.qd_text2))
        })

        // Font
        root.addView(label("Font"))
        val spinner = Spinner(context)
        spinner.adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, fonts.map { it.label })
        spinner.setSelection(fonts.indexOfFirst { it.id == font }.coerceAtLeast(0))
        root.addView(spinner)

        // Size
        val sizeLabel = label("")
        val sizeBar = SeekBar(context).apply { max = 22; progress = size.coerceIn(10, 32) - 10 }
        fun sizeText() { sizeLabel.text = "Font size: ${sizeBar.progress + 10}px" }
        sizeText()
        root.addView(sizeLabel); root.addView(sizeBar)

        // Line spacing
        val lineLabel = label("")
        val lineBar = SeekBar(context).apply { max = 14; progress = line.coerceIn(10, 24) - 10 }
        fun lineText() { lineLabel.text = "Line spacing: ${"%.1f".format((lineBar.progress + 10) / 10.0)}" }
        lineText()
        root.addView(lineLabel); root.addView(lineBar)

        // Background: presets + custom hex
        root.addView(label("Background"))
        val chips = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val customInput = EditText(context).apply {
            hint = "Custom, e.g. #fff8c6"; setSingleLine(); textSize = 14f
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(if (bg == "custom") custom else "")
        }
        val chipViews = ArrayList<Pair<String, View>>()
        fun refreshChips() {
            val sel = bg
            chipViews.forEach { (id, v) ->
                val p = presets.firstOrNull { it.id == id }
                val fill = p?.bg?.let { Color.parseColor(it) } ?: context.getColor(R.color.qd_surface2)
                (v.background as GradientDrawable).apply {
                    setColor(fill)
                    setStroke(px(if (id == sel) 3 else 1), if (id == sel) context.getColor(R.color.qd_accent) else context.getColor(R.color.qd_line))
                }
            }
        }
        presets.forEach { p ->
            val v = TextView(context).apply {
                text = if (p.id == "default") "A" else ""
                gravity = Gravity.CENTER; textSize = 12f; setTextColor(context.getColor(R.color.qd_text))
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL }
                contentDescription = p.label
                setOnClickListener { bg = p.id; customInput.setText(""); refreshChips(); onChange() }
            }
            chipViews.add(p.id to v)
            chips.addView(v, LinearLayout.LayoutParams(px(40), px(40)).apply { rightMargin = px(10) })
        }
        refreshChips()
        root.addView(chips)
        root.addView(customInput)

        spinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (fonts[pos].id != font) { font = fonts[pos].id; onChange() }
            }
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
        sizeBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(s: SeekBar?, v: Int, fromUser: Boolean) { sizeText(); if (fromUser) { size = v + 10; onChange() } }
            override fun onStartTrackingTouch(s: SeekBar?) {}
            override fun onStopTrackingTouch(s: SeekBar?) {}
        })
        lineBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(s: SeekBar?, v: Int, fromUser: Boolean) { lineText(); if (fromUser) { line = v + 10; onChange() } }
            override fun onStartTrackingTouch(s: SeekBar?) {}
            override fun onStopTrackingTouch(s: SeekBar?) {}
        })
        customInput.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(e: Editable?) {
                val text = e?.toString().orEmpty().trim()
                if (text.isEmpty()) return
                val c = parseColor(text) ?: return
                custom = "#%06x".format(c and 0xFFFFFF); bg = "custom"; refreshChips(); onChange()
            }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })

        val reset = Button(context).apply {
            text = "Reset to Defaults"
            isAllCaps = false; setTextColor(context.getColor(R.color.qd_text)); setBackgroundResource(R.drawable.bg_button_quiet)
            stateListAnimator = null; setPadding(px(20), 0, px(20), 0)
            setOnClickListener {
                reset()
                spinner.setSelection(0); sizeBar.progress = DEFAULT_SIZE - 10; lineBar.progress = DEFAULT_LINE - 10
                customInput.setText(""); refreshChips(); sizeText(); lineText(); onChange()
            }
        }
        root.addView(reset, LinearLayout.LayoutParams(-2, -2).apply { topMargin = px(16) })

        AlertDialog.Builder(context, R.style.QDDialog)
            .setTitle("Text and background settings")
            .setView(ScrollView(context).apply { addView(root) })
            .setPositiveButton("Done", null)
            .show()
    }
}
