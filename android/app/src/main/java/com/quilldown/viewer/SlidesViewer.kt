package com.quilldown.viewer

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import android.app.Activity
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * .pptx viewer. The same slides.html / slides.js as macOS (Quilldown/Resources/slides) run in a WebView served from the
 * fake origin https://qd.local. The deck is read with JSZip in the page; nothing is uploaded.
 */
class SlidesViewer(private val activity: Activity, val web: WebView) {
    private val context: Context = activity
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val prefs = context.getSharedPreferences("slides_prefs", Context.MODE_PRIVATE)
    private val docFile = File(context.cacheDir, "view.pptx")
    private var loaded = false
    private var pendingOpen: String? = null
    var dark = false

    @SuppressLint("SetJavaScriptEnabled")
    fun setup() {
        with(web.settings) { javaScriptEnabled = true; domStorageEnabled = true; setSupportZoom(false) }
        web.addJavascriptInterface(Bridge(), "QD")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                if (url.host != HOST) return null
                val path = url.path.orEmpty().trimStart('/')
                return runCatching {
                    if (path == "doc.pptx") {
                        WebResourceResponse("application/octet-stream", null, 200, "OK", mapOf("Cache-Control" to "no-store"), docFile.inputStream())
                    } else {
                        val rel = if (path.isEmpty()) "slides/slides.html" else "slides/$path"
                        val mime = when (path.substringAfterLast('.')) { "html", "" -> "text/html"; "js" -> "application/javascript"; else -> "application/octet-stream" }
                        WebResourceResponse(mime, "utf-8", context.assets.open(rel))
                    }
                }.getOrNull()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                loaded = true
                web.evaluateJavascript("document.documentElement.classList.toggle('dark', $dark); document.body.classList.add('native'); QDSlides.setBottomInset($pendingInset);", null)
                pendingOpen?.let { web.evaluateJavascript(it, null); pendingOpen = null }
            }
        }
    }

    fun open(uri: Uri, key: String, done: (String?) -> Unit) {
        io.execute {
            val ok = runCatching {
                context.contentResolver.openInputStream(uri)!!.use { i -> docFile.outputStream().use { o -> i.copyTo(o) } }
            }.isSuccess
            main.post {
                if (!ok) { done("Could not open this presentation"); return@post }
                val js = "QDSlides.open(${JSONObject().put("url", "/doc.pptx?" + System.nanoTime()).put("key", key)});"
                if (loaded) web.evaluateJavascript(js, null) else { pendingOpen = js; web.loadUrl("https://$HOST/slides.html") }
                done(null)
            }
        }
    }

    fun copyOpenTo(dest: File) { io.execute { runCatching { docFile.copyTo(dest, overwrite = true) } } }

    /** Swipe direction for changing slides: v = up/down (default), h = left/right, b = both. */
    var swipe: String
        get() = prefs.getString("swipe", "v") ?: "v"
        set(v) { prefs.edit().putString("swipe", v).apply(); if (loaded) web.evaluateJavascript("QDSlides.setSwipe('$v');", null) }

    var fullscreen = false
        private set
    var onFullscreenChanged: (() -> Unit)? = null

    /** Keeps the page's own buttons above the native floating buttons. */
    fun setBottomInset(dp: Int) {
        if (loaded) web.evaluateJavascript("QDSlides.setBottomInset($dp);", null) else pendingInset = dp
    }
    private var pendingInset = 16

    /** Hides the toolbar and the system bars so the slide fills the screen; swipe from an edge to peek at the bars. */
    fun setFullscreen(on: Boolean) {
        fullscreen = on
        onFullscreenChanged?.invoke()
        activity.findViewById<android.view.View>(R.id.toolbar).visibility = if (on) android.view.View.GONE else android.view.View.VISIBLE
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val c = activity.window.insetsController
            if (on) { c?.hide(android.view.WindowInsets.Type.systemBars()); c?.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE }
            else c?.show(android.view.WindowInsets.Type.systemBars())
        } else {
            @Suppress("DEPRECATION")
            activity.window.decorView.systemUiVisibility = if (on)
                (android.view.View.SYSTEM_UI_FLAG_FULLSCREEN or android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE) else android.view.View.SYSTEM_UI_FLAG_VISIBLE
        }
        if (on) activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /** Leaves full screen (Back button) and tells the page so it shows the notes again. */
    fun exitFullscreen() { setFullscreen(false); web.evaluateJavascript("QDSlides.setFullscreen(false, true);", null) }

    /** Back to automatic orientation when the deck is closed. */
    fun release() { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }

    inner class Bridge {
        @JavascriptInterface fun getPref(k: String): String = prefs.getString(k, "") ?: ""
        @JavascriptInterface fun setPref(k: String, v: String) { prefs.edit().putString(k, v).apply() }
        @JavascriptInterface fun fullscreen(on: Boolean) { main.post { setFullscreen(on) } }
        @JavascriptInterface fun pageChanged(i: Int, n: Int) {}
        @JavascriptInterface fun toast(t: String) { main.post { Toast.makeText(context, t, Toast.LENGTH_SHORT).show() } }
        /** The rotate button: switches between landscape and portrait, regardless of the system auto-rotate setting. */
        @JavascriptInterface fun rotate() {
            main.post {
                // The activity's configuration is a fixed copy (for the default light theme), so ask the real view size.
                val land = web.width > web.height
                activity.requestedOrientation = if (land) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            }
        }
    }

    companion object { const val HOST = "qd.local" }
}
