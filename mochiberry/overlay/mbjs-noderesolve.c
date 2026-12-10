/*
 * mbjs-noderesolve.c — Node.js-compatible ES module resolution for MochiBerry.
 *
 * Installed as the runtime's module *normalizer* (it sees the importing module, which the
 * loader does not), so npm packages written for Node (rspack, rsbuild, ...) resolve the way
 * Node resolves them:
 *
 *   ./x, ../x            relative to the importing module (all segments collapsed)
 *   file:///abs/x        file URLs (import(pathToFileURL(p).href) is how Node code imports)
 *   node:fs, fs, ...     Node builtins -> $MBJS_NODE_LIB/<name>.js, else
 *                        <exe>/../lib/mochiberry/node/<name>.js  (fs/promises -> fs/promises.js)
 *   pkg, @s/pkg/sub      node_modules walk from the importing module's directory, with
 *                        package.json "exports" (conditions: mbjs, node, import, module-sync,
 *                        default; subpath patterns) and the legacy main/index fallback
 *   #internal            package.json "imports" of the nearest package
 *
 * Resolved files are realpath()ed, like Node (module identity survives pnpm symlinks).
 * Anything this resolver does not recognise is returned unchanged, so the engine's own
 * loader (mochi builtins, native plugins, cwd node_modules walk) still handles it.
 * MBJS_NODE_RESOLVE=0 turns the whole thing off.
 */
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#if defined(_WIN32)
#include <windows.h>
#include <direct.h>
#else
#include <unistd.h>
#endif
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif

#include "mbjs.h"

#define NR_PATH 4096

static const char *const nr_core[] = {
    "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants",
    "crypto", "dgram", "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2",
    "https", "inspector", "module", "net", "os", "path", "perf_hooks", "process", "punycode",
    "querystring", "readline", "repl", "stream", "string_decoder", "sys", "timers", "tls",
    "trace_events", "tty", "url", "util", "v8", "vm", "wasi", "worker_threads", "zlib", NULL
};

static const char *const nr_conditions[] = { "mbjs", "node", "import", "module-sync", "default", NULL };

static int nr_is_file(const char *p)
{
    struct stat st;
    return stat(p, &st) == 0 && (st.st_mode & S_IFMT) == S_IFREG;
}

static int nr_is_dir(const char *p)
{
    struct stat st;
    return stat(p, &st) == 0 && (st.st_mode & S_IFMT) == S_IFDIR;
}

static int nr_is_abs(const char *p)
{
    if (p[0] == '/' || p[0] == '\\') return 1;
    return p[0] && p[1] == ':' && (p[2] == '/' || p[2] == '\\');
}

static char *nr_out(MBJSContext *ctx, const char *s)
{
    size_t n = strlen(s) + 1;
    char *r = (char *)mbjs_malloc(ctx, n);
    if (r) memcpy(r, s, n);
    return r;
}

/* collapse "." and ".." segments, turn '\' into '/'; works in place */
static void nr_collapse(char *p)
{
    char *segs[1024];
    int n = 0;
    char prefix[4] = "";
    char *s = p;
    for (char *q = p; *q; q++) if (*q == '\\') *q = '/';
    if (s[0] && s[1] == ':') { prefix[0] = s[0]; prefix[1] = ':'; prefix[2] = 0; s += 2; }
    int absolute = s[0] == '/';
    char *tok = s;
    char *buf = strdup(s);
    if (!buf) return;
    tok = buf;
    while (tok) {
        char *slash = strchr(tok, '/');
        if (slash) *slash = 0;
        if (tok[0] == 0 || strcmp(tok, ".") == 0) {
            /* skip */
        } else if (strcmp(tok, "..") == 0) {
            if (n > 0 && strcmp(segs[n - 1], "..") != 0) n--;
            else if (!absolute) segs[n++] = tok;
        } else if (n < 1024) {
            segs[n++] = tok;
        }
        tok = slash ? slash + 1 : NULL;
    }
    char out[NR_PATH];
    size_t o = 0;
    o += (size_t)snprintf(out + o, sizeof(out) - o, "%s%s", prefix, absolute ? "/" : "");
    for (int i = 0; i < n && o < sizeof(out); i++)
        o += (size_t)snprintf(out + o, sizeof(out) - o, "%s%s", i ? "/" : "", segs[i]);
    if (o == 0) { out[0] = '.'; out[1] = 0; }
    free(buf);
    snprintf(p, NR_PATH, "%s", out);
}

