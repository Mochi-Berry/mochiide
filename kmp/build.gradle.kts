buildscript {
    // The Android Gradle Plugin must share the root classloader with the Kotlin plugin
    // (otherwise KGP cannot see AGP 9 and falls back to the removed BaseVariant API).
    // It is only put on the classpath for Android builds (-Pmochi.android=true, e.g. CI), so
    // desktop-only builds never download it.
    val androidBuild = gradle.startParameter.projectProperties["mochi.android"] == "true" ||
        file("local.properties").let { it.exists() && it.readText().contains("sdk.dir") }
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        if (androidBuild) classpath("com.android.tools.build:gradle:9.5.3")
    }
}

plugins {
    kotlin("multiplatform") version "2.5.0" apply false
    kotlin("jvm") version "2.5.0" apply false
}

allprojects {
    group = "com.archanaberry.mochiberry.ide"
    version = providers.gradleProperty("mochi.version").get()
}
