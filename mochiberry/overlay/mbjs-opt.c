/*
 * mbjs-opt.c — MochiBerry optimization ladder O0..O10 (implementation).
 *
 * Reconstructed from build_manual/mbjs-opt.o (COFF x86-64, objdump -d -M
 * intel, plus the raw .rdata bytes and the relocation table).  The disassembly
 * was authoritative for control flow and constants; anything that could not be
 * recovered with confidence is marked RECON and implemented as the
 * simplest behaviour consistent with mbjs-opt.h.
 *
 * Recovered facts recorded here for the next archaeologist:
 *
 *   levels[]  static const table of 11 x 32-byte records at .rdata:0x520
 *             { const char *name; const char *flags;
 *               int strip; int dead_asm; int no_debug; }   (4 bytes padding)
 *             name/flags pointers are .rdata addresses 0x23d..0x4ff.
 *
 *   find_tool candidate order, exactly as emitted:
 *     USERPROFILE + "%s\\LLVM\\bin\\%s.exe"
 *     ProgramFiles + "%s\\LLVM\\bin\\%s.exe"
 *     ProgramFiles(x86) + "%s\\LLVM\\bin\\%s.exe"
 *     "\\scoop\\apps\\mingw\\current\\bin\\"
 *     "\\scoop\\apps\\gcc\\current\\bin\\"
 *     "\\scoop\\apps\\llvm\\current\\bin\\"
 *     "\\scoop\\shims\\"
 *     "\\scoop\\apps\\msys2\\current\\mingw64\\bin\\"
 *     PATH entries  dir + "/" + candidate
 *   ".exe" is appended to every candidate before probing; a name that already
 *   carries one simply ends up doubled, which never matches.
 */

#include "mbjs-opt.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------ */
/* constants recovered from .rdata                                     */
/* ------------------------------------------------------------------ */

#define MBJS_LABEL_MAX 0x80   /* dead_asm label scratch size (cmp rcx,0x80) */
#define MBJS_FIND_MAX  0x200  /* find_tool snprintf bound (mov edx,0x200)   */

/* .rdata:0x00f0 */
static const char MBJS_WARN_STRIP[] =
    "mbjsc: warning: '--strip' is redundant at -O%d (stripping is implicit); "
    "flag ignored\n";
/* .rdata:0x0148 */
static const char MBJS_WARN_DEBUG[] =
    "mbjsc: warning: '-g' is redundant at -O%d (no debug info is emitted); "
    "flag ignored\n";

/* ------------------------------------------------------------------ */
/* levels table (.rdata:0x520, see header comment)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    const char *name;      /* +0x00 */
    const char *flags;     /* +0x08 */
    int strip;             /* +0x10 */
    int dead_asm;          /* +0x14 */
    int no_debug;          /* +0x18 */
    int pad_;              /* +0x1c  alignment to the 32-byte stride */
} mbjs_opt_level;

static const mbjs_opt_level levels[MBJS_OPT_MAX + 1] = {
    /* 0 */ { "Raw",         "-O0 -g0", 0, 0, 1, 0 },
    /* 1 */ { "Clean",      "-O1", 0, 0, 0, 0 },
    /* 2 */ { "Solid",      "-O2", 0, 0, 0, 0 },
    /* 3 */ { "Fast",       "-O3", 0, 0, 0, 0 },
    /* 4 */ { "Mochi",      "-O3 -funroll-loops", 0, 0, 0, 0 },
    /* 5 */ { "Mulch",      "-O3 -funroll-loops -fomit-frame-pointer",
                             0, 0, 0, 0 },
    /* 6 */ { "Akari",      "-O3 -funroll-loops -fomit-frame-pointer "
                            "-fno-math-errno", 0, 0, 0, 0 },
    /* 7 */ { "Trace",      "-O3 -funroll-loops -fomit-frame-pointer "
                            "-fno-math-errno -fvisibility=hidden",
                             0, 0, 0, 0 },
    /* 8 */ { "Silicon",    "-O3 -funroll-loops -fomit-frame-pointer "
                            "-fno-math-errno -fvisibility=hidden "
                            "-mtune=native", 0, 0, 0, 0 },
    /* 9 */ { "Nirvana",    "-O3 -funroll-loops -fomit-frame-pointer "
                            "-fno-math-errno -fvisibility=hidden "
                            "-mtune=native -ffast-math -fno-signed-zeros "
                            "-fno-trapping-math", 0, 0, 0, 0 },
    /*10 */ { "The Stripper",
                            "-O3 -funroll-loops -fomit-frame-pointer "
                            "-fno-math-errno -fvisibility=hidden "
                            "-mtune=native -ffast-math -fno-signed-zeros "
                            "-fno-trapping-math -g0 "
                            "-fno-asynchronous-unwind-tables -fno-ident",
                             1, 1, 1, 0 },
};

