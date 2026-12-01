package com.quilldown.viewer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.LruCache
import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.BaseAdapter
import android.widget.ImageView
import android.widget.ListView
import java.io.File
import java.util.concurrent.Executors

/**
 * PDF viewer: renders pages with the framework PdfRenderer into a continuous, vertically scrolling list.
 * Pages are rendered on a background thread to the list width and cached. No network, no extra dependency.
 */
class PdfViewer(private val context: Context, val list: ListView) {
    private var renderer: PdfRenderer? = null
    private var fd: ParcelFileDescriptor? = null
    private var sizes: List<Pair<Int, Int>> = emptyList()
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val cache = object : LruCache<Int, Bitmap>(48 * 1024 * 1024) {
        override fun sizeOf(key: Int, value: Bitmap) = value.byteCount
    }
    @Volatile private var generation = 0

    var onPage: ((current: Int, total: Int) -> Unit)? = null
    val pageCount: Int get() = sizes.size

    init {
        list.divider = android.graphics.drawable.ColorDrawable(Color.parseColor("#D0D0D0"))
        list.dividerHeight = (4 * context.resources.displayMetrics.density).toInt()
        list.setBackgroundColor(Color.parseColor("#E8E8E8"))
        list.setOnScrollListener(object : AbsListView.OnScrollListener {
            override fun onScrollStateChanged(view: AbsListView?, scrollState: Int) {}
            override fun onScroll(view: AbsListView?, first: Int, visible: Int, total: Int) {
                if (sizes.isNotEmpty()) onPage?.invoke(first + 1, sizes.size)
            }
        })
    }

    /** Opens the PDF from [uri]. [done] gets null on success or a message on failure (e.g. password protected). */
    fun open(uri: Uri, done: (String?) -> Unit) {
        val gen = ++generation
        io.execute {
            val err = runCatching { load(uri) }.exceptionOrNull()?.let {
                android.util.Log.e("PdfViewer", "open failed", it)
                if (it is SecurityException) "This PDF is password protected" else "Could not open this PDF"
            }
            main.post { if (gen == generation) { if (err == null) show(); done(err) } }
        }
    }

    private fun load(uri: Uri) {
        release()
        // PdfRenderer needs a seekable descriptor; content providers often are not, so copy to the cache.
        val file = File(context.cacheDir, "view.pdf")
        context.contentResolver.openInputStream(uri)!!.use { i -> file.outputStream().use { o -> i.copyTo(o) } }
        val d = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val r = PdfRenderer(d)
        fd = d; renderer = r
        sizes = (0 until r.pageCount).map { i -> r.openPage(i).use { it.width to it.height } }
        cache.evictAll()
    }

    private fun show() {
        list.adapter = adapter
        list.setSelection(0)
        onPage?.invoke(1, sizes.size)
    }

    fun close() {
        generation++
        release()
    }

    private fun release() {
        runCatching { renderer?.close() }
        runCatching { fd?.close() }
        renderer = null; fd = null; sizes = emptyList()
        cache.evictAll()
    }

    private val adapter = object : BaseAdapter() {
        override fun getCount() = sizes.size
        override fun getItem(p: Int) = p
        override fun getItemId(p: Int) = p.toLong()
        override fun getView(p: Int, convert: View?, parent: ViewGroup): View {
            val iv = (convert as? ImageView) ?: ImageView(context).apply {
                scaleType = ImageView.ScaleType.FIT_XY
                setBackgroundColor(Color.WHITE)
            }
            val width = parent.width.coerceAtLeast(1)
            val (pw, ph) = sizes[p]
            iv.layoutParams = AbsListView.LayoutParams(width, (width.toLong() * ph / pw).toInt().coerceAtLeast(1))
            iv.tag = p
            val hit = cache.get(p)
            if (hit != null) { iv.setImageBitmap(hit); return iv }
            iv.setImageDrawable(null)
            val gen = generation
            io.execute {
                if (gen != generation) return@execute
                val bmp = runCatching { renderPage(p, width) }.getOrNull() ?: return@execute
                cache.put(p, bmp)
                main.post { if (gen == generation && iv.tag == p) iv.setImageBitmap(bmp) }
            }
            return iv
        }
    }

    private fun renderPage(index: Int, width: Int): Bitmap? {
        val r = renderer ?: return null
        return synchronized(r) {
            r.openPage(index).use { page ->
                val h = (width.toLong() * page.height / page.width).toInt().coerceAtLeast(1)
                Bitmap.createBitmap(width, h, Bitmap.Config.ARGB_8888).also {
                    it.eraseColor(Color.WHITE)
                    page.render(it, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                }
            }
        }
    }
}
