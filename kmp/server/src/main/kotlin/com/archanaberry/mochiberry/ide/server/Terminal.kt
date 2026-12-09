package com.archanaberry.mochiberry.ide.server

import java.io.File
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Terminal backend of the Kotlin server. Same HTTP contract as the mbjs / Node servers
 * (/api/terminal/mbjs/start|send|poll|attach|resize|stop, /api/terminal/exec, /api/terminal/profiles).
 *
 * Windows: cmd, Windows PowerShell, PowerShell 7, Git Bash and WSL — no proot needed.
 * Linux / macOS: bash, zsh, sh.
 *
 * Where a real PTY is available it is used (`script` on Linux/macOS and inside WSL), so TUIs,
 * colours and line editing work natively. Shells on plain pipes (cmd, PowerShell, Git Bash) get a
 * small server-side line discipline: echo, backspace, Enter, Ctrl+C (kills the running command)
 * and a prompt, so they behave like a terminal in xterm.js.
 */
class Terminal {
    private val isWin = System.getProperty("os.name").lowercase().startsWith("windows")
    private val isMac = System.getProperty("os.name").lowercase().contains("mac")
    private val sessions = ConcurrentHashMap<String, Session>()
    private val seq = AtomicInteger()
    private val bootId = java.lang.Long.toString(System.currentTimeMillis(), 36)

    data class Shell(
        val id: String, val label: String, val title: String, val icon: String,
        val command: List<String>, val pty: Boolean, val promptCmd: String? = null,
        val supported: Boolean = true, val reason: String = "",
        /** Line ending sent to the shell: CRLF for cmd / PowerShell, LF for bash (Git Bash, WSL). */
        val newline: String = "\n"
    )

    private fun env(k: String) = System.getenv(k) ?: ""
    private fun firstFile(vararg paths: String): String? = paths.firstOrNull { it.isNotEmpty() && File(it).isFile }
    private fun onPath(name: String): String? {
        val exts = if (isWin) listOf(".exe", ".cmd", ".bat", "") else listOf("")
        for (dir in env("PATH").split(File.pathSeparatorChar)) for (e in exts) {
            val f = File(dir, name + e)
            if (f.isFile && f.canExecute()) return f.absolutePath
        }
        return null
    }

    private val scriptBin: String? by lazy { if (isWin) null else onPath("script") }
    /** WSL probe: null = no distribution installed, true = `script` available (real PTY), false = pipes. */
    private val wslPty: Boolean? by lazy {
        if (!isWin) null else runCatching {
            val p = ProcessBuilder("wsl.exe", "-e", "sh", "-c", "command -v script >/dev/null 2>&1 && echo MOCHI_PTY || echo MOCHI_PIPE")
                .redirectErrorStream(true).start()
            val out = String(p.inputStream.readBytes(), Charsets.UTF_8)
            p.waitFor(10, TimeUnit.SECONDS)
            when {
                "MOCHI_PTY" in out -> true
                "MOCHI_PIPE" in out -> false
                else -> null
            }
        }.getOrNull()
    }

    private fun ptyWrap(shell: String): List<String> = when {
        scriptBin == null -> listOf(shell, "-i")
        isMac -> listOf(scriptBin!!, "-q", "/dev/null", shell, "-il")
        else -> listOf(scriptBin!!, "-q", "-e", "-c", "$shell -il", "/dev/null")
    }

