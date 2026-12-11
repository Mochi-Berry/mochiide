package com.archanaberry.mochiberry.ide.desktop

import com.archanaberry.mochiberry.ide.HostPlatform
import com.archanaberry.mochiberry.ide.MochiIde
import com.archanaberry.mochiberry.ide.OsFamily
import com.archanaberry.mochiberry.ide.ServerPlan
import com.archanaberry.mochiberry.ide.detectHost
import com.archanaberry.mochiberry.ide.planServer
import com.archanaberry.mochiberry.ide.planTerminal
import java.awt.Desktop
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import kotlin.system.exitProcess

/**
 * Mochi IDE desktop host (Windows / Linux / macOS).
 *
 *   mochi-ide                     start (or reuse) the IDE server and open it in the browser
 *   mochi-ide --no-browser        start the server only
 *   mochi-ide --plan              print the platform / server / terminal plan
 *   mochi-ide --flush             "Delete cache": rebuild the running server's frontend build
 *   mochi-ide --version
 *   --ide-root <dir>              the IDE folder (default: $MOCHI_IDE_ROOT or the nearest parent
 *                                 containing package.json + src/server.js)
 *   --port <n>                    override the port
 */
fun main(args: Array<String>) {
    val opts = Options.parse(args)
    val host = detectHost()
    if (opts.version) {
        println("${MochiIde.NAME} v${MochiIde.version}")
        return
    }
    val root = opts.ideRoot?.let(::File) ?: findIdeRoot()
    val mbjs = findMbjs()
    val plan = planServer(host, mbjsAvailable = mbjs != null)
    val port = opts.port ?: when (plan) {
        is ServerPlan.Mbjs -> plan.port
        is ServerPlan.Node -> plan.port
        ServerPlan.RemoteOnly -> MochiIde.OWNER_PORT
    }
    val base = "http://127.0.0.1:$port"

    if (opts.plan) {
        println("${MochiIde.NAME} v${MochiIde.version}")
        println("host     : ${host.os} ${host.arch} ${host.osVersion}")
        println("ide root : ${root?.absolutePath ?: "(not found)"}")
        println("server   : $plan on $base")
        println("terminal : ${planTerminal(host).summary}")
        println("mbjs     : ${mbjs ?: "(not found — using the Node backend)"}")
        return
    }
    if (opts.flush) {
        val r = http("POST", "$base/api/cache/flush")
        if (r == null) { System.err.println("No Mochi IDE answering on $base"); exitProcess(1) }
        println("🧹 $r")
        return
    }
    if (root == null) {
        System.err.println("Could not find the Mochi IDE folder. Pass --ide-root <dir> or set MOCHI_IDE_ROOT.")
        exitProcess(2)
    }

    var child: Process? = null
    if (http("GET", "$base/api/version") != null) {
        println("Reusing the Mochi IDE already running on $base")
    } else {
        child = startServer(plan, root, port, mbjs)
        Runtime.getRuntime().addShutdownHook(Thread { child.destroy() })
        if (!waitReady(base, 45_000)) {
            System.err.println("The IDE server did not become ready on $base")
            child.destroyForcibly()
            exitProcess(3)
        }
    }
    println("${MochiIde.NAME} v${MochiIde.version} ready: $base")
    if (!opts.noBrowser) openBrowser(base, host)
    child?.waitFor()
}

private data class Options(
    val noBrowser: Boolean = false,
    val plan: Boolean = false,
    val flush: Boolean = false,
    val version: Boolean = false,
    val ideRoot: String? = null,
    val port: Int? = null
) {
    companion object {
        fun parse(args: Array<String>): Options {
            var o = Options()
            var i = 0
            while (i < args.size) {
                when (args[i]) {
                    "--no-browser" -> o = o.copy(noBrowser = true)
                    "--plan" -> o = o.copy(plan = true)
                    "--flush" -> o = o.copy(flush = true)
                    "--version", "-v" -> o = o.copy(version = true)
                    "--ide-root" -> o = o.copy(ideRoot = args.getOrNull(++i))
                    "--port" -> o = o.copy(port = args.getOrNull(++i)?.toIntOrNull())
                }
                i++
            }
            return o
        }
    }
}

private fun isIdeRoot(dir: File) = File(dir, "package.json").isFile && File(dir, "src/server.js").isFile

fun findIdeRoot(): File? {
    System.getenv("MOCHI_IDE_ROOT")?.let { File(it) }?.takeIf(::isIdeRoot)?.let { return it }
    val starts = listOfNotNull(
        File(System.getProperty("user.dir")),
        runCatching { File(MainMarker::class.java.protectionDomain.codeSource.location.toURI()) }.getOrNull()
    )
    for (start in starts) {
        var d: File? = start.absoluteFile
        while (d != null) {
            if (isIdeRoot(d)) return d
            d = d.parentFile
        }
    }
    return null
}

private object MainMarker

fun findMbjs(): String? {
    val candidates = listOfNotNull(
        System.getenv("MBJS_PATH"),
        "E:/bcf/mochiberry/build_manual/mbjs.exe",
        "E:/bcf/mochiberry/build/mbjs.exe",
        "/usr/local/bin/mbjs",
        "/usr/bin/mbjs"
    )
    return candidates.firstOrNull { File(it).canExecute() }
}

private fun startServer(plan: ServerPlan, root: File, port: Int, mbjs: String?): Process {
    val pb = when (plan) {
        is ServerPlan.Mbjs -> ProcessBuilder(mbjs!!, "-m", "src/server.js").also {
            it.environment()["MBBIDE_PORT"] = port.toString()
            it.environment()["MBJS_NO_EXIT_ON_REJECTION"] = "1" // extension rejections: report, keep serving
        }
        else -> ProcessBuilder(if (detectHost().os == OsFamily.WINDOWS) "node.exe" else "node", "server/index.js").also {
            it.environment()["PORT"] = port.toString()
            it.environment()["MBBIDE_UI"] = "public"
        }
    }
    pb.directory(root)
    pb.inheritIO()
    println("Starting ${if (plan is ServerPlan.Mbjs) "mbjs" else "Node"} IDE server in ${root.absolutePath} …")
    return pb.start()
}

private fun waitReady(base: String, timeoutMs: Long): Boolean {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < deadline) {
        if (http("GET", "$base/api/version") != null) return true
        Thread.sleep(300)
    }
    return false
}

fun http(method: String, url: String): String? = runCatching {
    val c = URL(url).openConnection() as HttpURLConnection
    c.requestMethod = method
    c.connectTimeout = 1500
    c.readTimeout = 15000
    if (method == "POST") {
        c.doOutput = true
        c.outputStream.use { }
    }
    try {
        if (c.responseCode !in 200..299) null else c.inputStream.bufferedReader().use { it.readText() }
    } finally {
        c.disconnect()
    }
}.getOrNull()

private fun openBrowser(url: String, host: HostPlatform) {
    val ok = runCatching {
        if (Desktop.isDesktopSupported() && Desktop.getDesktop().isSupported(Desktop.Action.BROWSE)) {
            Desktop.getDesktop().browse(URI(url)); true
        } else false
    }.getOrDefault(false)
    if (ok) return
    val cmd = when (host.os) {
        OsFamily.WINDOWS -> listOf("rundll32", "url.dll,FileProtocolHandler", url)
        OsFamily.MACOS -> listOf("open", url)
        else -> listOf("xdg-open", url)
    }
    runCatching { ProcessBuilder(cmd).start() }.onFailure { println("Open $url in your browser.") }
}