static void nr_dirname(const char *path, char *out, size_t outsz)
{
    snprintf(out, outsz, "%s", path);
    for (char *q = out; *q; q++) if (*q == '\\') *q = '/';
    char *s = strrchr(out, '/');
    if (!s) { out[0] = 0; return; }
    if (s == out) s[1] = 0;            /* "/x" -> "/" */
    else *s = 0;
}

static void nr_realpath(char *p)
{
#if !defined(_WIN32)
    char buf[PATH_MAX];
    if (realpath(p, buf)) snprintf(p, NR_PATH, "%s", buf);
#else
    char buf[NR_PATH];
    if (_fullpath(buf, p, sizeof(buf))) {
        for (char *q = buf; *q; q++) if (*q == '\\') *q = '/';
        snprintf(p, NR_PATH, "%s", buf);
    }
#endif
}

static int nr_file_url_to_path(const char *url, char *out, size_t outsz)
{
    const char *p = url + 7;               /* after "file://" */
    if (strncmp(p, "localhost/", 10) == 0) p += 9;
#if defined(_WIN32)
    if (p[0] == '/' && p[1] && p[2] == ':') p++;   /* file:///E:/x -> E:/x */
#endif
    size_t o = 0;
    for (; *p && *p != '?' && *p != '#' && o + 1 < outsz; p++) {
        if (*p == '%' && p[1] && p[2]) {
            char h[3] = { p[1], p[2], 0 };
            out[o++] = (char)strtol(h, NULL, 16);
            p += 2;
        } else out[o++] = *p;
    }
    out[o] = 0;
    return o > 0;
}

/* ---------------- node builtins ---------------- */

static int nr_exe_dir(char *out, size_t outsz)
{
    char buf[NR_PATH];
#if defined(_WIN32)
    DWORD n = GetModuleFileNameA(NULL, buf, sizeof(buf));
    if (n == 0 || n >= sizeof(buf)) return 0;
    buf[n] = 0;
#elif defined(__APPLE__)
    uint32_t sz = sizeof(buf);
    if (_NSGetExecutablePath(buf, &sz) != 0) return 0;
#else
    ssize_t n = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    if (n <= 0) return 0;
    buf[n] = 0;
#endif
    nr_dirname(buf, out, outsz);
    return out[0] != 0;
}

static int nr_node_lib(char *out, size_t outsz)
{
    const char *env = getenv("MBJS_NODE_LIB");
    if (env && *env) {
        snprintf(out, outsz, "%s", env);
        return nr_is_dir(out);
    }
    static char cached[NR_PATH];
    static int state;                      /* 0 unknown, 1 found, -1 none */
    if (state == 0) {
        char exe[NR_PATH];
        state = -1;
        if (nr_exe_dir(exe, sizeof(exe))) {
            const char *rel[] = { "/../lib/mochiberry/node", "/lib/mochiberry/node", "/node", NULL };
            for (int i = 0; rel[i]; i++) {
                char cand[NR_PATH], probe[NR_PATH];
                snprintf(cand, sizeof(cand), "%s%s", exe, rel[i]);
                nr_collapse(cand);
                snprintf(probe, sizeof(probe), "%s/fs.js", cand);
                if (nr_is_file(probe)) { snprintf(cached, sizeof(cached), "%s", cand); state = 1; break; }
            }
        }
    }
    if (state != 1) return 0;
    snprintf(out, outsz, "%s", cached);
    return 1;
}

static int nr_is_core(const char *pkg)
{
    for (int i = 0; nr_core[i]; i++) if (strcmp(nr_core[i], pkg) == 0) return 1;
    return 0;
}

/* ---------------- package.json ---------------- */