    val shells: List<Shell> by lazy {
        val list = ArrayList<Shell>()
        if (isWin) {
            val winDir = env("SystemRoot").ifEmpty { "C:\\Windows" }
            val cmd = firstFile(env("COMSPEC"), "$winDir\\System32\\cmd.exe") ?: "cmd.exe"
            // /Q: cmd does not echo the typed line (the line discipline does); it prints its own prompt.
            list += Shell("cmd", "cmd.exe", "Command Prompt", "🪟", listOf(cmd, "/Q", "/K", "chcp 65001>nul"), false, newline = "\r\n")
            val psPrompt = "Write-Host -NoNewline (\"PS \" + (Get-Location).Path + \"> \")"
            firstFile("$winDir\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")?.let {
                list += Shell("powershell", "powershell.exe", "Windows PowerShell", "💠",
                    listOf(it, "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "-"), false,
                    promptCmd = psPrompt, newline = "\r\n")
            }
            (firstFile("C:\\Program Files\\PowerShell\\7\\pwsh.exe") ?: onPath("pwsh"))?.let {
                list += Shell("pwsh", "pwsh.exe", "PowerShell 7", "🔷", listOf(it, "-NoLogo", "-NoProfile", "-Command", "-"), false,
                    promptCmd = psPrompt, newline = "\r\n")
            }
            val gitBash = firstFile(
                "C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
                "C:\\Program Files (x86)\\Git\\bin\\bash.exe", env("LOCALAPPDATA") + "\\Programs\\Git\\bin\\bash.exe"
            )
            list += if (gitBash != null) Shell("gitbash", "git-bash", "Git Bash", "🌿", listOf(gitBash, "--login", "-i"), false)
            else Shell("gitbash", "git-bash", "Git Bash", "🌿", emptyList(), false, supported = false, reason = "Git for Windows not installed")
            val wsl = firstFile("$winDir\\System32\\wsl.exe")
            val wslMode = if (wsl != null) wslPty else null
            list += if (wsl != null && wslMode != null) {
                val cmdLine = if (wslMode) listOf(wsl, "-e", "script", "-q", "-e", "-c", "bash -il || sh -il", "/dev/null")
                else listOf(wsl, "-e", "sh", "-c", "exec bash -i 2>&1 || exec sh -i")
                Shell("wsl", "wsl.exe", "Windows Subsystem for Linux", "🐧", cmdLine, wslMode)
            } else if (wsl != null) {
                Shell("wsl", "wsl.exe", "Windows Subsystem for Linux", "🐧", emptyList(), false, supported = false,
                    reason = "No WSL distribution installed (run: wsl --install)")
            } else Shell("wsl", "wsl.exe", "Windows Subsystem for Linux", "🐧", emptyList(), false, supported = false, reason = "WSL not installed")
        } else {
            for ((id, path, title, icon) in listOf(
                listOf("bash", "/bin/bash", "GNU Bash", "🐚"), listOf("zsh", "/bin/zsh", "Z shell", "⚡"), listOf("sh", "/bin/sh", "POSIX Shell", "\$_")
            )) {
                val p = firstFile(path) ?: onPath(id) ?: continue
                list += Shell(id, id, title, icon, ptyWrap(p), scriptBin != null)
            }
        }
        list
    }

    private val defaultShell: Shell get() = shells.first { it.supported }

    fun profiles(): List<Map<String, Any?>> = listOf<Map<String, Any?>>(
        linkedMapOf("id" to "mbjs", "label" to "mbjs", "title" to "MochiBerry Engine REPL", "icon" to "⚡", "kind" to "pty",
            "executable" to "", "args" to "", "supported" to false, "reason" to "Use the mbjs IDE server for the mbjs REPL"),
        linkedMapOf("id" to "mochicode", "label" to "mochicode", "title" to "MochiCode IDE Inspector Shell", "icon" to "🍓", "kind" to "ide",
            "executable" to "mochicode", "args" to "", "supported" to true, "reason" to "")
    ) + shells.map {
        linkedMapOf("id" to it.id, "label" to it.label, "title" to it.title, "icon" to it.icon, "kind" to "pty",
            "executable" to (it.command.firstOrNull() ?: ""), "args" to "", "supported" to it.supported, "reason" to it.reason)
    }

    private inner class Session(val id: String, val shell: Shell, val process: Process) {
        val buffer = StringBuffer()
        val replay = StringBuilder()
        @Volatile var exitCode: Int? = null
        @Volatile var lastSeen = System.currentTimeMillis()
        val line = StringBuilder()
        var escape = 0
        val lock = Object()
        val alive: Boolean get() = process.isAlive

        fun emit(text: String) {
            if (text.isEmpty()) return
            val out = if (shell.pty) text else text.replace("\r\n", "\n").replace("\n", "\r\n")
            synchronized(lock) {
                buffer.append(out)
                replay.append(out)
                if (replay.length > 200_000) replay.delete(0, replay.length - 200_000)
                lock.notifyAll()
            }
        }

        fun pump(input: InputStream) = Thread {
            val buf = ByteArray(8192)
            val dec = Charsets.UTF_8.newDecoder()
            val bb = java.nio.ByteBuffer.allocate(16384)
            val cb = java.nio.CharBuffer.allocate(16384)
            runCatching {
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    bb.put(buf, 0, n); bb.flip()
                    dec.decode(bb, cb, false)
                    bb.compact(); cb.flip()
                    emit(cb.toString()); cb.clear()
                }
            }
            if (!process.isAlive) {
                exitCode = runCatching { process.exitValue() }.getOrNull()
                synchronized(lock) { lock.notifyAll() }
            }
        }.apply { isDaemon = true; start() }

        fun write(s: String) = runCatching {
            process.outputStream.write(s.toByteArray(Charsets.UTF_8))
            process.outputStream.flush()
        }

        fun prompt() { shell.promptCmd?.let { write(it + shell.newline) } }

        /** Raw keys from xterm.js -> PTY directly, or through the line discipline for pipes. */
        fun input(data: String) {
            if (shell.pty) { write(data); return }
            for (ch in data) {
                if (escape > 0) { // swallow ANSI sequences (arrows etc.) that pipes can't use
                    if (escape == 1) escape = if (ch == '[' || ch == 'O') 2 else 0
                    else if (ch in '@'..'~') escape = 0
                    continue
                }
                when (ch) {
                    '\u001b' -> escape = 1
                    '\r', '\n' -> {
                        emit("\r\n")
                        write(line.toString() + shell.newline)
                        line.setLength(0)
                        prompt()
                    }
                    '\u007f', '\b' -> if (line.isNotEmpty()) { line.setLength(line.length - 1); emit("\b \b") }
                    '\u0003' -> { // Ctrl+C: stop what the shell is running, keep the shell
                        emit("^C\r\n")
                        line.setLength(0)
                        process.descendants().forEach { it.destroyForcibly() }
                        prompt()
                    }
                    '\u0004' -> if (line.isEmpty()) runCatching { process.outputStream.close() }
                    '\t' -> { line.append("    "); emit("    ") }
                    else -> if (ch >= ' ') { line.append(ch); emit(ch.toString()) }
                }
            }
        }

        fun take(): Map<String, Any?> {
            lastSeen = System.currentTimeMillis()
            val data = synchronized(lock) { buffer.toString().also { buffer.setLength(0) } }
            if (!alive && exitCode == null) exitCode = runCatching { process.exitValue() }.getOrNull()
            return linkedMapOf("ok" to true, "sessionId" to id, "data" to data, "alive" to alive, "exitCode" to exitCode,
                "pty" to shell.pty, "shell" to shell.id)
        }

        fun waitData(ms: Long) {
            if (ms <= 0) return
            synchronized(lock) { if (buffer.isEmpty() && alive) lock.wait(ms.coerceAtMost(2000)) }
        }
    }