static int mbjs_opt_index(int level)
{
    if (level > MBJS_OPT_MAX) level = MBJS_OPT_MAX;
    if (level < MBJS_OPT_MIN) level = MBJS_OPT_MIN;
    return level;
}

/* ------------------------------------------------------------------ */
/* tiny helpers (local symbols in the object: read_file / add_export / */
/* quote / find_tool are all `static`)                                 */
/* ------------------------------------------------------------------ */

/* <mbjs_opt_read_file>: fopen(path,"rb"), fseek END, ftell, fseek SET,
 * malloc(len+1), fread, buf[len]=0, *out_len=len, fclose, return buf.
 * Any failure: free + fclose + return NULL with *out_len untouched. */
static char *mbjs_opt_read_file(const char *path, size_t *out_len)
{
    FILE *f;
    long len;
    char *buf;

    *out_len = 0;
    f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    len = ftell(f);
    if (len < 0) { fclose(f); return NULL; }
    if (fseek(f, 0, SEEK_SET) != 0) { fclose(f); return NULL; }
    buf = (char *)malloc((size_t)len + 1);
    if (!buf) { fclose(f); return NULL; }
    if (len > 0 && fread(buf, 1, (size_t)len, f) != (size_t)len) {
        free(buf);
        fclose(f);
        return NULL;
    }
    buf[len] = '\0';
    fclose(f);
    *out_len = (size_t)len;
    return buf;
}

/* <add_export>: grow a NULL-terminated char** vector by one duplicated
 * string.  The extra leading indirection is inferred from the object's
 * `mov rcx,[rbp]` / `mov [rbp],rax` pair.  RECON (exact prototype not in
 * the header). */
static void mbjs_opt_add_export(char ***vec, const char *name, int *count)
{
    size_t n = strlen(name) + 1;
    char *copy = (char *)malloc(n);
    char **grown;
    int i;

    if (!copy) return;
    memcpy(copy, name, n);
    grown = (char **)realloc(*vec, (size_t)(*count + 1) * sizeof(char *));
    if (!grown) { free(copy); return; }
    *vec = grown;
    i = *count;
    *count = i + 1;
    grown[i] = copy;
}

/* <mbjs_opt_quote.constprop.0>: wrap `s` in double quotes when it contains
 * a space, else copy verbatim.  Bounds taken from the mov edx,0x20 /
 * mov edx,0x9 guards.  RECON. */
static void mbjs_opt_quote(char *out, size_t size, const char *s)
{
    if (size == 0) return;
    if (strchr(s, ' ') != NULL)
        snprintf(out, size, "\"%s\"", s);
    else
        snprintf(out, size, "%s", s);
}

/* <mbjs_opt_find_tool.constprop.0>(name in rcx, out in rdx): probe the
 * candidate directories in the order listed in the file header, then PATH.
 * Writes the absolute path of the first existing executable into out
 * (bounded by MBJS_FIND_MAX) and returns 1, or -1 when nothing was found.
 * RECON (control flow and directory order are from the disassembly; buffer
 * sizes are from the mov edx,0x200 / mov edx,0x4b0 immediates). */
static void mbjs_opt_find_result(char *out, const char *full)
{
    /* out is at least MBJS_FIND_MAX bytes (0x200); copy is bounded. */
    size_t n = strlen(full);
    if (n >= MBJS_FIND_MAX) n = MBJS_FIND_MAX - 1;
    memcpy(out, full, n);
    out[n] = '\0';
}

