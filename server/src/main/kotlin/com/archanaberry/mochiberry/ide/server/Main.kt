package com.archanaberry.mochiberry.ide.server

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.BindException
import java.net.InetSocketAddress
import java.net.URLDecoder
import java.util.concurrent.Executors

/**
 * Mochi IDE — single-binary server (Kotlin, compiled with GraalVM native-image to
 * mochi-ide.exe on Windows and mochi-ide on Linux/macOS; no Java, Node or mbjs needed).
 *
 *   mochi-ide                     serve the IDE and open it in an app window
 *   mochi-ide --no-window         server only (open http://127.0.0.1:<port> yourself)
 *   mochi-ide --port 8090 --host 0.0.0.0 --projects D:/code --ui-dir ../public --version
 *
 * The workbench is embedded. The window is the OS's own web engine, not Electron: Microsoft
 * Edge in --app mode on Windows (the Chromium runtime that ships with Windows 10/11, same engine
 * as WebView2), Chromium / Chrome / Edge --app on Linux and macOS, else the default browser.
 * Closing the app window stops the server.
 */
const val VERSION = BuildInfo.VERSION

fun main(args: Array<String>) {
    val opts = args.toList()
    fun opt(name: String) = opts.indexOf(name).takeIf { it >= 0 }?.let { opts.getOrNull(it + 1) }
    if ("--version" in opts || "-v" in opts) { println("Mochi IDE v$VERSION"); return }
    if ("--stop" in opts) {
        val port = opt("--port")?.toIntOrNull() ?: 8080
        println(if (stopServerOnPort(port)) "Mochi IDE on port $port stopped." else "No Mochi IDE server is listening on port $port.")
        return
    }

    val home = File(System.getProperty("user.home"))
    val projects = File(opt("--projects") ?: System.getenv("MBBIDE_PROJECTS_ROOT") ?: File(home, "MochiProjects").path)
    val host = opt("--host") ?: "127.0.0.1"
    val uiDir = opt("--ui-dir")?.let(::File)?.takeIf { it.isDirectory }
    val app = App(Frontend(uiDir, VERSION), Workspace(projects), Terminal())

    var port = opt("--port")?.toIntOrNull() ?: 8080
    val explicitPort = opt("--port") != null
    var server: HttpServer? = null
    while (server == null) {
        try {
            server = HttpServer.create(InetSocketAddress(host, port), 128)
        } catch (e: BindException) {
            if (explicitPort || port >= 8099) { System.err.println("Port $port is in use."); kotlin.system.exitProcess(1) }
            port++
        }
    }
    server.executor = Executors.newCachedThreadPool { r -> Thread(r, "http").apply { isDaemon = true } }
    server.createContext("/") { ex -> app.handle(ex) }
    server.start()
    Runtime.getRuntime().addShutdownHook(Thread { app.terminal.shutdown() })

    val url = "http://${if (host == "0.0.0.0") "127.0.0.1" else host}:$port"
    println("Mochi IDE v$VERSION ready: $url")
    println("  projects : ${projects.absolutePath}")
    println("  terminal : ${app.terminal.shells.filter { it.supported }.joinToString { it.label }}")
    if ("--no-window" in opts || "--headless" in opts) return
    val window = AppWindow.open(url)
    if (window != null) {
        println("  window   : ${window.info()} (close it to quit)")
        window.process.waitFor()
        println("Window closed — stopping Mochi IDE.")
        app.terminal.shutdown()
        server.stop(0)
        kotlin.system.exitProcess(0)
    }
}