    private fun reap() {
        val now = System.currentTimeMillis()
        for ((id, s) in sessions) {
            if ((!s.alive && now - s.lastSeen > 60_000) || now - s.lastSeen > 10 * 60_000) {
                killTree(s.process)
                sessions.remove(id)
            }
        }
    }

    private fun killTree(p: Process) {
        p.descendants().forEach { it.destroyForcibly() }
        p.destroyForcibly()
    }

    fun start(body: Map<String, Any?>, defaultCwd: File): Map<String, Any?> {
        reap()
        if (sessions.size >= 24) return mapOf("ok" to false, "error" to "Too many terminals (24). Close some first.", "alive" to false)
        val wanted = (body.str("shell") ?: "").lowercase()
        val shell = shells.firstOrNull { it.id == wanted && it.supported } ?: defaultShell
        val cwd = body.str("cwd")?.let(::File)?.takeIf { it.isDirectory } ?: defaultCwd
        val cols = body.int("cols", 100)
        val rows = body.int("rows", 28)
        val pb = ProcessBuilder(shell.command).directory(cwd).redirectErrorStream(true)
        pb.environment().apply {
            put("TERM", "xterm-256color"); put("COLORTERM", "truecolor")
            put("COLUMNS", cols.toString()); put("LINES", rows.toString())
            if (shell.id == "gitbash") put("CHERE_INVOKING", "1") // stay in cwd
        }
        val process = pb.start()
        val id = "kt-$bootId-${seq.incrementAndGet()}"
        val s = Session(id, shell, process)
        sessions[id] = s
        s.pump(process.inputStream)
        s.prompt()
        // Wait for the shell's first output (its prompt) so typed keys never appear before it.
        // PowerShell and Git Bash (--login) can take a few seconds on their first start.
        val deadline = System.currentTimeMillis() + 6000
        while (s.alive && synchronized(s.lock) { s.buffer.isEmpty() } && System.currentTimeMillis() < deadline) s.waitData(250)
        if (!shell.pty) s.waitData(120) // let the rest of the prompt line arrive
        if (shell.pty && !isWin) {
            // Only once the shell is reading: input typed ahead of bash/zsh start-up is dropped by
            // readline on macOS (BSD `script`), which lost the first command.
            s.waitData(300)
            s.write("stty cols $cols rows $rows 2>/dev/null; clear\n")
            s.waitData(300)
        }
        return s.take()
    }

