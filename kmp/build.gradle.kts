plugins {
    kotlin("multiplatform") version "2.5.0" apply false
    kotlin("jvm") version "2.5.0" apply false
    // The Android Gradle Plugin is declared in androidApp/ only, so desktop-only builds never
    // download it (androidApp is included with -Pmochi.android=true, e.g. on CI).
}

allprojects {
    group = "id.mochiberry.ide"
    version = providers.gradleProperty("mochi.version").get()
}
