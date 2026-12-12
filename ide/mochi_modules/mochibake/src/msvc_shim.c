/*
 * msvc_shim.c — plain-C runtime shims (no MSVC mangling here). The MSVC-mangled
 * aliases are created in msvc_alias.s so GAS accepts the '?' in the names.
 * Together they let the MSVC/libc++-built WebView2LoaderStatic.lib link under
 * MinGW, so mochibake ships with NO WebView2Loader.dll.
 */
#include <stdlib.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

/* ---- /GS buffer security cookie ---- */
uintptr_t __security_cookie = 0x00002B992DDFA232ULL;
void __security_check_cookie(uintptr_t cookie) { (void)cookie; }

/* ---- thread-safe static init hooks ---- */
int _Init_thread_epoch = 0;
void _Init_thread_header(int *p) { (void)p; }
void _Init_thread_footer(int *p) { (void)p; }

/* ---- std::nothrow tag storage (1 byte) ---- */
char std_nothrow_storage;

/* ---- operator new/delete implementations ---- */
void *mc_op_new(size_t n) { return malloc(n ? n : 1); }
void *mc_op_new_nothrow(size_t n) { return malloc(n ? n : 1); }
void  mc_op_delete(void *p) { free(p); }
void  mc_op_delete_sz(void *p) { (void)p; }
void *mc_op_newa(size_t n) { return malloc(n ? n : 1); }
void  mc_op_deletea(void *p) { free(p); }

/* ---- libc++ verbose abort ---- */
void mc_verbose_abort(const char *msg) {
    if (msg) fprintf(stderr, "%s\n", msg);
    abort();
}