static int mbjs_opt_find_tool(const char *name, char *out)
{
    static const char *const roots[] = {
        "USERPROFILE", "ProgramFiles", "ProgramFiles(x86)", NULL
    };
    static const char *const dirs[] = {
        "\\scoop\\apps\\mingw\\current\\bin\\",
        "\\scoop\\apps\\gcc\\current\\bin\\",
        "\\scoop\\apps\\llvm\\current\\bin\\",
        "\\scoop\\shims\\",
        "\\scoop\\apps\\msys2\\current\\mingw64\\bin\\",
        NULL
    };
    char cand[0x200];       /* mov edx,0x200 in find_tool  */
    char full[0x4b0];       /* mov edx,0x4b0 in find_tool  */
    char envbuf[0x4b0];     /* mov edx,0x4b0 in find_tool  */
    const char *env;
    size_t i;
    FILE *f;

    /* A name given as a path is used verbatim (strchr(name,'/')). */
    if (strchr(name, '/') != NULL) {
        f = fopen(name, "rb");
        if (f) { fclose(f); mbjs_opt_find_result(out, name); return 1; }
        return -1;
    }

    snprintf(cand, MBJS_FIND_MAX, "%s.exe", name);

    for (i = 0; roots[i]; i++) {
        env = getenv(roots[i]);
        if (!env || !*env) continue;
        snprintf(full, sizeof(full), "%s\\LLVM\\bin\\%s", env, cand);
        f = fopen(full, "rb");
        if (f) { fclose(f); mbjs_opt_find_result(out, full); return 1; }
    }

    for (i = 0; dirs[i]; i++) {
        snprintf(full, MBJS_FIND_MAX, "%s%s", dirs[i], cand);
        f = fopen(full, "rb");
        if (f) { fclose(f); mbjs_opt_find_result(out, full); return 1; }
    }

    env = getenv("PATH");
    if (env && *env) {
        strncpy(envbuf, env, sizeof(envbuf) - 1);
        envbuf[sizeof(envbuf) - 1] = '\0';
        {
            char *scan = envbuf;
            while (*scan) {
                char *sep = strchr(scan, ';');
                size_t dlen = sep ? (size_t)(sep - scan) : strlen(scan);
                if (dlen > 0) {
                    if (dlen + strlen(cand) + 2 < sizeof(full)) {
                        memcpy(full, scan, dlen);
                        full[dlen] = '/';
                        memcpy(full + dlen + 1, cand, strlen(cand) + 1);
                        f = fopen(full, "rb");
                        if (f) {
                            fclose(f);
                            mbjs_opt_find_result(out, full);
                            return 1;
                        }
                    }
                }
                if (!sep) break;
                scan = sep + 1;
            }
        }
    }

    return -1;
}

/* ------------------------------------------------------------------ */
/* exported API                                                        */
/* ------------------------------------------------------------------ */

int mbjs_opt_clamp(int level)
{
    if (level > MBJS_OPT_MAX) return MBJS_OPT_MAX;
    if (level < MBJS_OPT_MIN) return MBJS_OPT_MIN;
    return level;
}

const char *mbjs_opt_name(int level)
{
    return levels[mbjs_opt_index(level)].name;
}

const char *mbjs_opt_flags(int level)
{
    return levels[mbjs_opt_index(level)].flags;
}

int mbjs_opt_implies_strip(int level)
{
    return levels[mbjs_opt_index(level)].strip;
}

int mbjs_opt_implies_dead_asm(int level)
{
    return levels[mbjs_opt_index(level)].dead_asm;
}

int mbjs_opt_implies_no_debug(int level)
{
    return levels[mbjs_opt_index(level)].no_debug;
}

void mbjs_opt_warn_redundant(int level, int strip_given, int debug_given)
{
    level = mbjs_opt_index(level);

    if (strip_given && levels[level].strip)
        fprintf(stderr, MBJS_WARN_STRIP, level);

    if (debug_given && levels[level].no_debug)
        fprintf(stderr, MBJS_WARN_DEBUG, level);
}

/* ------------------------------------------------------------------ */
/* mbjs_opt_strip_unwind — remove .seh_* / .cfi_* directives           */
/* ------------------------------------------------------------------ */

static int mbjs_opt_is_ident_char(int c)
{
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') || c == '_';
}

