package com.archanaberry.mochiberry.ide.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.archanaberry.mochiberry.ide.MochiIde
import com.archanaberry.mochiberry.ide.TerminalPlan
import com.archanaberry.mochiberry.ide.detectHost
import com.archanaberry.mochiberry.ide.planTerminal
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import kotlin.math.roundToInt

/**
 * Foreground service that owns the Alpine/proot IDE server, so the IDE keeps running when the
 * activity is closed, the screen is off or the app is in the background.
 *
 *  - persistent "Mochi IDE is running" notification (Open / Stop actions)
 *  - START_STICKY: Android restarts the service (and the server) if it ever kills it
 *  - a partial wake lock while the server runs, so the CPU does not sleep under a running build
 *  - MainActivity asks once for the battery-optimisation exemption (see Permissions.kt)
 *
 * Boot progress is published through [Companion.state]; the activity only renders it.
 */
class IdeService : Service() {

    data class State(
        val stage: String = "Starting…",
        val fraction: Float = -1f,
        val url: String? = null,
        val error: String? = null,
        val logTail: String = ""
    )

    companion object {
        const val CHANNEL_ID = "mochi-ide-running"
        private const val NOTIFICATION_ID = 1
        const val ACTION_STOP = "com.archanaberry.mochiberry.ide.STOP"
        const val ACTION_RETRY = "com.archanaberry.mochiberry.ide.RETRY"

        private val main = Handler(Looper.getMainLooper())
        private val listeners = mutableSetOf<(State) -> Unit>()

        @Volatile var state = State()
            private set

        fun observe(listener: (State) -> Unit) {
            main.post { listeners += listener; listener(state) }
        }

        fun unobserve(listener: (State) -> Unit) {
            main.post { listeners -= listener }
        }

        private fun publish(s: State) {
            state = s
            main.post { listeners.toList().forEach { it(s) } }
        }

        fun start(context: Context, action: String? = null) {
            val i = Intent(context, IdeService::class.java).setAction(action)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
        }

        /** Must exist before the first notification (on Android 13 this also triggers the prompt). */
        fun createChannel(context: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val nm = context.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL_ID) != null) return
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, Lang.t("android.channel_name", "Mochi IDE running"), NotificationManager.IMPORTANCE_LOW).apply {
                    description = Lang.t("android.channel_desc", "Shown while the Mochi IDE server is running in the background")
                    setShowBadge(false)
                }
            )
        }
    }

    private var server: Process? = null
    private var booting = false
    /** Set only when the user explicitly asks to stop (notification "Stop" / stop action). */
    private var stopRequested = false
    private var wakeLock: PowerManager.WakeLock? = null
    private val logLines = ArrayDeque<String>()
    private val bootLog by lazy { File(filesDir, "boot.log") }

    /**
     * Battery Saver / screen state: the server keeps running (and keeps its session), but the CPU
     * wake lock is dropped while the screen is off or Battery Saver is on, so the device can sleep
     * like it does when the IDE is merely minimized. It comes back on screen-on / saver-off.
     */
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = evaluatePowerState()
    }
    private var receiverRegistered = false

    override fun onCreate() {
        super.onCreate()
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(powerReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else registerReceiver(powerReceiver, filter)
        receiverRegistered = true
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Lang.init(this)
        createChannel(this)
        startForeground(NOTIFICATION_ID, notification(Lang.t("android.starting", "Starting…")))
        when (intent?.action) {
            ACTION_STOP -> {
                stopEverything()
                return START_NOT_STICKY
            }
            ACTION_RETRY -> if (!booting) { publish(State()); boot() }
            else -> if (!booting && (server?.isAlive != true || state.url == null)) boot()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        // Only tear the IDE server down when the user asked for it. If the system destroys the
        // service for any other reason, the proot/mbjs server keeps running so the IDE stays up.
        if (stopRequested) {
            server?.destroy()
            server = null
        }
        if (receiverRegistered) {
            runCatching { unregisterReceiver(powerReceiver) }
            receiverRegistered = false
        }
        releaseWakeLock()
        super.onDestroy()
    }

    /* ---------------- notification ---------------- */

    private fun notification(text: String): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val stop = PendingIntent.getService(this, 1, Intent(this, IdeService::class.java).setAction(ACTION_STOP), flags)
        @Suppress("DEPRECATION")
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID) else Notification.Builder(this)
        return b.setContentTitle(Lang.t("android.notif_running", "{app} is running", "app" to MochiIde.NAME))
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, Lang.t("android.notif_stop", "Stop"), stop).build())
            .build()
    }

    private fun updateNotification(text: String) {
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(text))
    }

    /* ---------------- boot ---------------- */

    private fun log(line: String) {
        val tail: String
        synchronized(logLines) {
            logLines.addLast(line)
            while (logLines.size > 400) logLines.removeFirst()
            tail = logLines.takeLast(60).joinToString("\n")
        }
        runCatching { bootLog.appendText(line + "\n") }
        if (state.error != null) publish(state.copy(logTail = tail))
    }

    private fun stage(text: String, fraction: Float = -1f) {
        publish(state.copy(stage = text, fraction = fraction, error = null))
        updateNotification(text)
    }

    private fun boot() {
        booting = true
        thread(name = "mochi-boot") {
            runCatching { bootLog.writeText("${MochiIde.NAME} v${MochiIde.version} boot\n") }
            try {
                val host = detectHost()
                val plan = planTerminal(host)
                log("Terminal: ${plan.summary}")
                if (plan !is TerminalPlan.ProotAlpine) throw IllegalStateException(Lang.t("android.err_cpu", "This device's CPU is not supported ({arch}).", "arch" to host.arch))
                val alpine = AlpineHost(this, ::log)
                alpine.prepare(plan.arch) { p ->
                    stage(p.stage + if (p.fraction >= 0) " ${(p.fraction * 100).roundToInt()}%" else "…", p.fraction)
                }
                val url = "http://127.0.0.1:${MochiIde.ANDROID_PORT}"
                if (!ping("$url/api/version")) {
                    stage(Lang.t("android.stage_starting_server", "Starting the IDE server…"))
                    val p = alpine.startIdeServer()
                    server = p
                    thread(name = "mochi-server-log") {
                        p.inputStream.bufferedReader().forEachLine { log(it) }
                        // the server stopped: let START_STICKY / the activity bring it back
                        if (state.url != null) {
                            publish(state.copy(url = null, error = Lang.t("android.err_server_stopped", "The IDE server stopped (code {code}).", "code" to runCatching { p.exitValue() }.getOrDefault(-1))))
                            updateNotification(Lang.t("android.notif_stopped", "Stopped — tap to restart"))
                        }
                    }
                    val deadline = System.currentTimeMillis() + 90_000
                    while (!ping("$url/api/version")) {
                        if (!p.isAlive) throw IllegalStateException(Lang.t("android.err_server_exited", "The IDE server exited (code {code}).", "code" to p.exitValue()))
                        if (System.currentTimeMillis() > deadline) throw IllegalStateException(Lang.t("android.err_server_timeout", "The IDE server did not start within 90 s."))
                        Thread.sleep(300)
                    }
                }
                evaluatePowerState()
                publish(state.copy(stage = Lang.t("android.stage_opening", "Opening the workbench…"), url = url, error = null))
                updateNotification(Lang.t("android.notif_serving", "Serving on {url}", "url" to url))
            } catch (t: Throwable) {
                log("✗ ${t.message ?: t}")
                val tail = synchronized(logLines) { logLines.takeLast(60).joinToString("\n") }
                publish(state.copy(error = t.message ?: t.javaClass.simpleName, logTail = tail + "\n\n(" + Lang.t("android.full_log", "full log: {path}", "path" to bootLog.absolutePath) + ")"))
                updateNotification(Lang.t("android.notif_failed", "Couldn't start — tap for details"))
            } finally {
                booting = false
            }
        }
    }

    private fun ping(url: String): Boolean = runCatching {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 800
        c.readTimeout = 2000
        try { c.responseCode in 200..299 } finally { c.disconnect() }
    }.getOrDefault(false)

    /** Keep the CPU awake only while the IDE server runs AND the user can see it / wants it. */
    private fun evaluatePowerState() {
        val pm = getSystemService(PowerManager::class.java)
        if (server?.isAlive == true && pm.isInteractive && !pm.isPowerSaveMode) startWorkerIfNeeded() else pauseWorker()
    }

    /** Screen on and no Battery Saver: the running server keeps the CPU awake. */
    private fun startWorkerIfNeeded() = acquireWakeLock()

    /** Screen off / Battery Saver: let the CPU sleep; the server process keeps its session. */
    private fun pauseWorker() = releaseWakeLock()

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MochiIde:server")
            .apply { setReferenceCounted(false); acquire() }
    }

    private fun releaseWakeLock() {
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        wakeLock = null
    }

    private fun stopEverything() {
        stopRequested = true
        server?.destroy()
        server = null
        releaseWakeLock()
        publish(State(stage = Lang.t("android.stage_stopped", "Stopped"), error = Lang.t("android.err_stopped_notification", "Mochi IDE was stopped from the notification.")))
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
        stopSelf()
    }
}
