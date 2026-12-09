package com.archanaberry.mochiberry.ide

/** JVM covers desktop (HotSpot) and Android (ART); ART identifies itself via java.vm.name. */
actual fun detectHost(): HostPlatform {
    val vm = (System.getProperty("java.vm.name") ?: "") + " " + (System.getProperty("java.vendor") ?: "")
    val osName = (System.getProperty("os.name") ?: "").lowercase()
    val os = when {
        vm.contains("Dalvik", ignoreCase = true) || vm.contains("Android", ignoreCase = true) -> OsFamily.ANDROID
        osName.startsWith("windows") -> OsFamily.WINDOWS
        osName.startsWith("mac") || osName.contains("darwin") -> OsFamily.MACOS
        osName.contains("linux") -> OsFamily.LINUX
        else -> OsFamily.UNKNOWN
    }
    return HostPlatform(os, CpuArch.parse(System.getProperty("os.arch") ?: ""), System.getProperty("os.version") ?: "")
}
