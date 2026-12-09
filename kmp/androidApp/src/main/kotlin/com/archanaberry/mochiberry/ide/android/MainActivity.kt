package com.archanaberry.mochiberry.ide.android

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import com.archanaberry.mochiberry.ide.MochiIde
import com.archanaberry.mochiberry.ide.TerminalPlan
import com.archanaberry.mochiberry.ide.detectHost
import com.archanaberry.mochiberry.ide.planTerminal
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Mochi IDE for Android.
 *
 * Boot: splash -> unpack the embedded Alpine rootfs (first launch / update only) -> start the Node
 * IDE server inside proot -> show the web IDE once its first page has rendered.
 *
 * Window: edge-to-edge. Status bar and navigation bar are transparent with dark (black) icons; the
 * page background is drawn behind them, and the measured system-bar / cutout / keyboard insets are
 * pushed into the page as CSS variables (--mochi-inset-top/right/bottom/left) so the workbench is
 * padded clear of them. In fullscreen the bars are hidden and the insets become 0, so the window
 * sits flush with every edge. The page toggles fullscreen through window.MochiAndroid.
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var splash: LinearLayout
    private lateinit var stage: TextView
    private lateinit var bar: ProgressBar
    private lateinit var errorBox: LinearLayout
    private lateinit var errorText: TextView
    private var server: Process? = null
    private var fullscreen = false
    private var webShown = false
    private val logLines = ArrayDeque<String>()
    private val bootLog by lazy { File(filesDir, "boot.log") }
    private var insetsCss = Insets(0, 0, 0, 0)
    /** true = black status/nav icons (light page); false = white icons for a dark theme. */
    private var lightBars = true

    private data class Insets(val top: Int, val right: Int, val bottom: Int, val left: Int)

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true // chats, layout and terminal sessions live in storage
            settings.mediaPlaybackRequiresUserGesture = false
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    pushInsetsToPage()
                    if (!webShown) revealWeb()
                }
            }
            addJavascriptInterface(Bridge(), "MochiAndroid")
            alpha = 0f
        }

        root = FrameLayout(this).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.parseColor("#ffe2f1"), Color.parseColor("#efe8ff"), Color.parseColor("#daf3ff"))
            )
            addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(buildSplash(), FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        root.setOnApplyWindowInsetsListener { v, insets ->
            onInsets(insets)
            v.onApplyWindowInsets(insets)
            insets
        }
        setContentView(root)
        // PENTING: setupEdgeToEdge() harus dipanggil SETELAH setContentView().
        // insetsController hanya tersedia setelah DecorView dibuat oleh setContentView();
        // memanggilnya sebelum itu memicu NullPointerException pada DecorView.getWindowInsetsController().
        setupEdgeToEdge()
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        boot()
    }

    /* ---------------- window: transparent bars, dark icons, edge-to-edge ---------------- */

    @Suppress("DEPRECATION")
    private fun setupEdgeToEdge() {
        val w = window
        w.statusBarColor = Color.TRANSPARENT
        w.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 29) {
            w.isNavigationBarContrastEnforced = false // no grey scrim behind 3-button navigation
            w.isStatusBarContrastEnforced = false
        }
        if (Build.VERSION.SDK_INT >= 28) {
            w.attributes = w.attributes.apply {
                layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30)
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false)
            // insetsController bisa null bila DecorView belum siap -> guard agar tak crash.
            val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            w.insetsController?.setSystemBarsAppearance(if (lightBars) mask else 0, mask)
        } else {
            var flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            if (lightBars) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            if (lightBars && Build.VERSION.SDK_INT >= 26) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            if (fullscreen) flags = flags or View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            w.decorView.systemUiVisibility = flags
        }
    }

    @Suppress("DEPRECATION")
    private fun setFullscreen(on: Boolean) {
        fullscreen = on
        if (Build.VERSION.SDK_INT >= 30) {
            val c = window.insetsController ?: return
            if (on) {
                c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                c.hide(WindowInsets.Type.systemBars())
            } else {
                c.show(WindowInsets.Type.systemBars())
            }
        } else {
            setupEdgeToEdge()
            if (on) {
                window.decorView.systemUiVisibility = window.decorView.systemUiVisibility or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            }
        }
        root.requestApplyInsets()
    }

    /** Measures status bar, navigation bar, cutout and keyboard; converts to CSS px. */
    @Suppress("DEPRECATION")
    private fun onInsets(insets: WindowInsets) {
        val density = resources.displayMetrics.density
        var top: Int; var right: Int; var bottom: Int; var left: Int
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = insets.getInsets(WindowInsets.Type.systemBars())
            val cut = insets.getInsets(WindowInsets.Type.displayCutout())
            val ime = insets.getInsets(WindowInsets.Type.ime())
            // Fullscreen: bars are hidden -> 0; the window is flush with every edge (cutout too).
            top = if (fullscreen) 0 else max(bars.top, cut.top)
            right = if (fullscreen) 0 else max(bars.right, cut.right)
            left = if (fullscreen) 0 else max(bars.left, cut.left)
            bottom = max(if (fullscreen) 0 else max(bars.bottom, cut.bottom), ime.bottom) // keyboard always counts
        } else {
            top = if (fullscreen) 0 else insets.systemWindowInsetTop
            right = if (fullscreen) 0 else insets.systemWindowInsetRight
            left = if (fullscreen) 0 else insets.systemWindowInsetLeft
            bottom = if (fullscreen) 0 else insets.systemWindowInsetBottom
        }
        insetsCss = Insets(
            (top / density).roundToInt(), (right / density).roundToInt(),
            (bottom / density).roundToInt(), (left / density).roundToInt()
        )
        // The native splash follows the same insets.
        splash.setPadding(left + dp(28), top + dp(28), right + dp(28), bottom + dp(28))
        pushInsetsToPage()
    }

    private fun pushInsetsToPage() {
        if (!::web.isInitialized) return
        val i = insetsCss
        web.evaluateJavascript(
            """(function(){var s=document.documentElement;if(!s)return;s.classList.add('mochi-android');
            |s.classList.toggle('mochi-fullscreen',$fullscreen);
            |s.style.setProperty('--mochi-inset-top','${i.top}px');s.style.setProperty('--mochi-inset-right','${i.right}px');
            |s.style.setProperty('--mochi-inset-bottom','${i.bottom}px');s.style.setProperty('--mochi-inset-left','${i.left}px');
            |window.dispatchEvent(new CustomEvent('mochi-insets',{detail:{top:${i.top},right:${i.right},bottom:${i.bottom},left:${i.left},fullscreen:$fullscreen}}));})();""".trimMargin(),
            null
        )
    }

    /** Page -> native bridge (127.0.0.1 IDE only). */
    inner class Bridge {
        @JavascriptInterface fun toggleFullscreen() = runOnUiThread { setFullscreen(!fullscreen) }
        @JavascriptInterface fun setFullscreen(on: Boolean) = runOnUiThread { this@MainActivity.setFullscreen(on) }
        @JavascriptInterface fun isFullscreen(): Boolean = fullscreen
        @JavascriptInterface fun insets(): String = insetsCss.let { """{"top":${it.top},"right":${it.right},"bottom":${it.bottom},"left":${it.left}}""" }
        @JavascriptInterface fun version(): String = MochiIde.version
        /** The page reports its theme: dark=true switches the bar icons to white. */
        @JavascriptInterface fun setDarkTheme(dark: Boolean) = runOnUiThread {
            if (lightBars != dark) return@runOnUiThread
            lightBars = !dark
            setupEdgeToEdge()
        }
    }

    /* ---------------- splash ---------------- */

    private fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()

    private fun buildSplash(): View {
        val ink = Color.parseColor("#3a2440")
        splash = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            isClickable = true
        }
        val logo = TextView(this).apply {
            text = "🍡"
            textSize = 64f
            gravity = Gravity.CENTER
        }
        val title = TextView(this).apply {
            text = MochiIde.NAME
            textSize = 26f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ink)
            gravity = Gravity.CENTER
        }
        val ver = TextView(this).apply {
            text = "v${MochiIde.version}"
            textSize = 13f
            setTextColor(Color.parseColor("#7a5a85"))
            gravity = Gravity.CENTER
        }
        bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            max = 1000
        }
        stage = TextView(this).apply {
            text = "Starting…"
            textSize = 13f
            setTextColor(ink)
            gravity = Gravity.CENTER
        }
        errorText = TextView(this).apply {
            textSize = 11f
            setTextColor(ink)
            typeface = Typeface.MONOSPACE
        }
        val retry = Button(this).apply {
            text = "Retry"
            setOnClickListener {
                errorBox.visibility = View.GONE
                bar.visibility = View.VISIBLE
                boot()
            }
        }
        errorBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#fff8fb"))
                cornerRadius = dp(16).toFloat()
                setStroke(dp(2), ink)
            }
            setPadding(dp(14), dp(12), dp(14), dp(12))
            addView(ScrollView(this@MainActivity).apply { addView(errorText) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(220)))
            addView(retry)
        }
        val wide = LinearLayout.LayoutParams(dp(260), ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(18) }
        splash.addView(logo)
        splash.addView(title)
        splash.addView(ver)
        splash.addView(bar, wide)
        splash.addView(stage, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        splash.addView(errorBox, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(16) })
        return splash
    }

    private fun setStage(text: String, fraction: Float = -1f) = runOnUiThread {
        stage.text = text
        if (fraction < 0f) bar.isIndeterminate = true else {
            bar.isIndeterminate = false
            bar.progress = (fraction * 1000).roundToInt()
        }
    }

    private fun log(line: String) {
        synchronized(logLines) {
            logLines.addLast(line)
            while (logLines.size > 400) logLines.removeFirst()
        }
        runCatching { bootLog.appendText(line + "\n") }
    }

    private fun fail(t: Throwable) {
        log("✗ ${t.message ?: t}")
        val tail = synchronized(logLines) { logLines.takeLast(60).joinToString("\n") }
        runOnUiThread {
            stage.text = "Couldn't start: ${t.message ?: t.javaClass.simpleName}"
            bar.visibility = View.GONE
            errorText.text = tail + "\n\n(full log: ${bootLog.absolutePath})"
            errorBox.visibility = View.VISIBLE
        }
    }

    private fun revealWeb() {
        webShown = true
        web.animate().alpha(1f).setDuration(220).start()
        splash.animate().alpha(0f).setDuration(220).withEndAction { splash.visibility = View.GONE }.start()
    }

    /* ---------------- boot ---------------- */

    private fun boot() = thread(name = "mochi-boot") {
        runCatching { bootLog.writeText("${MochiIde.NAME} v${MochiIde.version} boot\n") }
        try {
            val host = detectHost()
            val plan = planTerminal(host)
            log("Terminal: ${plan.summary}")
            if (plan !is TerminalPlan.ProotAlpine) throw IllegalStateException("This device's CPU is not supported (${host.arch}).")
            val alpine = AlpineHost(this, ::log)
            alpine.prepare(plan.arch) { p -> setStage(p.stage + if (p.fraction >= 0) " ${(p.fraction * 100).roundToInt()}%" else "…", p.fraction) }
            val url = "http://127.0.0.1:${MochiIde.NODE_PORT}"
            if (!ping("$url/api/version")) {
                setStage("Starting the IDE server…")
                val p = alpine.startIdeServer()
                server = p
                thread(name = "mochi-server-log") { p.inputStream.bufferedReader().forEachLine { log(it) } }
                val deadline = System.currentTimeMillis() + 90_000
                while (!ping("$url/api/version")) {
                    if (!p.isAlive) throw IllegalStateException("The IDE server exited (code ${p.exitValue()}).")
                    if (System.currentTimeMillis() > deadline) throw IllegalStateException("The IDE server did not start within 90 s.")
                    Thread.sleep(300)
                }
            }
            setStage("Opening the workbench…")
            runOnUiThread { web.loadUrl(url) }
        } catch (t: Throwable) {
            fail(t)
        }
    }

    private fun ping(url: String): Boolean = runCatching {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 800
        c.readTimeout = 2000
        try { c.responseCode in 200..299 } finally { c.disconnect() }
    }.getOrDefault(false)

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @Deprecated("Activity back handling")
    override fun onBackPressed() {
        when {
            fullscreen -> setFullscreen(false)
            web.canGoBack() -> web.goBack()
            else -> super.onBackPressed()
        }
    }

    override fun onDestroy() {
        if (isFinishing) server?.destroy()
        super.onDestroy()
    }
}