fun stopServerOnPort(port: Int): Boolean {
    val isWindows = System.getProperty("os.name").lowercase().startsWith("windows")
    return if (isWindows) {
        val listening = runCatching {
            ProcessBuilder("netstat", "-ano", "-p", "TCP").redirectErrorStream(true).start()
                .inputStream.bufferedReader().use { it.readText() }
                .lines().filter { Regex(":$port\\s").containsMatchIn(it) && it.contains("LISTENING", true) }
                .mapNotNull { line -> line.trim().split(Regex("\\s+")).lastOrNull()?.takeIf { it.toIntOrNull() != null } }
                .distinct()
        }.getOrDefault(emptyList())
        listening.any { pid ->
            runCatching { ProcessBuilder("taskkill", "/PID", pid, "/F").start().waitFor() == 0 }.getOrDefault(false)
        }
    } else {
        val pid = runCatching {
            ProcessBuilder("lsof", "-t", "-i", ":$port").redirectErrorStream(true).start()
                .inputStream.bufferedReader().use { it.readText() }.trim().lineSequence().firstOrNull()
        }.getOrNull()
        pid != null && runCatching { ProcessBuilder("kill", pid).start().waitFor() == 0 }.getOrDefault(false)
    }
}

class App(val frontend: Frontend, val workspace: Workspace, val terminal: Terminal) {    private val engineStatus = linkedMapOf<String, Any?>(
        "available" to false, "version" to "Mochi IDE v$VERSION (Kotlin server)", "binaryPath" to "",
        "error" to "mbjs is not bundled in the single-binary server"
    )

    private fun query(ex: HttpExchange): Map<String, String> =
        (ex.requestURI.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
            val k = it.substringBefore('=')
            URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
        }

    private fun body(ex: HttpExchange): Map<String, Any?> =
        runCatching { Json.parse(ex.requestBody.readBytes().toString(Charsets.UTF_8)).asMap() }.getOrDefault(emptyMap())

    private fun send(ex: HttpExchange, status: Int, bytes: ByteArray, type: String, cache: String = "no-cache") {
        ex.responseHeaders.add("Content-Type", type)
        ex.responseHeaders.add("Cache-Control", cache)
        if (ex.requestMethod == "HEAD") { ex.sendResponseHeaders(status, -1); ex.close(); return }
        ex.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
        ex.responseBody.use { it.write(bytes) }
    }

    private fun json(ex: HttpExchange, v: Any?, status: Int = 200) =
        send(ex, status, Json.stringify(v).toByteArray(Charsets.UTF_8), "application/json; charset=utf-8", "no-store")

    fun handle(ex: HttpExchange) {
        try {
            route(ex)
        } catch (t: Throwable) {
            runCatching { json(ex, mapOf("ok" to false, "error" to (t.message ?: t.toString())), 500) }
        } finally {
            ex.close()
        }
    }

