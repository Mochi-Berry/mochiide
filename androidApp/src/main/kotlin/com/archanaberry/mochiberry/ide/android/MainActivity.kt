package com.archanaberry.mochiberry.ide.android

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.RectF
import android.provider.Settings
import android.net.Uri
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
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
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Mochi IDE for Android.
 *
 * Boot: splash -> unpack the embedded Alpine rootfs (first launch / update only) -> start the
 * MochiBerry (mbjs) IDE server inside proot -> show the web IDE once its first page has rendered.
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
    private var retryButton: Button? = null
    private lateinit var bar: ProgressBar
    private lateinit var errorBox: LinearLayout
    private lateinit var errorText: TextView
    private var fullscreen = false
    private var webShown = false
    private var insetsCss = Insets(0, 0, 0, 0)
    /** true = black status/nav icons (light page); false = white icons for a dark theme. */
    private var lightBars = true
    /** "Make to transparent background": the wallpaper shows behind the page (web side: services/windowFrame.js). */
    private var transparentBg = false
    private var rootBackground: Drawable? = null
    /** "Switch to floating": the WebView lives in an overlay window over other apps. */
    private var floatingRoot: FrameLayout? = null
    private var floatParams: WindowManager.LayoutParams? = null
    private var floatFullscreen = false
    private var pendingFloating = false
    /** Overlay window currently MATCH_PARENT (transparent mode / fullscreen) instead of the box. */
    private var floatExpanded = false
    /** The floating box (x, y, w, h) to return to when the overlay is expanded. */
    private val floatBox = IntArray(4)
    /** The overlay is NOT_TOUCHABLE: touches fall through to the app below. */
    private var floatPassThrough = false
    /** Visible HTML object rects (CSS px) reported by the page; decides touch or pass-through. */
    private val floatHitRects = ArrayList<RectF>()
    private var floatHandle: View? = null

    private data class Insets(val top: Int, val right: Int, val bottom: Int, val left: Int)

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Lang.init(this)

        web = SelectionMenuWebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true // chats, layout and terminal sessions live in storage
            settings.mediaPlaybackRequiresUserGesture = false
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
                    openFileChooser(callback, params)
            }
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
        rootBackground = root.background
        setContentView(root)
        // PENTING: setupEdgeToEdge() harus dipanggil SETELAH setContentView().
        // insetsController hanya tersedia setelah DecorView dibuat oleh setContentView();
        // memanggilnya sebelum itu memicu NullPointerException pada DecorView.getWindowInsetsController().
        setupEdgeToEdge()
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        IdeService.createChannel(this) // before the first notification; Android 13 asks for it here
        startWhenReady()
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
        val i = if (floatingRoot != null) Insets(0, 0, 0, 0) else insetsCss
        val fs = fullscreen || floatFullscreen
        web.evaluateJavascript(
            """(function(){var s=document.documentElement;if(!s)return;s.classList.add('mochi-android');
            |s.classList.toggle('mochi-fullscreen',$fs);
            |s.style.setProperty('--mochi-inset-top','${i.top}px');s.style.setProperty('--mochi-inset-right','${i.right}px');
            |s.style.setProperty('--mochi-inset-bottom','${i.bottom}px');s.style.setProperty('--mochi-inset-left','${i.left}px');
            |window.dispatchEvent(new CustomEvent('mochi-insets',{detail:{top:${i.top},right:${i.right},bottom:${i.bottom},left:${i.left},fullscreen:$fs}}));})();""".trimMargin(),
            null
        )
    }

    /** Page -> native bridge (127.0.0.1 IDE only). */
    inner class Bridge {
        @JavascriptInterface fun toggleFullscreen() = runOnUiThread { setFullscreen(!fullscreen) }
        @JavascriptInterface fun setFullscreen(on: Boolean) = runOnUiThread { this@MainActivity.setFullscreen(on) }
        @JavascriptInterface fun isFullscreen(): Boolean = fullscreen
        /** System dark theme (Settings > Display > Dark theme): the workbench's Auto color theme mode. */
        @JavascriptInterface fun systemDark(): Boolean = isSystemDark()
        @JavascriptInterface fun insets(): String = insetsCss.let { """{"top":${it.top},"right":${it.right},"bottom":${it.bottom},"left":${it.left}}""" }
        @JavascriptInterface fun version(): String = MochiIde.version
        /** system language (BCP-47, e.g. "id-ID") for the workbench's "Auto" language */
        @JavascriptInterface fun systemLanguage(): String = Lang.systemTag()
        /** Settings > Language: "auto" or a pack id; the app's own text follows */
        @JavascriptInterface fun setLanguage(choice: String) {
            Lang.setChoice(this@MainActivity, choice)
            runOnUiThread { relocalizeSplash() }
        }

        /**
         * File > Save As…: the system "save" picker (DocumentsUI, ACTION_CREATE_DOCUMENT). The
         * page passes the text as base64; the answer arrives as a "mochi-save-as" window event
         * {id, ok, uri, name | cancelled | error} (see services/fileSave.js).
         */
        @JavascriptInterface fun saveAs(id: String, fileName: String, mime: String, base64: String) = runOnUiThread {
            if (pendingSave != null) {
                sendSaveResult(id, ok = false, error = Lang.t("android.save_as_busy", "Another Save As is still open"))
                return@runOnUiThread
            }
            val bytes = try {
                android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
            } catch (e: IllegalArgumentException) {
                sendSaveResult(id, ok = false, error = Lang.t("android.save_as_bad_data", "Bad file data"))
                return@runOnUiThread
            }
            pendingSave = PendingSave(id, bytes)
            val create = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime.ifBlank { "text/plain" }
                putExtra(Intent.EXTRA_TITLE, fileName)
            }
            try {
                startActivityForResult(create, REQUEST_SAVE_AS)
            } catch (e: Exception) {
                pendingSave = null
                sendSaveResult(id, ok = false, error = Lang.t("android.save_as_no_picker", "No file picker: {error}", "error" to e.message))
            }
        }
        /** Transparent background on / off: the system wallpaper is drawn behind the page. */
        @JavascriptInterface fun setTransparent(on: Boolean) = runOnUiThread { applyTransparent(on) }
        @JavascriptInterface fun isTransparent(): Boolean = transparentBg
        /** Switch to floating / back to the app window. The overlay permission is asked here, on demand. */
        @JavascriptInterface fun canFloat(): Boolean = true
        @JavascriptInterface fun isFloating(): Boolean = floatingRoot != null
        @JavascriptInterface fun setFloating(on: Boolean) = runOnUiThread { if (on) enterFloating() else exitFloating(bringToFront = true) }
        @JavascriptInterface fun floatBy(dx: Float, dy: Float, dw: Float, dh: Float) = runOnUiThread { moveFloating(dx, dy, dw, dh) }
        @JavascriptInterface fun setFloatingFullscreen(on: Boolean) = runOnUiThread { this@MainActivity.setFloatingFullscreen(on) }
        @JavascriptInterface fun isFloatingFullscreen(): Boolean = floatFullscreen
        /** The page reports the screen rects (CSS px, "l,t,w,h;...") of its visible HTML objects. */
        @JavascriptInterface fun setHitRects(spec: String) = runOnUiThread { updateHitRects(spec) }
        /** The window's X (or Back) after the page has asked about unsaved files: leave the app. */
        @JavascriptInterface fun exitApp() = runOnUiThread { exitFloating(bringToFront = false); finish() }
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
            text = Lang.t("android.starting", "Starting…")
            textSize = 13f
            setTextColor(ink)
            gravity = Gravity.CENTER
        }
        errorText = TextView(this).apply {
            textSize = 11f
            setTextColor(ink)
            typeface = Typeface.MONOSPACE
        }
        val retry = Button(this).also { retryButton = it }.apply {
            text = Lang.t("android.retry", "Retry")
            setOnClickListener {
                errorBox.visibility = View.GONE
                bar.visibility = View.VISIBLE
                IdeService.start(this@MainActivity, IdeService.ACTION_RETRY)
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

    /** Renders the background service's boot state (IdeService owns the server process). */
    /** the language changed in Settings: the splash and the next notification follow */
    private fun relocalizeSplash() {
        retryButton?.text = Lang.t("android.retry", "Retry")
    }

    private val onServiceState: (IdeService.State) -> Unit = { s ->
        when {
            s.error != null -> {
                if (webShown) {
                    // the server went away under a loaded page: show the splash again
                    webShown = false
                    web.alpha = 0f
                    splash.alpha = 1f
                    splash.visibility = View.VISIBLE
                }
                stage.text = Lang.t("android.couldnt_start", "Couldn't start: {error}", "error" to s.error)
                bar.visibility = View.GONE
                errorText.text = s.logTail
                errorBox.visibility = View.VISIBLE
            }
            s.url != null -> {
                if (loadedUrl != s.url) {
                    loadedUrl = s.url
                    setStage(s.stage)
                    web.loadUrl(s.url)
                }
            }
            else -> {
                errorBox.visibility = View.GONE
                bar.visibility = View.VISIBLE
                setStage(s.stage, s.fraction)
            }
        }
    }
    private var loadedUrl: String? = null

    private fun revealWeb() {
        webShown = true
        web.animate().alpha(1f).setDuration(220).start()
        splash.animate().alpha(0f).setDuration(220).withEndAction { splash.visibility = View.GONE }.start()
    }

    /* ---------------- boot ---------------- */

    /**
     * Permissions first (All files access, battery exemption), then the background service.
     * The storage binds of the Alpine rootfs are decided when the service boots, so it starts only
     * after the user came back from the permission screens.
     */
    private var waitingForPermission = false
    private var pausedSinceAsk = false

    private fun startWhenReady() {
        if (Permissions.requestIfNeeded(this, askStorage = !storageAsked)) {
            storageAsked = true
            waitingForPermission = true
            pausedSinceAsk = false
            // Some ROMs silently drop the settings screen (logcat: "START_ABORTED", startActivity
            // does not throw). If we were never paused, no screen came up: go on without it
            // instead of hanging on "Starting…" forever.
            window.decorView.postDelayed({
                if (waitingForPermission && !pausedSinceAsk) {
                    waitingForPermission = false
                    if (!Permissions.requestIfNeeded(this, askStorage = false, askBattery = false)) IdeService.start(this)
                }
            }, 1500)
            return
        }
        waitingForPermission = false
        IdeService.start(this)
    }
    private var storageAsked = false

    /* ---------------- system dark / light (Auto color theme mode) ---------------- */

    private fun isSystemDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    private var lastSystemDark: Boolean? = null

    /** uiMode is in the manifest's configChanges: the activity is not recreated, the page is told. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val dark = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        if (dark == lastSystemDark) return
        lastSystemDark = dark
        if (::web.isInitialized) web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('mochi-system-theme',{detail:{dark:$dark}}));", null
        )
    }

    override fun onPause() {
        super.onPause()
        if (waitingForPermission) pausedSinceAsk = true
    }

    override fun onResume() {
        super.onResume()
        web.resumeTimers() // in case a future WebView ever paused timers; the agent keeps running
        if (waitingForPermission && pausedSinceAsk) startWhenReady()
        when {
            // back from Android's "Display over other apps" page
            pendingFloating -> {
                pendingFloating = false
                if (canDrawOverlays()) enterFloating() else notifyFloating(false, denied = true)
            }
            // the app was opened (launcher, recents) while floating: the IDE comes back into the app
            floatingRoot != null -> exitFloating(bringToFront = false)
        }
    }

    override fun onStart() {
        super.onStart()
        IdeService.observe(onServiceState)
    }

    override fun onDestroy() {
        floatingRoot?.let { f -> f.removeView(web); try { windowManager.removeView(f) } catch (_: Exception) { } }
        floatingRoot = null
        super.onDestroy()
    }

    override fun onStop() {
        IdeService.unobserve(onServiceState)
        super.onStop()
    }

    /* ---------------- <input type="file"> -> system file picker ---------------- */

    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private fun openFileChooser(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        val get = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            val types = params.acceptTypes.filter { it.isNotBlank() }
            type = if (types.size == 1 && types[0].contains("/")) types[0] else "*/*"
            if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.filter { it.contains("/") }.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        }
        // A chooser lists Files (DocumentsUI) and every installed file manager.
        val chooser = Intent.createChooser(get, params.title ?: Lang.t("android.choose_file", "Choose a file"))
        return try {
            startActivityForResult(chooser, REQUEST_FILE)
            true
        } catch (_: Exception) {
            fileCallback = null
            false
        }
    }

    private class PendingSave(val id: String, val bytes: ByteArray)
    private var pendingSave: PendingSave? = null

    private fun sendSaveResult(id: String, ok: Boolean, uri: String = "", name: String = "", cancelled: Boolean = false, error: String = "") {
        val detail = org.json.JSONObject()
            .put("id", id).put("ok", ok).put("uri", uri).put("name", name)
            .put("cancelled", cancelled).put("error", error)
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('mochi-save-as',{detail:$detail}));", null)
    }

    /** Save As result: write the text into the document the user picked. */
    private fun finishSaveAs(resultCode: Int, data: Intent?) {
        val save = pendingSave ?: return
        pendingSave = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            sendSaveResult(save.id, ok = false, cancelled = true)
            return
        }
        try {
            contentResolver.openOutputStream(uri, "wt")?.use { it.write(save.bytes) }
                ?: throw java.io.IOException(Lang.t("android.save_as_cannot_write", "Cannot open the document for writing"))
            val name = contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: ""
            sendSaveResult(save.id, ok = true, uri = uri.toString(), name = name)
        } catch (e: Exception) {
            sendSaveResult(save.id, ok = false, error = e.message ?: e.javaClass.simpleName)
        }
    }

    @Deprecated("Activity result handling")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_SAVE_AS) return finishSaveAs(resultCode, data)
        if (requestCode != REQUEST_FILE) return super.onActivityResult(requestCode, resultCode, data)
        val cb = fileCallback ?: return
        fileCallback = null
        if (resultCode != RESULT_OK || data == null) { cb.onReceiveValue(null); return }
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip -> for (i in 0 until clip.itemCount) uris += clip.getItemAt(i).uri }
        if (uris.isEmpty()) data.data?.let { uris += it }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == Permissions.REQUEST_STORAGE && waitingForPermission) startWhenReady()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    /* ---------------- floating window (over other apps) ---------------- */

    private fun canDrawOverlays(): Boolean = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)

    @Suppress("DEPRECATION")
    private fun enterFloating() {
        if (floatingRoot != null) return
        if (!canDrawOverlays()) {
            // Android's own page for "Display over other apps"; the user decides there
            pendingFloating = true
            try {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            } catch (_: Exception) {
                pendingFloating = false
                notifyFloating(false, denied = true)
            }
            return
        }
        val dm = resources.displayMetrics
        val w = (dm.widthPixels * 0.9f).roundToInt()
        val h = (dm.heightPixels * 0.55f).roundToInt()
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_PHONE
        val lp = WindowManager.LayoutParams(
            w, h, type,
            floatingFlags(fullscreen = false),
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (dm.widthPixels - w) / 2
            y = (dm.heightPixels * 0.15f).roundToInt()
            softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            if (Build.VERSION.SDK_INT >= 28) {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        floatBox[0] = lp.x
        floatBox[1] = lp.y
        floatBox[2] = lp.width
        floatBox[3] = lp.height
        floatExpanded = false
        floatPassThrough = false
        floatHitRects.clear()
        lp.flags = floatingFlags(fullscreen = false)
        root.removeView(web)
        val frame = FloatingFrame()
        frame.setBackgroundColor(Color.TRANSPARENT)
        frame.addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        try {
            windowManager.addView(frame, lp)
        } catch (e: Exception) {
            frame.removeView(web)
            root.addView(web, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            notifyFloating(false, denied = true)
            return
        }
        floatingRoot = frame
        floatParams = lp
        floatFullscreen = false
        // Transparent mode: the overlay is the whole screen, the IDE window floats inside it.
        if (transparentBg) layoutFloating(fullscreen = true)
        frame.setOnKeyListener { _, keyCode, event ->
            if (keyCode == android.view.KeyEvent.KEYCODE_BACK && event.action == android.view.KeyEvent.ACTION_UP && floatFullscreen) {
                setFloatingFullscreen(false)
                true
            } else false
        }
        notifyFloating(true)
        pushInsetsToPage()
        moveTaskToBack(true)
    }

    private fun exitFloating(bringToFront: Boolean) {
        val frame = floatingRoot ?: return
        setTouchPassThrough(false)
        frame.removeView(web)
        try { windowManager.removeView(frame) } catch (_: Exception) { }
        floatingRoot = null
        floatParams = null
        floatFullscreen = false
        floatExpanded = false
        root.addView(web, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        notifyFloating(false)
        pushInsetsToPage()
        if (bringToFront) {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    private fun setFloatingFullscreen(on: Boolean) {
        if (floatingRoot == null) return
        if (on == floatFullscreen) return
        floatFullscreen = on
        layoutFloating(fullscreen = on || transparentBg)
        if (Build.VERSION.SDK_INT >= 30) {
            val c = floatingRoot?.windowInsetsController
            if (c != null) {
                if (on) {
                    c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    c.hide(WindowInsets.Type.systemBars())
                } else {
                    c.show(WindowInsets.Type.systemBars())
                }
            }
        }
        pushInsetsToPage()
        if (::web.isInitialized) web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('mochi-floating-fullscreen',{detail:{on:$on}}));", null
        )
    }

    private fun moveFloating(dx: Float, dy: Float, dw: Float, dh: Float) {
        if (floatExpanded) return
        val frame = floatingRoot ?: return
        val lp = floatParams ?: return
        val dm = resources.displayMetrics
        val d = dm.density
        val minW = (280 * d).roundToInt()
        val minH = (200 * d).roundToInt()
        lp.width = (lp.width + dw * d).roundToInt().coerceIn(minW, dm.widthPixels)
        lp.height = (lp.height + dh * d).roundToInt().coerceIn(minH, dm.heightPixels)
        lp.x = (lp.x + dx * d).roundToInt().coerceIn(-lp.width + minW / 2, dm.widthPixels - minW / 2)
        lp.y = (lp.y + dy * d).roundToInt().coerceIn(0, dm.heightPixels - (40 * d).roundToInt())
        try { windowManager.updateViewLayout(frame, lp) } catch (_: Exception) { }
    }

    /* ---------------- floating overlay: size / touch pass-through ---------------- */

    /**
     * Window flags of the floating overlay. LAYOUT_IN_SCREEN + LAYOUT_NO_LIMITS let the overlay
     * cover the whole display (behind the system bars too) instead of being clipped to a box;
     * NOT_TOUCHABLE is the pass-through state (touches go to the app below).
     */
    private fun floatingFlags(fullscreen: Boolean): Int {
        var flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        if (fullscreen) flags = flags or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        if (floatPassThrough) flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        return flags
    }

    /** Expands the overlay to the whole screen (transparent mode / fullscreen) or back to the box. */
    private fun layoutFloating(fullscreen: Boolean) {
        val frame = floatingRoot ?: return
        val lp = floatParams ?: return
        if (fullscreen && !floatExpanded) {
            floatBox[0] = lp.x
            floatBox[1] = lp.y
            floatBox[2] = lp.width
            floatBox[3] = lp.height
        }
        if (fullscreen) {
            lp.x = 0
            lp.y = 0
            lp.width = WindowManager.LayoutParams.MATCH_PARENT
            lp.height = WindowManager.LayoutParams.MATCH_PARENT
        } else if (floatExpanded) {
            lp.x = floatBox[0]
            lp.y = floatBox[1]
            lp.width = floatBox[2]
            lp.height = floatBox[3]
        }
        floatExpanded = fullscreen
        lp.flags = floatingFlags(fullscreen)
        if (Build.VERSION.SDK_INT >= 30) {
            // API 30+: the documented replacement for the LAYOUT_* flags on floating windows.
            lp.setFitInsetsTypes(if (fullscreen) 0 else WindowInsets.Type.systemBars())
        }
        try { windowManager.updateViewLayout(frame, lp) } catch (_: Exception) { }
        // The translucent WebView keeps stale tiles after a window resize; force a full redraw.
        web.postInvalidate()
    }

    /**
     * Touch pass-through: the overlay stops catching touches (FLAG_NOT_TOUCHABLE) so the app
     * below gets them; the small handle brings the overlay back. Android has no per-pixel
     * passthrough, so the page reports where its visible HTML objects are and a touch that
     * misses them all switches this on (that first touch is consumed by the hit test).
     */
    private fun setTouchPassThrough(on: Boolean) {
        if (floatPassThrough == on) return
        floatPassThrough = on
        val frame = floatingRoot
        val lp = floatParams
        if (frame != null && lp != null) {
            lp.flags = floatingFlags(floatExpanded)
            try { windowManager.updateViewLayout(frame, lp) } catch (_: Exception) { }
        }
        if (on) showFloatingHandle() else hideFloatingHandle()
    }

    private fun updateHitRects(spec: String) {
        floatHitRects.clear()
        if (spec.isBlank()) return
        for (part in spec.split(';')) {
            val n = part.split(',').mapNotNull { it.trim().toFloatOrNull() }
            if (n.size == 4 && n[2] > 0f && n[3] > 0f) {
                floatHitRects.add(RectF(n[0], n[1], n[0] + n[2], n[1] + n[3]))
            }
        }
    }

    private fun showFloatingHandle() {
        if (floatHandle != null) return
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_PHONE
        val handle = TextView(this).apply {
            text = Lang.t("android.floating_handle", "IDE")
            setTextColor(Color.WHITE)
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(7), dp(14), dp(7))
            background = GradientDrawable().apply {
                cornerRadius = dp(24).toFloat()
                setColor(Color.parseColor("#CC3D2846"))
            }
            setOnClickListener { setTouchPassThrough(false) }
        }
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = dp(12)
            y = dp(72)
        }
        try { windowManager.addView(handle, lp) } catch (_: Exception) { return }
        floatHandle = handle
    }

    private fun hideFloatingHandle() {
        val handle = floatHandle ?: return
        floatHandle = null
        try { windowManager.removeView(handle) } catch (_: Exception) { }
    }

    /** Overlay root: decides whether a touch belongs to the page or to the app below it. */
    private inner class FloatingFrame : FrameLayout(this@MainActivity) {
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            if (transparentBg && !floatPassThrough && ev.actionMasked == MotionEvent.ACTION_DOWN) {
                val d = resources.displayMetrics.density
                val x = ev.x / d
                val y = ev.y / d
                if (floatHitRects.isNotEmpty() && floatHitRects.none { it.contains(x, y) }) {
                    setTouchPassThrough(true)
                    return true // consumed: the next touch goes to the app below
                }
            }
            return super.dispatchTouchEvent(ev)
        }
    }

    private fun notifyFloating(on: Boolean, denied: Boolean = false) {
        if (!::web.isInitialized) return
        web.evaluateJavascript(
            "document.documentElement.classList.toggle('mbb-native-floating',$on);" +
                "window.dispatchEvent(new CustomEvent('mochi-floating',{detail:{on:$on,denied:$denied}}));", null
        )
    }

    private fun applyTransparent(on: Boolean) {
        transparentBg = on
        if (on) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER)
            window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            root.background = null
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER)
            root.background = rootBackground
        }
        if (floatingRoot != null) {
            if (!on) setTouchPassThrough(false)
            layoutFloating(fullscreen = on || floatFullscreen)
        }
    }

    @Deprecated("Activity back handling")
    override fun onBackPressed() {
        when {
            fullscreen -> setFullscreen(false)
            web.canGoBack() -> web.goBack()
            // The IDE page answers like its X button: unsaved files ask first (Save All / Don't
            // Save / Cancel), otherwise it calls MochiAndroid.exitApp(). Before the page is up
            // (or on an older page) the app goes to the background, as before; the foreground
            // service keeps the server alive either way.
            webShown -> web.evaluateJavascript("(window.mbbideRequestClose && window.mbbideRequestClose()) ? 1 : 0") { r ->
                if (r?.trim() != "1") moveTaskToBack(true)
            }
            else -> moveTaskToBack(true)
        }
    }

    // The server is owned by IdeService and keeps running after the activity is closed;
    // stop it from the notification's "Stop" action.

    private companion object {
        const val REQUEST_FILE = 42
        const val REQUEST_SAVE_AS = 43
    }
}