static MBJSValue nr_read_json(MBJSContext *ctx, const char *path)
{
    FILE *f = fopen(path, "rb");
    if (!f) return MBJS_UNDEFINED;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n < 0 || n > (64 << 20)) { fclose(f); return MBJS_UNDEFINED; }
    char *buf = (char *)malloc((size_t)n + 1);
    if (!buf) { fclose(f); return MBJS_UNDEFINED; }
    size_t r = fread(buf, 1, (size_t)n, f);
    fclose(f);
    buf[r] = 0;
    MBJSValue v = MBJS_ParseJSON(ctx, buf, r, path);
    free(buf);
    if (MBJS_IsException(v)) {
        MBJS_FreeValue(ctx, MBJS_GetException(ctx));
        return MBJS_UNDEFINED;
    }
    return v;
}

static int nr_str(MBJSContext *ctx, MBJSValueConst v, char *out, size_t outsz)
{
    if (!MBJS_IsString(v)) return 0;
    const char *s = MBJS_ToCString(ctx, v);
    if (!s) return 0;
    snprintf(out, outsz, "%s", s);
    MBJS_FreeCString(ctx, s);
    return 1;
}

static int nr_is_condition(const char *k)
{
    for (int i = 0; nr_conditions[i]; i++) if (strcmp(nr_conditions[i], k) == 0) return 1;
    return 0;
}

/* resolve an exports/imports target (string | array | conditions object) */
static int nr_target(MBJSContext *ctx, MBJSValueConst t, const char *pkgdir, const char *star,
                     char *out, size_t outsz, int depth)
{
    if (depth > 16) return 0;
    if (MBJS_IsString(t)) {
        char tgt[NR_PATH];
        nr_str(ctx, t, tgt, sizeof(tgt));
        if (strncmp(tgt, "./", 2) != 0) return 0;
        char rep[NR_PATH];
        if (star) {
            char *s = strchr(tgt, '*');
            if (s) {
                *s = 0;
                snprintf(rep, sizeof(rep), "%s%s%s", tgt, star, s + 1);
                snprintf(tgt, sizeof(tgt), "%s", rep);
            }
        }
        snprintf(out, outsz, "%s/%s", pkgdir, tgt + 2);
        nr_collapse(out);
        return nr_is_file(out);
    }
    if (MBJS_IsArray(t)) {
        int64_t n = 0;
        MBJS_GetLength(ctx, t, &n);
        for (int64_t i = 0; i < n; i++) {
            MBJSValue e = MBJS_GetPropertyUint32(ctx, t, (uint32_t)i);
            int ok = nr_target(ctx, e, pkgdir, star, out, outsz, depth + 1);
            MBJS_FreeValue(ctx, e);
            if (ok) return 1;
        }
        return 0;
    }
    if (MBJS_IsObject(t)) {
        MBJSPropertyEnum *tab = NULL;
        uint32_t len = 0;
        if (MBJS_GetOwnPropertyNames(ctx, &tab, &len, t, MBJS_GPN_STRING_MASK | MBJS_GPN_ENUM_ONLY) < 0) return 0;
        int ok = 0;
        for (uint32_t i = 0; i < len && !ok; i++) {
            const char *k = MBJS_AtomToCString(ctx, tab[i].atom);
            if (!k) continue;
            if (nr_is_condition(k)) {
                MBJSValue v = MBJS_GetProperty(ctx, t, tab[i].atom);
                ok = nr_target(ctx, v, pkgdir, star, out, outsz, depth + 1);
                MBJS_FreeValue(ctx, v);
                /* a matched condition whose target fails ends the search (Node semantics),
                   except "default"-style fallthrough through nested objects */
            }
            MBJS_FreeCString(ctx, k);
        }
        MBJS_FreePropertyEnum(ctx, tab, len);
        return ok;
    }
    return 0;
}