    private fun route(ex: HttpExchange) {
        val method = ex.requestMethod.uppercase()
        val path = URLDecoder.decode(ex.requestURI.rawPath, "UTF-8")
        val q = query(ex)
        val cwd = workspace.state()["diskWorkspaceRoot"]?.toString()?.takeIf { it.isNotEmpty() }?.let(::File) ?: workspace.projectsRoot

        when {
            path == "/" -> send(ex, 200, frontend.html(linkedMapOf(
                "workspace" to workspace.state(), "engineStatus" to engineStatus,
                "hotspot" to mapOf("role" to "owner", "enabled" to false)
            )).toByteArray(Charsets.UTF_8), "text/html; charset=utf-8", "no-store")
            path == "/favicon.svg" || path == "/favicon.ico" -> send(ex, 200, Frontend.FAVICON.toByteArray(), "image/svg+xml", "public, max-age=86400")
            path == "/healthz" -> json(ex, mapOf("ok" to true, "stack" to "Mochi IDE Kotlin server"))

            path == "/api/version" -> json(ex, linkedMapOf("ok" to true, "name" to "Mochi IDE", "backend" to "kotlin") + frontend.info())
            path == "/api/cache/flush" && method == "POST" -> json(ex, frontend.flush())
            path == "/api/engine/status" -> json(ex, engineStatus)
            path == "/api/git/availability" -> json(ex, gitAvailability())

            path == "/api/workspace" && method == "GET" -> json(ex, workspace.state())
            path == "/api/workspace/files" && method == "PUT" -> {
                val b = body(ex)
                val key = b.str("key"); val content = b["content"] as? String
                if (key == null || content == null) json(ex, mapOf("error" to "Both `key` and string `content` are required."), 400)
                else workspace.updateFile(key, content)?.let { json(ex, mapOf("key" to key, "file" to it)) }
                    ?: json(ex, mapOf("error" to "File '$key' not found."), 404)
            }
            path == "/api/workspace/files" && method == "POST" ->
                workspace.createFile(body(ex).str("path"))?.let { json(ex, it, 201) } ?: json(ex, mapOf("error" to "A valid file path is required."), 400)
            path.startsWith("/api/workspace/files/") && method == "DELETE" -> deleteResult(ex, workspace.delete(path.removePrefix("/api/workspace/files/")))
            path == "/api/workspace/file" && method == "DELETE" -> deleteResult(ex, q["key"]?.let { workspace.delete(it) } ?: false)
            path == "/api/workspace/files/rename" && method == "PUT" -> {
                val b = body(ex)
                workspace.rename(b.str("key") ?: "", b.str("newPath") ?: "")?.let { json(ex, it) }
                    ?: json(ex, mapOf("error" to "Cannot rename '${b.str("key")}'."), 400)
            }
            path == "/api/workspace/folders" && method == "POST" ->
                workspace.createFolder(body(ex).str("path"))?.let { json(ex, it, 201) } ?: json(ex, mapOf("error" to "A valid folder path is required."), 400)
            path == "/api/workspace/setup" && method == "POST" -> json(ex, workspace.applySetup(body(ex)))
            path == "/api/workspace/project" && method == "POST" -> json(ex, workspace.createProject(body(ex)))
            path == "/api/workspace/project/load" && method == "POST" ->
                workspace.loadProject(body(ex))?.let { json(ex, it) } ?: json(ex, mapOf("error" to "Project not found."), 404)
            path == "/api/workspace/project/close" && method == "POST" -> json(ex, workspace.closeProject())
            path == "/api/workspace/browse-folders" -> json(ex, workspace.listDirectories(q["path"]))
            path == "/api/workspace/open-folder" && method == "POST" -> {
                val folder = body(ex).str("folderPath")
                if (folder.isNullOrEmpty()) json(ex, mapOf("error" to "folderPath is required."), 400)
                else runCatching { workspace.openFolder(folder) }
                    .onSuccess { json(ex, mapOf("ok" to true, "workspace" to it)) }
                    .onFailure { json(ex, mapOf("ok" to false, "error" to it.message), 400) }
            }
            path == "/api/workspace/read-disk-file" ->
                workspace.readDiskFile(q["path"])?.let { json(ex, it) } ?: json(ex, mapOf("error" to "File not found or unreadable."), 404)

            path == "/api/terminal/profiles" -> json(ex, mapOf("ok" to true, "profiles" to terminal.profiles()))
            path == "/api/terminal/exec" && method == "POST" -> json(ex, terminal.exec(body(ex), cwd))
            path == "/api/terminal/mbjs/start" && method == "POST" -> json(ex, terminal.start(body(ex), cwd))
            path == "/api/terminal/mbjs/send" && method == "POST" -> json(ex, terminal.send(body(ex)))
            path == "/api/terminal/mbjs/poll" && method == "POST" -> json(ex, terminal.poll(body(ex)))
            path == "/api/terminal/mbjs/attach" && method == "POST" -> json(ex, terminal.attach(body(ex)))
            path == "/api/terminal/mbjs/resize" && method == "POST" -> json(ex, mapOf("ok" to true))
            path == "/api/terminal/mbjs/stop" && method == "POST" -> json(ex, terminal.stop(body(ex)))
            path == "/api/terminal/mbjs/status" -> json(ex, mapOf("ok" to true, "available" to true, "backend" to "kotlin"))

            path.startsWith("/api/") -> json(ex, mapOf("error" to "API endpoint not found ($method $path) in the Kotlin server."), 404)
            else -> {
                val data = frontend.read(path)
                if (data == null) json(ex, mapOf("error" to "Not Found", "path" to path), 404)
                else send(ex, 200, data, Frontend.mime(path), if (q.containsKey("v")) "public, max-age=31536000, immutable" else "no-cache")
            }
        }
    }