int mbjs_opt_strip_unwind(const char *path)
{
    size_t content_len;
    char *content = mbjs_opt_read_file(path, &content_len);
    char *out;
    size_t olen = 0;
    size_t pos;
    FILE *f;

    if (!content) return -1;

    out = (char *)malloc(content_len + 1);
    if (!out) { free(content); return -1; }

    pos = 0;
    while (pos < content_len) {
        size_t eol = pos;
        while (eol < content_len && content[eol] != '\n') eol++;
        /* RECON: a line whose first identifier starts with ".seh_" or
         * ".cfi_" is dropped entirely. */
        {
            size_t ls = pos;
            while (ls < eol && (content[ls] == ' ' || content[ls] == '\t')) ls++;
            if (!(eol - ls >= 5 && strncmp(content + ls, ".seh_", 5) == 0) &&
                !(eol - ls >= 5 && strncmp(content + ls, ".cfi_", 5) == 0)) {
                memcpy(out + olen, content + pos, eol - pos);
                olen += eol - pos;
                if (eol < content_len) out[olen++] = '\n';
            }
        }
        pos = eol + 1;
    }

    f = fopen(path, "wb");
    if (!f) { free(out); free(content); return -1; }
    if (olen > 0) fwrite(out, 1, olen, f);
    fclose(f);
    free(out);
    free(content);
    return 0;
}

/* ------------------------------------------------------------------ */
/* mbjs_opt_dead_asm — rewrite an assembly file into "dead assembly"   */
/* ------------------------------------------------------------------ */

/* Directives dropped outright.  Each entry records the byte length used by
 * the object's strncmp calls: 8 for `.comment`/`.addrsig`, 12 for
 * `.addrsig_sym`, 5 for `.loc ` (note the trailing space) and `.globl`,
 * 7 for `.debug_`/`.global`, 4 for `.cv_`, `.file` and `.def`. */
static const struct { const char *s; size_t n; } dead_directives[] = {
    { ".file",       4 },
    { ".ident",      6 },
    { ".comment",    8 },
    { ".loc ",       5 },
    { ".cv_",        4 },
    { ".debug_",     7 },
    { ".addrsig",    8 },
    { ".addrsig_sym",12 },
};

/* Lines starting with one of these declare an exported symbol; the name
 * after the first ',' is collected and the symbol keeps its name. */
static const struct { const char *s; size_t n; } export_directives[] = {
    { ".globl",  5 },
    { ".global", 7 },
    { ".def",    4 },
};

/* Rewrite one line in place.  Returns 1 when the line was dropped (a
 * removed directive, or a blank line), 0 when it should be emitted.
 * Export names were already collected by pass 1. */
static int dead_asm_process_line(char *line, size_t len, char **exports,
                                 int nexp, int *labelno)
{
    char *p = line;
    int i;

    /* 1. skip leading blanks (space / tab) */
    while (p < line + len && (*p == ' ' || *p == '\t')) p++;
    if (p >= line + len) return 1;
    if (*p == '\0') return 1;

    /* 2. drop lines that start with a removed directive */
    {
        int drop = 0;
        unsigned k;
        for (k = 0; k < sizeof(dead_directives) / sizeof(dead_directives[0]); k++) {
            if (strncmp(p, dead_directives[k].s, dead_directives[k].n) == 0) {
                drop = 1;
                break;
            }
        }
        if (drop) return 1;
    }

    /* 3. rename every label that is not exported to an anonymous .L<n>.
     * The object walks the collected exports with strcmp (dead_asm+0x891
     * / +0x946) and leaves a match untouched; a label already longer than
     * the 0x80 scratch buffer is also left alone.  RECON: the exact
     * "is this a label" test. */
    if (*p == '.') {
        char name[MBJS_LABEL_MAX];
        size_t nl = 0;
        char *c = p + 1;
        while (*c && *c != ':' && *c != ' ' && *c != '\t' && nl < MBJS_LABEL_MAX - 1)
            name[nl++] = *c++;
        if (nl > 0 && nl < MBJS_LABEL_MAX - 1 && *c == ':') {
            int found = 0;
            name[nl] = '\0';
            for (i = 0; i < nexp; i++) {
                if (exports[i] && strcmp(name, exports[i]) == 0) { found = 1; break; }
            }
            if (!found) {
                char renamed[64];
                size_t rn;
                snprintf(renamed, sizeof(renamed), ".Lanon%d", (*labelno)++);
                rn = strlen(renamed);
                memmove(p + rn, c, (size_t)(line + len - c) + 1);
                memcpy(p, renamed, rn);
            }
        }
    }

    return 0;
}

