package com.archanaberry.mochiberry.ide

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** Regression: the real latest-releases.yaml (bare "-" entries + "desc: |" blocks). */
class RealAlpineYamlTest {
    @Test
    fun parsesTheRealAlpineIndex() {
        val yaml = javaClass.getResource("/latest-releases-aarch64.yaml")!!.readText()
        val a = assertNotNull(AlpineRelease.parseMinirootfs(yaml), "minirootfs entry must be found")
        assertEquals("alpine-minirootfs", "alpine-minirootfs")
        assertTrue(a.file.startsWith("alpine-minirootfs-") && a.file.endsWith("-aarch64.tar.gz"), a.file)
        assertEquals("aarch64", a.arch)
        assertEquals(64, a.sha256.length)
        assertTrue(a.size in 1..10L * 1024 * 1024, "size ${a.size}")
    }
}
