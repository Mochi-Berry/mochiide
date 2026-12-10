import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm")
    application
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
    implementation(project(":shared"))
    testImplementation(kotlin("test"))
}

application {
    applicationName = "mochi-ide"
    mainClass.set("com.archanaberry.mochiberry.ide.desktop.MainKt")
}

tasks.jar {
    manifest { attributes("Implementation-Version" to project.version) }
}
