package com.archanaberry.mochiberry.ide.server

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ServerTest {
    @Test
    fun jsonRoundTrip() {
        val v = Json.parse("""{"a":[1,2.5,"x\n\"yé"],"b":{"c":true,"d":null}}""").asMap()
        assertEquals(listOf(1L, 2.5, "x\n\"yé"), v["a"])
        assertEquals(mapOf("c" to true, "d" to null), v["b"])
        assertEquals("""{"k":"<\/script>","n":3,"f":1.5,"l":[true,null]}""".replace("\\/", "/"),
            Json.stringify(linkedMapOf("k" to "</script>", "n" to 3, "f" to 1.5, "l" to listOf(true, null))))
    }

    @Test
    fun workspaceMirrorsTheNodeBackend() {
        val root = Files.createTempDirectory("mochi-ws").toFile()
        try {
            val ws = Workspace(File(root, "projects"))
            val created = ws.createProject(mapOf("projectName" to "my app!", "starterKit" to "Zero Template (Empty)"))
            assertEquals("my-app", created["projectName"])
            assertEquals(true, created["projectOpen"])
            assertNotNull(ws.createFile("src/main.js"))
            assertNull(ws.createFile("../escape.js"), "path traversal rejected")
            @Suppress("UNCHECKED_CAST")
            val files = ws.state()["files"] as Map<String, Map<String, Any?>>
            assertEquals("JS", files["src/main.js"]!!["lang"])
            assertNotNull(ws.updateFile("src/main.js", "console.log(1)\n"))
            assertEquals("console.log(1)\n", File(root, "projects/my-app/src/main.js").readText())
            assertNotNull(ws.rename("src/main.js", "src/app.js"))
            assertTrue(File(root, "projects/my-app/src/app.js").isFile)
            assertTrue(ws.delete("src/app.js"))
            val second = ws.createProject(mapOf("projectName" to "my app!"))
            assertEquals("my-app-2", second["projectName"], "existing folders are never reused")
            val browse = ws.listDirectories(File(root, "projects").absolutePath)
            assertEquals(2, (browse["dirs"] as List<*>).size)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun terminalRunsARealShell() {
        val t = Terminal()
        val cwd = Files.createTempDirectory("mochi-term").toFile()
        try {
            val start = t.start(mapOf("shell" to "mbjs"), cwd) // mbjs maps to the default shell
            assertEquals(true, start["ok"])
            val id = start["sessionId"] as String
            var out = start["data"].toString()
            val cmd = (if (isWin()) "echo mochi-42" else "echo mochi-\$((6*7))") + "\r"
            out += t.send(mapOf("sessionId" to id, "data" to cmd))["data"]
            // A shell still starting up can drop typeahead (macOS: the startup "stty" flushes
            // pending input), so the command is sent again while its output has not appeared.
            repeat(60) { i ->
                if ("mochi-42" !in out) {
                    if (i > 0 && i % 8 == 0) out += t.send(mapOf("sessionId" to id, "data" to cmd))["data"]
                    out += t.poll(mapOf("sessionId" to id, "waitMs" to 500))["data"]
                }
            }
            assertTrue("mochi-42" in out, "shell output (tail): ${out.takeLast(400)}")
            val replay = t.attach(mapOf("sessionId" to id))["data"].toString()
            assertTrue("mochi-42" in replay, "replay after reload")
            t.stop(mapOf("sessionId" to id))
            val exec = t.exec(mapOf("command" to "echo exec-ok"), cwd)
            assertEquals(0, exec["exitCode"])
            assertTrue("exec-ok" in exec["output"].toString())
            assertTrue(t.profiles().any { it["supported"] == true })
        } finally {
            t.shutdown()
            cwd.deleteRecursively()
        }
    }

    @Test
    fun frontendBundlesTheEmbeddedWorkbench() {
        val f = Frontend(null, "test")
        val html = f.html(mapOf("workspace" to emptyMap<String, Any>()))
        assertTrue("window.__MBBIDE_BUILD__" in html && "__MB" in html)
        assertTrue(html.length > 200_000, "embedded workbench inlined (${html.length} chars)")
        assertNotNull(f.read("vendor/xterm.js"))
        assertNull(f.read("../secret"))
        assertEquals(8, f.buildId.length)
    }

    private fun isWin() = System.getProperty("os.name").lowercase().startsWith("windows")
}