    private fun deleteResult(ex: HttpExchange, ok: Boolean) =
        if (ok) json(ex, mapOf("ok" to true)) else json(ex, mapOf("error" to "Cannot delete missing file or folder."), 400)

    private fun gitAvailability(): Map<String, Any?> = runCatching {
        val p = ProcessBuilder("git", "--version").redirectErrorStream(true).start()
        val out = p.inputStream.readBytes().toString(Charsets.UTF_8).trim()
        mapOf("ok" to (p.waitFor() == 0), "available" to (p.exitValue() == 0), "version" to out)
    }.getOrDefault(mapOf("ok" to false, "available" to false, "version" to ""))
}

/** The IDE window: the operating system's own Chromium engine in app mode (no Electron). */
class AppWindow(val process: Process, private val engine: String) {
    fun info() = engine

    companion object {
        private val os = System.getProperty("os.name").lowercase()

        private fun candidates(): List<Pair<String, String>> {
            val e = { k: String -> System.getenv(k) ?: "" }
            return when {
                os.startsWith("windows") -> listOf(
                    "${e("ProgramFiles(x86)")}\\Microsoft\\Edge\\Application\\msedge.exe" to "Microsoft Edge (Chromium / WebView2 engine)",
                    "${e("ProgramFiles")}\\Microsoft\\Edge\\Application\\msedge.exe" to "Microsoft Edge (Chromium / WebView2 engine)",
                    "${e("LOCALAPPDATA")}\\Microsoft\\Edge\\Application\\msedge.exe" to "Microsoft Edge (Chromium / WebView2 engine)",
                    "${e("ProgramFiles")}\\Google\\Chrome\\Application\\chrome.exe" to "Google Chrome",
                    "${e("LOCALAPPDATA")}\\Google\\Chrome\\Application\\chrome.exe" to "Google Chrome"
                )
                os.contains("mac") -> listOf(
                    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" to "Microsoft Edge",
                    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" to "Google Chrome",
                    "/Applications/Chromium.app/Contents/MacOS/Chromium" to "Chromium"
                )
                else -> listOf("chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge", "microsoft-edge-stable")
                    .flatMap { n -> (System.getenv("PATH") ?: "").split(':').map { "$it/$n" to n } }
            }
        }

        fun open(url: String): AppWindow? {
            val profile = File(
                if (os.startsWith("windows")) (System.getenv("LOCALAPPDATA") ?: System.getProperty("user.home")) else System.getProperty("user.home"),
                if (os.startsWith("windows")) "MochiIDE\\window" else ".local/share/mochi-ide/window"
            ).apply { mkdirs() }
            for ((exe, name) in candidates()) {
                if (!File(exe).canExecute()) continue
                // A separate profile makes it a real app window: its own process (so we know when it
                // closes), no tabs/omnibox, its own storage for the IDE's chats and layout.
                val p = runCatching {
                    ProcessBuilder(exe, "--app=$url", "--user-data-dir=${profile.absolutePath}", "--no-first-run",
                        "--no-default-browser-check", "--window-size=1400,900").start()
                }.getOrNull() ?: continue
                return AppWindow(p, name)
            }
            // No Chromium engine: default browser (server keeps running until Ctrl+C).
            val fallback = when {
                os.startsWith("windows") -> listOf("rundll32", "url.dll,FileProtocolHandler", url)
                os.contains("mac") -> listOf("open", url)
                else -> listOf("xdg-open", url)
            }
            runCatching { ProcessBuilder(fallback).start() }
            println("  window   : default browser (press Ctrl+C to quit)")
            return null
        }
    }
}