    fun send(body: Map<String, Any?>): Map<String, Any?> {
        val s = sessions[body.str("sessionId") ?: ""] ?: return mapOf("ok" to false, "error" to "Unknown terminal session", "alive" to false)
        val data = body.str("data") ?: body.str("input")?.let { "$it\r" } ?: ""
        if (data.isNotEmpty() && s.alive) s.input(data)
        s.waitData(30)
        return s.take()
    }

    fun poll(body: Map<String, Any?>): Map<String, Any?> {
        val s = sessions[body.str("sessionId") ?: ""] ?: return mapOf("ok" to false, "error" to "Unknown terminal session", "alive" to false)
        s.waitData(body.int("waitMs", 0).toLong())
        return s.take()
    }

    fun attach(body: Map<String, Any?>): Map<String, Any?> {
        val s = sessions[body.str("sessionId") ?: ""] ?: return mapOf("ok" to false, "error" to "Unknown terminal session", "alive" to false)
        val replay = synchronized(s.lock) { s.buffer.setLength(0); s.replay.toString() }
        s.lastSeen = System.currentTimeMillis()
        return linkedMapOf("ok" to true, "sessionId" to s.id, "data" to replay, "alive" to s.alive, "exitCode" to s.exitCode)
    }

    fun stop(body: Map<String, Any?>): Map<String, Any?> {
        sessions.remove(body.str("sessionId") ?: "")?.let { killTree(it.process) }
        return mapOf("ok" to true)
    }

    fun exec(body: Map<String, Any?>, defaultCwd: File): Map<String, Any?> {
        val command = body.str("command")?.trim().orEmpty()
        if (command.isEmpty()) return mapOf("ok" to false, "error" to "command is required")
        val cwd = body.str("cwd")?.let(::File)?.takeIf { it.isDirectory } ?: defaultCwd
        val timeout = body.int("timeoutMs", 60_000).toLong()
        val started = System.currentTimeMillis()
        val argv = if (isWin) listOf(env("COMSPEC").ifEmpty { "cmd.exe" }, "/d", "/s", "/c", command) else listOf("/bin/sh", "-c", command)
        val p = ProcessBuilder(argv).directory(cwd).redirectErrorStream(true).start()
        p.outputStream.close()
        val out = StringBuffer()
        val reader = Thread { runCatching { out.append(p.inputStream.readBytes().toString(Charsets.UTF_8)) } }.apply { isDaemon = true; start() }
        val finished = p.waitFor(timeout, TimeUnit.MILLISECONDS)
        if (!finished) killTree(p)
        reader.join(2000)
        var output = out.toString()
        if (output.length > 512 * 1024) output = output.take(512 * 1024) + "\n[output truncated]"
        val code = if (finished) p.exitValue() else 124
        return linkedMapOf("ok" to (code == 0), "exitCode" to code, "output" to output + if (finished) "" else "\n[timed out]",
            "durationMs" to (System.currentTimeMillis() - started), "timedOut" to !finished)
    }

    fun shutdown() = sessions.values.forEach { killTree(it.process) }
}
