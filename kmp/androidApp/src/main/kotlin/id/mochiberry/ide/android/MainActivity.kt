package id.mochiberry.ide.android

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ScrollView
import android.widget.TextView
import id.mochiberry.ide.MochiIde
import id.mochiberry.ide.TerminalPlan
import id.mochiberry.ide.detectHost
import id.mochiberry.ide.planTerminal
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Boots the Alpine userland (proot), starts the Mochi IDE Node backend inside it and shows the
 * full web IDE in a WebView. The integrated terminal of the IDE is an Alpine shell.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var status: TextView
    private lateinit var statusBox: ScrollView
    private var server: Process? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true // chats, layout and terminal sessions live in storage
            webViewClient = WebViewClient()
            webChromeClient = WebChromeClient()
            visibility = View.INVISIBLE
        }
        status = TextView(this).apply {
            setTextColor(Color.parseColor("#3a2440"))
            textSize = 13f
            setPadding(32, 48, 32, 32)
            text = "${MochiIde.NAME} v${MochiIde.version}\n"
        }
        statusBox = ScrollView(this).apply { addView(status) }
        setContentView(FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#fff8fb"))
            addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(statusBox, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        })
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        boot()
    }

    private fun log(line: String) = runOnUiThread {
        status.append(line + "\n")
        statusBox.post { statusBox.fullScroll(View.FOCUS_DOWN) }
    }

    private fun boot() = thread(name = "mochi-boot") {
        try {
            val host = detectHost()
            val plan = planTerminal(host)
            log("Terminal: ${plan.summary}")
            if (plan !is TerminalPlan.ProotAlpine) {
                log("This device is not supported for the local Alpine terminal.")
                return@thread
            }
            val alpine = AlpineHost(this, ::log)
            alpine.prepare(plan.arch)
            val url = "http://127.0.0.1:${MochiIde.NODE_PORT}"
            if (!ping("$url/api/version")) {
                log("Starting the IDE server inside Alpine…")
                server = alpine.startIdeServer().also { p ->
                    thread(name = "mochi-server-log") { p.inputStream.bufferedReader().forEachLine { log(it) } }
                }
                val deadline = System.currentTimeMillis() + 60_000
                while (!ping("$url/api/version")) {
                    if (System.currentTimeMillis() > deadline) error("IDE server did not start")
                    Thread.sleep(400)
                }
            }
            runOnUiThread {
                web.loadUrl(url)
                web.visibility = View.VISIBLE
                statusBox.visibility = View.GONE
            }
        } catch (t: Throwable) {
            log("✗ ${t.message ?: t}")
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
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        if (isFinishing) server?.destroy()
        super.onDestroy()
    }
}
