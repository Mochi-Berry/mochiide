import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Mochi IDE single-binary server. CI turns build/libs/mochi-ide-server.jar into a native
// executable with GraalVM native-image (mochi-ide.exe / mochi-ide), see .github/workflows/build.yml.
plugins {
    kotlin("jvm")
    application
}

kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
    testImplementation(kotlin("test"))
}

application {
    applicationName = "mochi-ide"
    mainClass.set("com.archanaberry.mochiberry.ide.server.MainKt")
}

val ideRoot = rootProject.projectDir.resolve("ide")   // web workbench + mbjs backend
val webOut = layout.buildDirectory.dir("generated/web")
val genSrc = layout.buildDirectory.dir("generated/buildinfo")

/** Embed public/ as resources under /web + the bundle manifest taken from frontendCache.js. */
val embedWeb by tasks.registering {
    val publicDir = File(ideRoot, "public")
    val builtinExtDir = File(ideRoot, "extensions/default")
    val cacheJs = File(ideRoot, "src/server/frontendCache.js")
    val outRoot = webOut.get().asFile
    inputs.dir(publicDir)
    inputs.dir(builtinExtDir)
    inputs.file(cacheJs)
    outputs.dir(outRoot)
    doLast {
        val out = outRoot.resolve("web")
        out.deleteRecursively()
        publicDir.copyRecursively(out, overwrite = true)
        // built-in extensions ship their own web modules (frontendCache.js BUILTIN_EXT_WEB):
        // only extensions/default/<name>/web/*.js, never their server code or manifests
        builtinExtDir.listFiles()?.filter { it.isDirectory }?.forEach { ext ->
            File(ext, "web").listFiles()?.filter { it.isFile && it.name.endsWith(".js") }?.forEach { f ->
                f.copyTo(out.resolve("extensions/default/${ext.name}/web/${f.name}"), overwrite = true)
            }
        }
        val js = cacheJs.readText()
        fun list(name: String): List<String> {
            val body = Regex("const $name = \\[(.*?)\\];", RegexOption.DOT_MATCHES_ALL).find(js)?.groupValues?.get(1)
                ?: error("$name not found in frontendCache.js")
            return Regex("\"([^\"]+)\"").findAll(body).map { it.groupValues[1] }.toList()
        }
        val css = list("CSS_FILES")
        val mods = list("BUNDLE_MODULE_FILES")
        for (f in css + mods) check(File(out, f).isFile) { "bundle file missing from public/: $f" }
        out.resolve("bundle-manifest.txt").writeText(
            (css.map { "css $it" } + mods.map { "js $it" }).joinToString("\n") + "\n"
        )
    }
}

val genBuildInfo by tasks.registering {
    val ver = project.version.toString()
    val outRoot = genSrc.get().asFile
    inputs.property("version", ver)
    outputs.dir(outRoot)
    doLast {
        val f = outRoot.resolve("com/archanaberry/mochiberry/ide/server/BuildInfo.kt")
        f.parentFile.mkdirs()
        f.writeText("package com.archanaberry.mochiberry.ide.server\n\nobject BuildInfo {\n    const val VERSION = \"$ver\"\n}\n")
    }
}

sourceSets.main {
    resources.srcDir(embedWeb.map { webOut.get() })
    kotlin.srcDir(genBuildInfo)
}

/** Self-contained jar (Kotlin stdlib included) — input for native-image, or `java -jar`. */
val serverJar by tasks.registering(Jar::class) {
    archiveFileName.set("mochi-ide-server.jar")
    manifest { attributes("Main-Class" to "com.archanaberry.mochiberry.ide.server.MainKt", "Implementation-Version" to project.version) }
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    from(sourceSets.main.get().output)
    dependsOn(configurations.runtimeClasspath)
    from({ configurations.runtimeClasspath.get().filter { it.name.endsWith(".jar") }.map { zipTree(it) } })
    exclude("META-INF/*.SF", "META-INF/*.DSA", "META-INF/*.RSA", "META-INF/versions/**/module-info.class")
}
tasks.assemble { dependsOn(serverJar) }
