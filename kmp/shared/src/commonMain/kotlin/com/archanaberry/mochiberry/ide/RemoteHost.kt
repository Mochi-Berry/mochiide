package com.archanaberry.mochiberry.ide

/**
 * A Mochi IDE host reachable over the network (used by iOS, and by any device joining a
 * hotspot). The hotspot lobby lives on the base port (9000) and hands each device its own port,
 * so a user can type just the host's IP and still land in their own isolated workspace.
 */
data class RemoteHost(val scheme: String, val host: String, val port: Int) {
    val baseUrl: String get() = "$scheme://${if (host.contains(':')) "[$host]" else host}:$port"
    val isLobby: Boolean get() = port == MochiIde.HOTSPOT_BASE_PORT
    fun url(path: String = "/"): String = baseUrl + (if (path.startsWith("/")) path else "/$path")

    companion object {
        /**
         * Parses "192.168.43.1", "192.168.43.1:9003", "http://host:8080/", "[fe80::1]:9000".
         * A bare host defaults to the hotspot lobby port. Returns null for anything unusable.
         */
        fun parse(input: String): RemoteHost? {
            var s = input.trim()
            if (s.isEmpty()) return null
            var scheme = "http"
            val schemeSep = s.indexOf("://")
            if (schemeSep >= 0) {
                scheme = s.substring(0, schemeSep).lowercase()
                if (scheme != "http" && scheme != "https") return null
                s = s.substring(schemeSep + 3)
            }
            s = s.substringBefore('/').substringBefore('?').substringBefore('#')
            if (s.contains('@')) return null // no credentials in host strings
            val host: String
            var port = MochiIde.HOTSPOT_BASE_PORT
            if (s.startsWith("[")) {
                val end = s.indexOf(']')
                if (end < 0) return null
                host = s.substring(1, end)
                val rest = s.substring(end + 1)
                if (rest.startsWith(":")) port = rest.substring(1).toIntOrNull() ?: return null
                else if (rest.isNotEmpty()) return null
            } else {
                val parts = s.split(':')
                if (parts.size > 2) return null
                host = parts[0]
                if (parts.size == 2) port = parts[1].toIntOrNull() ?: return null
            }
            if (host.isBlank() || port !in 1..65535) return null
            if (!host.all { it.isLetterOrDigit() || it == '.' || it == '-' || it == ':' || it == '%' }) return null
            return RemoteHost(scheme, host.lowercase(), port)
        }
    }
}