/* does this exports object use "./..." keys (subpath map) or only conditions? */
static int nr_is_subpath_map(MBJSContext *ctx, MBJSValueConst obj)
{
    MBJSPropertyEnum *tab = NULL;
    uint32_t len = 0;
    int map = 0;
    if (MBJS_GetOwnPropertyNames(ctx, &tab, &len, obj, MBJS_GPN_STRING_MASK | MBJS_GPN_ENUM_ONLY) < 0) return 0;
    for (uint32_t i = 0; i < len; i++) {
        const char *k = MBJS_AtomToCString(ctx, tab[i].atom);
        if (k) { if (k[0] == '.' || k[0] == '#') map = 1; MBJS_FreeCString(ctx, k); }
        if (map) break;
    }
    MBJS_FreePropertyEnum(ctx, tab, len);
    return map;
}

/* look `key` ("." / "./sub" / "#x") up in a subpath map, with "*" patterns */
static int nr_lookup_map(MBJSContext *ctx, MBJSValueConst map, const char *key, const char *pkgdir,
                         char *out, size_t outsz)
{
    MBJSValue exact = MBJS_GetPropertyStr(ctx, map, key);
    if (!MBJS_IsUndefined(exact)) {
        int ok = nr_target(ctx, exact, pkgdir, NULL, out, outsz, 0);
        MBJS_FreeValue(ctx, exact);
        return ok;
    }
    MBJSPropertyEnum *tab = NULL;
    uint32_t len = 0;
    if (MBJS_GetOwnPropertyNames(ctx, &tab, &len, map, MBJS_GPN_STRING_MASK | MBJS_GPN_ENUM_ONLY) < 0) return 0;
    int best = -1;
    size_t best_len = 0;
    char star[NR_PATH] = "";
    for (uint32_t i = 0; i < len; i++) {
        const char *k = MBJS_AtomToCString(ctx, tab[i].atom);
        if (!k) continue;
        const char *s = strchr(k, '*');
        if (s) {
            size_t pre = (size_t)(s - k);
            const char *suf = s + 1;
            size_t kl = strlen(key), sl = strlen(suf);
            if (kl >= pre + sl && strncmp(key, k, pre) == 0 && strcmp(key + kl - sl, suf) == 0 && pre >= best_len) {
                best = (int)i;
                best_len = pre;
                snprintf(star, sizeof(star), "%.*s", (int)(kl - pre - sl), key + pre);
            }
        }
        MBJS_FreeCString(ctx, k);
    }
    int ok = 0;
    if (best >= 0) {
        MBJSValue v = MBJS_GetProperty(ctx, map, tab[best].atom);
        ok = nr_target(ctx, v, pkgdir, star, out, outsz, 0);
        MBJS_FreeValue(ctx, v);
    }
    MBJS_FreePropertyEnum(ctx, tab, len);
    return ok;
}

static int nr_probe_file(const char *base, char *out, size_t outsz)
{
    static const char *const ext[] = { "", ".js", ".mjs", ".cjs", ".json", "/index.js", "/index.mjs", "/index.json", NULL };
    for (int i = 0; ext[i]; i++) {
        snprintf(out, outsz, "%s%s", base, ext[i]);
        if (nr_is_file(out)) return 1;
    }
    return 0;
}

