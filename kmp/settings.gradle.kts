rootProject.name = "mochi-ide"

pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
        google()
    }
}

dependencyResolutionManagement {
    repositories {
        mavenCentral()
        google()
    }
}

/*
 * shared      Kotlin Multiplatform core (JVM for desktop + Android, iOS on macOS hosts)
 * desktopApp  Windows / Linux / macOS launcher
 * androidApp  Android host (Alpine minirootfs + proot terminal). Needs the Android SDK, so it is
 *             only included when -Pmochi.android=true (CI) or local.properties has sdk.dir.
 */
include(":shared", ":desktopApp", ":server")

val androidEnabled = providers.gradleProperty("mochi.android").orNull == "true" ||
    file("local.properties").let { it.exists() && it.readText().contains("sdk.dir") }
if (androidEnabled) include(":androidApp")
