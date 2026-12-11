package com.archanaberry.mochiberry.ide.android

import android.content.Context
import java.io.File
import java.util.Locale
import java.util.zip.ZipInputStream
import org.json.JSONObject

/**
 * Localization of the Android app's own text (selection toolbar "Menu", splash, notification,
 * boot stages, errors) from the SAME language packs as the web workbench: ide/lang/<language>.js,
 * each one `mochiLang({ id, locales, strings: { key: text } })` with strict JSON inside.
 *
 * Packs are read from the installed IDE (/opt/mochi-ide/lang in the Linux image) or, before the
 * image is unpacked, from assets/mochi-ide.zip. The choice ("auto" or a pack id) is set by the
 * workbench (Settings > Language -> MochiAndroid.setLanguage) and kept in SharedPreferences;
 * "auto" follows the system language (Locale.getDefault()). Missing keys fall back to English,
 * then to the text written in the code.
 */
object Lang {
    private const val PREFS = "mochi_lang"
    private const val KEY_CHOICE = "choice"

    private class Pack(val id: String, val locales: List<String>, val strings: Map<String, String>)

    @Volatile private var active: Map<String, String> = emptyMap()
    @Volatile private var english: Map<String, String> = emptyMap()
    @Volatile private var loaded = false

    /** id of the language in use ("en", "id", ...) */
    @Volatile var id: String = "en"
        private set

    fun init(context: Context) {
        if (!loaded) reload(context)
    }

    fun systemTag(): String = Locale.getDefault().toLanguageTag()

    fun choice(context: Context): String =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_CHOICE, "auto") ?: "auto"

    fun setChoice(context: Context, choice: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_CHOICE, choice.ifBlank { "auto" }).apply()
        reload(context)
    }

    @Synchronized
    fun reload(context: Context) {
        val packs = readPacks(context.applicationContext)
        english = packs.firstOrNull { it.id == "en" }?.strings ?: emptyMap()
        val wanted = choice(context).let { if (it == "auto") systemTag() else it }
        val pick = match(packs, wanted) ?: match(packs, systemTag()) ?: packs.firstOrNull { it.id == "en" }
        active = pick?.strings ?: emptyMap()
        id = pick?.id ?: "en"
        loaded = true
    }

    /** text for [key] in the chosen language; {name} placeholders filled from [args] */
    fun t(key: String, fallback: String, vararg args: Pair<String, Any?>): String {
        var s = active[key] ?: english[key] ?: fallback
        for ((k, v) in args) s = s.replace("{$k}", v.toString())
        return s
    }

    private fun match(packs: List<Pack>, tag: String): Pack? {
        val t = tag.lowercase(Locale.ROOT).replace('_', '-')
        val base = t.substringBefore('-')
        return packs.firstOrNull { it.id.lowercase(Locale.ROOT) == t }
            ?: packs.firstOrNull { p -> p.locales.any { it.lowercase(Locale.ROOT) == t } }
            ?: packs.firstOrNull { p -> p.id.lowercase(Locale.ROOT) == base || p.locales.any { it.lowercase(Locale.ROOT).substringBefore('-') == base } }
    }

    private fun readPacks(context: Context): List<Pack> {
        val texts = mutableListOf<String>()
        val dir = File(context.filesDir, "alpine/opt/mochi-ide/lang")
        dir.listFiles { f -> f.isFile && f.name.endsWith(".js") && f.name != "auto.js" }
            ?.sortedBy { it.name }
            ?.forEach { f -> runCatching { texts += f.readText() } }
        if (texts.isEmpty()) {
            runCatching {
                context.assets.open("mochi-ide.zip").use { raw ->
                    ZipInputStream(raw).use { zip ->
                        while (true) {
                            val e = zip.nextEntry ?: break
                            val name = e.name.removePrefix("./")
                            if (!e.isDirectory && name.startsWith("lang/") && name.endsWith(".js") && !name.endsWith("/auto.js")) {
                                texts += zip.readBytes().toString(Charsets.UTF_8)
                            }
                        }
                    }
                }
            }
        }
        return texts.mapNotNull { parse(it) }
    }

    /** the JSON object inside mochiLang( ... ) */
    private fun parse(text: String): Pack? = runCatching {
        val start = text.indexOf("mochiLang(").let { if (it < 0) -1 else text.indexOf('{', it) }
        val end = text.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        val json = JSONObject(text.substring(start, end + 1))
        val strings = json.getJSONObject("strings")
        val map = HashMap<String, String>(strings.length() * 2)
        for (k in strings.keys()) map[k] = strings.getString(k)
        val locales = json.optJSONArray("locales")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
        Pack(json.getString("id"), locales, map)
    }.getOrNull()
}