static int nr_resolve_in_package(MBJSContext *ctx, const char *pkgdir, const char *sub, char *out, size_t outsz)
{
    char pj[NR_PATH];
    snprintf(pj, sizeof(pj), "%s/package.json", pkgdir);
    MBJSValue json = nr_is_file(pj) ? nr_read_json(ctx, pj) : MBJS_UNDEFINED;
    int ok = 0, handled = 0;
    if (MBJS_IsObject(json)) {
        MBJSValue exp = MBJS_GetPropertyStr(ctx, json, "exports");
        if (!MBJS_IsUndefined(exp) && !MBJS_IsNull(exp)) {
            char key[NR_PATH];
            snprintf(key, sizeof(key), sub ? "./%s" : ".", sub ? sub : "");
            handled = 1;          /* "exports" present: it is the whole public surface */
            if (MBJS_IsObject(exp) && !MBJS_IsArray(exp) && nr_is_subpath_map(ctx, exp))
                ok = nr_lookup_map(ctx, exp, key, pkgdir, out, outsz);
            else if (!sub)
                ok = nr_target(ctx, exp, pkgdir, NULL, out, outsz, 0);
        }
        MBJS_FreeValue(ctx, exp);
        if (!handled && !sub) {
            char mainf[NR_PATH];
            const char *fields[] = { "main", NULL };
            for (int i = 0; fields[i] && !ok; i++) {
                MBJSValue m = MBJS_GetPropertyStr(ctx, json, fields[i]);
                if (nr_str(ctx, m, mainf, sizeof(mainf))) {
                    char base[NR_PATH];
                    snprintf(base, sizeof(base), "%s/%s", pkgdir, mainf);
                    nr_collapse(base);
                    ok = nr_probe_file(base, out, outsz);
                }
                MBJS_FreeValue(ctx, m);
            }
        }
    }
    MBJS_FreeValue(ctx, json);
    if (!handled && !ok) {
        char base[NR_PATH];
        if (sub) snprintf(base, sizeof(base), "%s/%s", pkgdir, sub);
        else snprintf(base, sizeof(base), "%s/index", pkgdir);
        ok = nr_probe_file(base, out, outsz);
    }
    return ok;
}

/* "#name": the "imports" map of the nearest package.json above `dir` */
static int nr_resolve_imports(MBJSContext *ctx, const char *dir, const char *name, char *out, size_t outsz)
{
    char d[NR_PATH];
    snprintf(d, sizeof(d), "%s", dir);
    for (;;) {
        char pj[NR_PATH];
        snprintf(pj, sizeof(pj), "%s/package.json", d);
        if (nr_is_file(pj)) {
            MBJSValue json = nr_read_json(ctx, pj);
            int ok = 0;
            if (MBJS_IsObject(json)) {
                MBJSValue imp = MBJS_GetPropertyStr(ctx, json, "imports");
                if (MBJS_IsObject(imp)) ok = nr_lookup_map(ctx, imp, name, d, out, outsz);
                MBJS_FreeValue(ctx, imp);
            }
            MBJS_FreeValue(ctx, json);
            return ok;
        }
        char *s = strrchr(d, '/');
        if (!s || s == d) return 0;
        *s = 0;
    }
}

static int nr_resolve_package(MBJSContext *ctx, const char *fromdir, const char *name, char *out, size_t outsz)
{
    char pkg[512];
    const char *sub = NULL;
    const char *slash = strchr(name, '/');
    if (name[0] == '@' && slash) slash = strchr(slash + 1, '/');
    size_t plen = slash ? (size_t)(slash - name) : strlen(name);
    if (plen == 0 || plen >= sizeof(pkg)) return 0;
    memcpy(pkg, name, plen);
    pkg[plen] = 0;
    if (slash && slash[1]) sub = slash + 1;

    char d[NR_PATH];
    snprintf(d, sizeof(d), "%s", fromdir);
    for (;;) {
        char pd[NR_PATH];
        size_t dl = strlen(d);
        int is_nm = dl >= 13 && strcmp(d + dl - 13, "/node_modules") == 0;
        if (!is_nm) {
            snprintf(pd, sizeof(pd), "%s/node_modules/%s", d, pkg);
            if (nr_is_dir(pd) && nr_resolve_in_package(ctx, pd, sub, out, outsz)) return 1;
        }
        char *s = strrchr(d, '/');
        if (!s) return 0;
        if (s == d) {                     /* reached "/" */
            if (d[1] == 0) return 0;
            d[1] = 0;
            continue;
        }
        *s = 0;
        if (d[0] && d[1] == ':' && d[2] == 0) {   /* "E:" -> try "E:/" once */
            snprintf(pd, sizeof(pd), "%s/node_modules/%s", d, pkg);
            return nr_is_dir(pd) && nr_resolve_in_package(ctx, pd, sub, out, outsz);
        }
    }
}

