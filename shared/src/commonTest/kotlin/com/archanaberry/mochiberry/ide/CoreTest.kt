package com.archanaberry.mochiberry.ide

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CoreTest {
    @Test
    fun versionComesFromGradle() {
        // generated from gradle.properties (mochi.version): "0.0.4_alpha", CI may add "-ci<run>"
        assertTrue(Regex("""^\d+\.\d+\.\d+(_[a-z]+)?(-ci\d+)?$""").matches(MochiIde.version), MochiIde.version)
    }

    @Test
    fun terminalPlanPerPlatform() {
        assertIs<TerminalPlan.NativeShell>(planTerminal(HostPlatform(OsFamily.WINDOWS, CpuArch.X86_64)))
        assertIs<TerminalPlan.NativeShell>(planTerminal(HostPlatform(OsFamily.LINUX, CpuArch.AARCH64)))
        assertIs<TerminalPlan.NativeShell>(planTerminal(HostPlatform(OsFamily.MACOS, CpuArch.AARCH64)))
        val android = planTerminal(HostPlatform(OsFamily.ANDROID, CpuArch.AARCH64))
        assertIs<TerminalPlan.ProotAlpine>(android)
        assertEquals(CpuArch.AARCH64, android.arch)
        assertIs<TerminalPlan.Remote>(planTerminal(HostPlatform(OsFamily.IOS, CpuArch.AARCH64)))
        assertIs<TerminalPlan.Unsupported>(planTerminal(HostPlatform(OsFamily.ANDROID, CpuArch.UNKNOWN)))
    }

    @Test
    fun serverPlanPerPlatform() {
        assertEquals(ServerPlan.Mbjs(), planServer(HostPlatform(OsFamily.WINDOWS, CpuArch.X86_64), mbjsAvailable = true))
        assertEquals(ServerPlan.Node(), planServer(HostPlatform(OsFamily.LINUX, CpuArch.X86_64), mbjsAvailable = false))
        assertEquals(ServerPlan.Mbjs(MochiIde.ANDROID_PORT, insideAlpine = true), planServer(HostPlatform(OsFamily.ANDROID, CpuArch.AARCH64), mbjsAvailable = false))
        assertEquals(ServerPlan.RemoteOnly, planServer(HostPlatform(OsFamily.IOS, CpuArch.AARCH64), mbjsAvailable = false))
    }

    @Test
    fun archParsing() {
        assertEquals(CpuArch.AARCH64, CpuArch.parse("arm64-v8a"))
        assertEquals(CpuArch.X86_64, CpuArch.parse("amd64"))
        assertEquals(CpuArch.ARMV7, CpuArch.parse("armeabi-v7a"))
        assertEquals(CpuArch.UNKNOWN, CpuArch.parse("mips"))
    }

    private val sampleYaml = """
        ---
        -
          title: "Netboot"
          flavor: alpine-netboot
          file: alpine-netboot-3.23.0-aarch64.tar.gz
          sha256: 1111111111111111111111111111111111111111111111111111111111111111
        - title: "Mini root filesystem" # comment
          desc: "Minimal root filesystem."
          branch: v3.23
          arch: aarch64
          version: 3.23.0
          flavor: alpine-minirootfs
          file: alpine-minirootfs-3.23.0-aarch64.tar.gz
          iso: alpine-minirootfs-3.23.0-aarch64.tar.gz
          size: 3871521
          sha256: ABCDEFabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123
    """.trimIndent()

    @Test
    fun parsesMinirootfsEntry() {
        val a = assertNotNull(AlpineRelease.parseMinirootfs(sampleYaml))
        assertEquals("alpine-minirootfs-3.23.0-aarch64.tar.gz", a.file)
        assertEquals("3.23.0", a.version)
        assertEquals("aarch64", a.arch)
        assertEquals(3871521L, a.size)
        assertEquals("abcdefabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123", a.sha256)
        assertEquals(
            "https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/aarch64/alpine-minirootfs-3.23.0-aarch64.tar.gz",
            a.url()
        )
        assertTrue(a.size < 10L * 1024 * 1024, "minirootfs download stays far below 10 MB")
    }

    @Test
    fun rejectsUnsafeOrMissingEntries() {
        assertNull(AlpineRelease.parseMinirootfs("- flavor: alpine-netboot\n  file: x.tar.gz\n"))
        val traversal = sampleYaml.replace("file: alpine-minirootfs-3.23.0-aarch64.tar.gz", "file: ../../evil.tar.gz")
        assertNull(AlpineRelease.parseMinirootfs(traversal))
        val badSha = sampleYaml.replace("sha256: ABCDEF", "sha256: XYZ")
        assertNull(AlpineRelease.parseMinirootfs(badSha))
    }

    @Test
    fun firstBootNeverInstallsNode() {
        val s = AlpineRelease.firstBootScript()
        assertTrue("git" in s && "apk add" in s)
        assertFalse("nodejs" in s || "npm" in s, "MochiBerry replaces Node.js in the rootfs")
        assertEquals("usr/bin/mbjs", AlpineRelease.MBJS_IN_ROOTFS)
    }

    @Test
    fun prootArgvRunsShellInsideRootfs() {
        val layout = ProotLayout(
            prootBinary = "/data/app/lib/arm64/libproot.so",
            loader = "/data/app/lib/arm64/libproot-loader.so",
            rootfs = "/data/data/com.archanaberry.mochiberry.ide/files/alpine",
            tmpDir = "/data/data/com.archanaberry.mochiberry.ide/cache/proot",
            libDir = "/data/data/com.archanaberry.mochiberry.ide/files/lib",
            binds = listOf("/sdcard" to "/sdcard", "/data/data/com.archanaberry.mochiberry.ide/files/projects" to "/root/projects")
        )
        val argv = Proot.argv(layout)
        assertEquals(layout.prootBinary, argv.first())
        assertTrue(argv.containsAll(listOf("--kill-on-exit", "--link2symlink", "-0")))
        assertEquals(layout.rootfs, argv[argv.indexOf("-r") + 1])
        assertTrue("/sdcard" in argv && "/data/data/com.archanaberry.mochiberry.ide/files/projects:/root/projects" in argv)
        assertEquals(listOf("/bin/sh", "-l"), argv.takeLast(2))
        val env = Proot.env(layout)
        assertEquals(layout.loader, env["PROOT_LOADER"])
        assertFalse("PROOT_NO_SECCOMP" in env, "seccomp acceleration must stay enabled")
    }

    @Test
    fun remoteHostParsing() {
        val lobby = assertNotNull(RemoteHost.parse("192.168.43.1"))
        assertEquals("http://192.168.43.1:9000", lobby.baseUrl)
        assertTrue(lobby.isLobby)
        assertEquals("http://192.168.43.1:9003/", RemoteHost.parse("http://192.168.43.1:9003/ide?x=1")!!.url())
        assertEquals("https://mochi.local:8080", RemoteHost.parse("https://Mochi.local:8080")!!.baseUrl)
        assertEquals("http://[fe80::1]:9000", RemoteHost.parse("[fe80::1]")!!.baseUrl)
        assertNull(RemoteHost.parse("ftp://host"))
        assertNull(RemoteHost.parse("user:pw@host:9000"))
        assertNull(RemoteHost.parse("host:99999"))
        assertNull(RemoteHost.parse("   "))
    }
}
