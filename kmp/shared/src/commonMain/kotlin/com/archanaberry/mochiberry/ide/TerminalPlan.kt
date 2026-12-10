package com.archanaberry.mochiberry.ide

/**
 * How a host provides the integrated terminal.
 *
 *  - Desktop (Windows / Linux / macOS): the OS shell, through the IDE server
 *    (ConPTY on Windows via mbjs, `script` PTY on Linux/macOS via the Node backend).
 *  - Android: no usable shell for users, so a tiny Alpine Linux userland (minirootfs, ~3 MB
 *    download, ~10 MB on disk) runs under proot (no root needed), with MochiBerry (mbjs, mbjsc,
 *    cmochi) built in as the system JavaScript runtime. `apk add` grows it on demand.
 *  - iOS: Apple's sandbox forbids exec()/ptrace(), so proot cannot run. The app connects to a
 *    Mochi IDE on a PC or Android device over the hotspot (port 9000+) and uses its terminal.
 */
sealed interface TerminalPlan {
    val summary: String

    data class NativeShell(val shells: List<String>) : TerminalPlan {
        override val summary get() = "Native shell (${shells.joinToString()})"
    }

    data class ProotAlpine(val arch: CpuArch, val branch: String = AlpineRelease.DEFAULT_BRANCH) : TerminalPlan {
        override val summary get() = "Alpine Linux ($branch, ${arch.alpine}) under proot"
    }

    data class Remote(val reason: String) : TerminalPlan {
        override val summary get() = "Remote terminal: $reason"
    }

    data class Unsupported(val reason: String) : TerminalPlan {
        override val summary get() = "No terminal: $reason"
    }
}

fun planTerminal(host: HostPlatform): TerminalPlan = when (host.os) {
    OsFamily.WINDOWS -> TerminalPlan.NativeShell(listOf("cmd", "powershell", "mbjs"))
    OsFamily.LINUX -> TerminalPlan.NativeShell(listOf("bash", "sh", "node"))
    OsFamily.MACOS -> TerminalPlan.NativeShell(listOf("zsh", "bash", "node"))
    OsFamily.ANDROID ->
        if (host.arch == CpuArch.UNKNOWN) TerminalPlan.Unsupported("unknown CPU architecture")
        else TerminalPlan.ProotAlpine(host.arch)
    OsFamily.IOS -> TerminalPlan.Remote("iOS does not allow running a local shell; connect to a Mochi IDE host")
    OsFamily.UNKNOWN -> TerminalPlan.Unsupported("unknown operating system")
}

/** Which IDE server a host runs locally (iOS runs none: it is a client of a remote host). */
sealed interface ServerPlan {
    data class Mbjs(val port: Int = MochiIde.OWNER_PORT, val insideAlpine: Boolean = false) : ServerPlan
    data class Node(val port: Int = MochiIde.NODE_PORT, val insideAlpine: Boolean = false) : ServerPlan
    data object RemoteOnly : ServerPlan
}

fun planServer(host: HostPlatform, mbjsAvailable: Boolean): ServerPlan = when (host.os) {
    OsFamily.WINDOWS -> if (mbjsAvailable) ServerPlan.Mbjs() else ServerPlan.Node()
    OsFamily.LINUX, OsFamily.MACOS -> if (mbjsAvailable) ServerPlan.Mbjs() else ServerPlan.Node()
    // the Alpine rootfs ships MochiBerry instead of Node.js
    OsFamily.ANDROID -> ServerPlan.Mbjs(MochiIde.ANDROID_PORT, insideAlpine = true)
    OsFamily.IOS, OsFamily.UNKNOWN -> ServerPlan.RemoteOnly
}