static void nr_base_dir(const char *base, char *out, size_t outsz)
{
    char tmp[NR_PATH];
    if (base && base[0] && strncmp(base, "file://", 7) == 0 && nr_file_url_to_path(base, tmp, sizeof(tmp)))
        base = tmp;
    if (base && base[0] && !strchr(base, ':') ) {
        nr_dirname(base, out, outsz);
    } else if (base && base[0] && base[1] == ':' && (base[2] == '/' || base[2] == '\\')) {
        nr_dirname(base, out, outsz);
    } else {
        out[0] = 0;
    }
    if (out[0] == 0 || !nr_is_abs(out)) {
        char cwd[NR_PATH];
#if defined(_WIN32)
        if (!_getcwd(cwd, sizeof(cwd))) cwd[0] = 0;
#else
        if (!getcwd(cwd, sizeof(cwd))) cwd[0] = 0;
#endif
        char joined[NR_PATH];
        snprintf(joined, sizeof(joined), "%s%s%s", cwd, out[0] ? "/" : "", out);
        snprintf(out, outsz, "%s", joined);
    }
    nr_collapse(out);
}

char *mbjs_node_module_normalize(MBJSContext *ctx, const char *base, const char *name, void *opaque)
{
    (void)opaque;
    const char *off = getenv("MBJS_NODE_RESOLVE");
    char path[NR_PATH], out[NR_PATH];

    if (off && strcmp(off, "0") == 0) goto classic;

    if (strncmp(name, "file://", 7) == 0) {
        if (!nr_file_url_to_path(name, path, sizeof(path))) return nr_out(ctx, name);
        nr_collapse(path);
        return nr_out(ctx, path);
    }

    if (name[0] == '.' && (name[1] == '/' || name[1] == '\\' || name[1] == 0 ||
                           (name[1] == '.' && (name[2] == '/' || name[2] == '\\' || name[2] == 0)))) {
        char dir[NR_PATH];
        nr_base_dir(base, dir, sizeof(dir));
        snprintf(path, sizeof(path), "%s/%s", dir, name);
        nr_collapse(path);
        return nr_out(ctx, path);
    }

    if (nr_is_abs(name)) {
        snprintf(path, sizeof(path), "%s", name);
        nr_collapse(path);
        return nr_out(ctx, path);
    }

    if (name[0] == '#') {
        char dir[NR_PATH];
        nr_base_dir(base, dir, sizeof(dir));
        if (nr_resolve_imports(ctx, dir, name, out, sizeof(out))) {
            nr_realpath(out);
            return nr_out(ctx, out);
        }
        return nr_out(ctx, name);
    }

    {
        int had_prefix = strncmp(name, "node:", 5) == 0;
        const char *bare = had_prefix ? name + 5 : name;
        if (strchr(bare, ':')) return nr_out(ctx, name);      /* mbjs:std and friends */

        char pkg[128];
        const char *slash = strchr(bare, '/');
        size_t plen = slash ? (size_t)(slash - bare) : strlen(bare);
        if (plen < sizeof(pkg)) {
            memcpy(pkg, bare, plen);
            pkg[plen] = 0;
            if (had_prefix || nr_is_core(pkg)) {
                char lib[NR_PATH];
                if (nr_node_lib(lib, sizeof(lib))) {
                    snprintf(out, sizeof(out), "%s/%s.js", lib, bare);
                    if (nr_is_file(out)) { nr_collapse(out); return nr_out(ctx, out); }
                }
                if (had_prefix) return nr_out(ctx, bare);     /* engine aliases mochi<name> */
            }
        }

        char dir[NR_PATH];
        nr_base_dir(base, dir, sizeof(dir));
        if (nr_resolve_package(ctx, dir, bare, out, sizeof(out))) {
            nr_realpath(out);
            return nr_out(ctx, out);
        }
        return nr_out(ctx, name);
    }

classic:
    /* the engine's default: only a leading ./ or ../ is resolved against the base */
    if (name[0] != '.') return nr_out(ctx, name);
    {
        char dir[NR_PATH];
        nr_dirname(base ? base : "", dir, sizeof(dir));
        snprintf(path, sizeof(path), "%s%s%s", dir, dir[0] ? "/" : "", name);
        nr_collapse(path);
        return nr_out(ctx, path);
    }
}