int mbjs_opt_dead_asm(const char *in_path, const char *out_path)
{
    size_t content_len;
    char *content = mbjs_opt_read_file(in_path, &content_len);
    char **exports = NULL;
    int nexp = 0;
    int labelno = 0;
    size_t pos;
    FILE *f;

    if (!content) return -1;

    /* pass 1: collect export names */
    pos = 0;
    while (pos < content_len) {
        size_t eol = pos;
        char *line;
        char save;
        while (eol < content_len && content[eol] != '\n') eol++;
        save = content[eol];
        content[eol] = '\0';
        line = content + pos;
        while (*line == ' ' || *line == '\t') line++;
        if (*line) {
            int isexp = 0;
            unsigned k;
            for (k = 0; k < sizeof(export_directives) / sizeof(export_directives[0]); k++)
                if (strncmp(line, export_directives[k].s, export_directives[k].n) == 0)
                    { isexp = 1; break; }
            if (isexp) {
                /* GAS puts the name after whitespace (`.globl foo`); the
                 * LLVM/MASM form `.def foo,` uses a comma.  Skip past the
                 * directive token, then take the following identifier. */
                const char *s = line;
                char nm[MBJS_LABEL_MAX];
                size_t n = 0;
                unsigned k;
                for (k = 0;
                     k < sizeof(export_directives) / sizeof(export_directives[0]);
                     k++) {
                    if (strncmp(s, export_directives[k].s,
                                export_directives[k].n) == 0) {
                        s += export_directives[k].n;
                        break;
                    }
                }
                while (*s == ' ' || *s == '\t') s++;
                while (*s && *s != ';' && *s != ',' &&
                       mbjs_opt_is_ident_char((unsigned char)*s) &&
                       n < MBJS_LABEL_MAX - 1)
                    nm[n++] = *s++;
                nm[n] = '\0';
                if (n > 0) mbjs_opt_add_export(&exports, nm, &nexp);
            }
        }
        content[eol] = save;
        pos = eol + 1;
    }

    /* pass 2: rewrite and emit */
    f = fopen(out_path, "wb");
    if (!f) {
        int i;
        for (i = 0; i < nexp; i++) free(exports[i]);
        free(exports);
        free(content);
        return -1;
    }

    pos = 0;
    while (pos < content_len) {
        size_t eol = pos;
        char *line;
        char save;
        while (eol < content_len && content[eol] != '\n') eol++;
        save = content[eol];
        content[eol] = '\0';
        line = content + pos;
        {
            size_t linelen = eol - pos;
            char *copy = (char *)malloc(linelen + 1);
            if (copy) {
                int drop;
                memcpy(copy, line, linelen);
                copy[linelen] = '\0';
                drop = dead_asm_process_line(copy, linelen, exports, nexp,
                                             &labelno);
                if (!drop) {
                    /* RECON: the object has both a "%s\n" and a "%s:%s\n"
                     * fprintf; the "%s:%s\n" site is reachable from the
                     * export-renaming block.  The exact trigger could not
                     * be recovered with confidence, so the simplest
                     * behaviour consistent with the header is used here:
                     * every kept line is emitted verbatim as "%s\n". */
                    fprintf(f, "%s\n", copy);
                }
                free(copy);
            }
        }
        content[eol] = save;
        pos = eol + 1;
    }

    fclose(f);

    {
        int i;
        for (i = 0; i < nexp; i++) free(exports[i]);
        free(exports);
    }
    free(content);
    return 0;
}

/* ------------------------------------------------------------------ */
/* mbjs_opt_strip_binary                                               */
/* ------------------------------------------------------------------ */

/* `%s --strip-all %s` (.rdata:0x0223) */
static int mbjs_opt_run_strip_cmd(const char *tool, const char *path)
{
    char cmd[0x800];
    char quoted[0x230];
    mbjs_opt_quote(quoted, sizeof(quoted), path);
    snprintf(cmd, sizeof(cmd), "%s --strip-all %s", tool, quoted);
    return system(cmd) == 0 ? 0 : -1;
}

int mbjs_opt_strip_binary(const char *path)
{
    char tool[MBJS_FIND_MAX];

    if (mbjs_opt_find_tool("llvm-strip", tool) == 1)
        return mbjs_opt_run_strip_cmd(tool, path);

    if (mbjs_opt_find_tool("strip", tool) == 1)
        return mbjs_opt_run_strip_cmd(tool, path);

    if (mbjs_opt_find_tool("objcopy", tool) == 1)
        return mbjs_opt_run_strip_cmd(tool, path);

    return -1;
}
