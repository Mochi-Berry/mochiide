/*
 * mochinapi.c — a Node-API (N-API) layer for MochiBerry, as a mochi_module.
 *
 * Lets mbjs load prebuilt Node addons (*.node, e.g. @rspack/binding) without Node.js:
 *
 *   import * as napi from ".../mochinapi_<arch>.so";
 *   const binding = napi.load("/path/to/addon.node");     // == require() of the addon
 *
 * The addon's undefined napi_* symbols bind to the functions below (this module promotes
 * itself to RTLD_GLOBAL before dlopen()ing the addon). Coverage is driven by what real
 * addons import: every napi_* that @rspack/binding 2.x needs is implemented (87 symbols),
 * plus the common rest (create/get for all value types, scopes, references, wraps,
 * externals, buffers, promises, classes, errors, threadsafe functions).
 *
 * Engine model, and how Node's model maps onto it:
 *   - napi_value   pointer to a slot in the env's handle arena (stable chunked array);
 *                  every slot owns one reference (MBJS_DupValue), released when the
 *                  enclosing handle scope (or the native callback) returns.
 *   - napi_ref     strong value while count > 0; at count 0 objects are held through a
 *                  WeakRef (so wrapped objects can be collected, like Node).
 *   - finalizers   GC finalizers cannot run JS, so native finalize callbacks are queued and
 *                  run at the next safe point (after a native callback, or on pump()).
 *   - threadsafe functions: worker threads push to a mutex-protected queue and write one
 *                  byte to a pipe; the JS loader registers os.setReadHandler(pipe, pump)
 *                  while something (a ref'd tsfn or a pending promise) needs the loop alive.
 *
 * Build (Linux/macOS, links the engine that mbjs already loaded):
 *   cc -shared -fPIC -O2 -o mochinapi_$(uname -m).so mochinapi.c -I<mochiberry include> -lmbjs -ldl -lpthread
 */
#define _GNU_SOURCE
#include "mbjs.h"

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define NAPI_EXPORT __attribute__((visibility("default")))
#define NAPI_AUTO_LENGTH SIZE_MAX
#define NAPI_VERSION_SUPPORTED 9

/* ------------------------------------------------------------------ */
/* Node-API types (ABI-compatible with js_native_api_types.h)          */
/* ------------------------------------------------------------------ */
typedef enum {
    napi_ok, napi_invalid_arg, napi_object_expected, napi_string_expected, napi_name_expected,
    napi_function_expected, napi_number_expected, napi_boolean_expected, napi_array_expected,
    napi_generic_failure, napi_pending_exception, napi_cancelled, napi_escape_called_twice,
    napi_handle_scope_mismatch, napi_callback_scope_mismatch, napi_queue_full, napi_closing,
    napi_bigint_expected, napi_date_expected, napi_arraybuffer_expected,
    napi_detachable_arraybuffer_expected, napi_would_deadlock, napi_no_external_buffers_allowed,
    napi_cannot_run_js
} napi_status;

typedef enum {
    napi_undefined, napi_null, napi_boolean, napi_number, napi_string, napi_symbol,
    napi_object, napi_function, napi_external, napi_bigint
} napi_valuetype;

typedef enum {
    napi_int8_array, napi_uint8_array, napi_uint8_clamped_array, napi_int16_array,
    napi_uint16_array, napi_int32_array, napi_uint32_array, napi_float32_array,
    napi_float64_array, napi_bigint64_array, napi_biguint64_array
} napi_typedarray_type;

typedef enum {
    napi_default = 0, napi_writable = 1 << 0, napi_enumerable = 1 << 1,
    napi_configurable = 1 << 2, napi_static = 1 << 10
} napi_property_attributes;

typedef enum { napi_key_include_prototypes, napi_key_own_only } napi_key_collection_mode;
typedef enum {
    napi_key_all_properties = 0, napi_key_writable = 1, napi_key_enumerable = 1 << 1,
    napi_key_configurable = 1 << 2, napi_key_skip_strings = 1 << 3, napi_key_skip_symbols = 1 << 4
} napi_key_filter;
typedef enum { napi_key_keep_numbers, napi_key_numbers_to_strings } napi_key_conversion;
typedef enum { napi_tsfn_release, napi_tsfn_abort } napi_threadsafe_function_release_mode;
typedef enum { napi_tsfn_nonblocking, napi_tsfn_blocking } napi_threadsafe_function_call_mode;

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_ref__ *napi_ref;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_escapable_handle_scope__ *napi_escapable_handle_scope;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_deferred__ *napi_deferred;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef struct napi_async_work__ *napi_async_work;

typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_finalize)(napi_env env, void *data, void *hint);
typedef void (*napi_threadsafe_function_call_js)(napi_env env, napi_value js_callback, void *context, void *data);
typedef void (*napi_cleanup_hook)(void *arg);
typedef void (*napi_async_execute_callback)(napi_env env, void *data);
typedef void (*napi_async_complete_callback)(napi_env env, napi_status status, void *data);

typedef struct {
    const char *utf8name;
    napi_value name;
    napi_callback method;
    napi_callback getter;
    napi_callback setter;
    napi_value value;
    napi_property_attributes attributes;
    void *data;
} napi_property_descriptor;

typedef struct { const char *error_message; void *engine_reserved; uint32_t engine_error_code; napi_status error_code; } napi_extended_error_info;
typedef struct { uint64_t lower; uint64_t upper; } napi_type_tag;
typedef struct { uint32_t major, minor, patch; const char *release; } napi_node_version;

typedef napi_value (*napi_addon_register_func)(napi_env env, napi_value exports);
typedef struct napi_module {
    int nm_version;
    unsigned int nm_flags;
    const char *nm_filename;
    napi_addon_register_func nm_register_func;
    const char *nm_modname;
    void *nm_priv;
    void *reserved[4];
} napi_module;

/* ------------------------------------------------------------------ */
/* env, handles, scopes                                                */
/* ------------------------------------------------------------------ */
#define HBLOCK 1024

typedef struct Finalizer {
    struct Finalizer *next;
    napi_finalize cb;
    void *data, *hint;
} Finalizer;

typedef struct CleanupHook { struct CleanupHook *next; napi_cleanup_hook fn; void *arg; } CleanupHook;

typedef struct TsfnItem { struct TsfnItem *next; void *data; } TsfnItem;

struct napi_threadsafe_function__ {
    napi_env env;
    int32_t func_slot;              /* registry slot of the JS function, -1 if none */
    void *context;
    napi_threadsafe_function_call_js call_js;
    napi_finalize finalize_cb;
    void *finalize_data;
    size_t max_queue, queued;
    size_t thread_count;
    int closing, aborted, finalized, refd;
    TsfnItem *head, *tail;
    pthread_cond_t space;
    struct napi_threadsafe_function__ *next_live;
};

struct napi_env__ {
    MBJSContext *ctx;
    MBJSRuntime *rt;
    MBJSValue *blocks[4096];
    size_t nblocks, nh;
    MBJSValue pending;              /* pending JS exception (MBJS_UNDEFINED if none) */
    int has_pending;
    /*
     * C never owns long-lived JS values: they live in `registry` (a JS array kept on the
     * global object under a private symbol), C keeps slot numbers. When the context is
     * freed the engine collects all of it, so mbjs exits without leak assertions.
     * `helpers` and `registry` are borrowed (owned by the global object).
     */
    MBJSValue helpers;
    MBJSValue registry;
    int32_t *free_slots;
    size_t nfree, capfree;
    int32_t next_slot;
    MBJSAtom wrap_atom, tag_atom, fin_atom;
    napi_extended_error_info last_error;
    Finalizer *finalizers;          /* queued from GC, run at a safe point */
    pthread_mutex_t fin_lock;
    CleanupHook *cleanup;
    void *instance_data;
    napi_finalize instance_finalize;
    void *instance_hint;
    int64_t external_memory;
    /* threadsafe functions */
    pthread_mutex_t q_lock;
    int wake_rd, wake_wr;
    struct napi_threadsafe_function__ *tsfns;   /* live list (main thread only) */
    size_t refd_tsfns, pending_deferreds;
    int32_t keepalive_slot;         /* JS (on:boolean) => void, set by the loader; -1 if none */
    int keepalive_on;
    int shut_down;                  /* shutdown() ran: cleanup hooks done, tsfns closed */
    char *filename;
};

struct napi_callback_info__ {
    MBJSValueConst this_val;
    MBJSValueConst new_target;
    int argc;
    MBJSValueConst *argv;
    void *data;
};

struct napi_ref__ {
    int32_t slot;                   /* registry: strong value, or a WeakRef object when weak */
    uint32_t count;
    int weak;                       /* slot holds a WeakRef */
    int is_object;
};

struct napi_deferred__ { int32_t resolve, reject; };

typedef struct CbRecord {
    napi_env env;
    napi_callback cb;
    void *data;
    int is_class;
} CbRecord;

static MBJSClassID cls_record, cls_external, cls_holder;
static napi_env g_env;              /* one env per process: mbjs runs one engine */

static MBJSValue *slot_at(napi_env env, size_t i) { return &env->blocks[i / HBLOCK][i % HBLOCK]; }

static napi_value H(napi_env env, MBJSValue v) /* takes ownership of v */
{
    size_t b = env->nh / HBLOCK;
    if (b >= env->nblocks) {
        if (b >= sizeof(env->blocks) / sizeof(env->blocks[0])) {
            fprintf(stderr, "[mochinapi] handle arena exhausted (missing handle scope?)\n");
            abort();
        }
        env->blocks[b] = (MBJSValue *)malloc(sizeof(MBJSValue) * HBLOCK);
        if (!env->blocks[b]) abort();
        env->nblocks = b + 1;
    }
    MBJSValue *s = slot_at(env, env->nh++);
    *s = v;
    return (napi_value)s;
}
#define V(x) (*(MBJSValue *)(x))
#define DUP(x) MBJS_DupValue(env->ctx, V(x))

static void close_to(napi_env env, size_t mark)
{
    while (env->nh > mark) {
        env->nh--;
        MBJS_FreeValue(env->ctx, *slot_at(env, env->nh));
    }
}

static napi_status set_status(napi_env env, napi_status s)
{
    if (env) {
        env->last_error.error_code = s;
        env->last_error.error_message = NULL;
    }
    return s;
}
#define CHECK_ENV(env) do { if (!(env)) return napi_invalid_arg; } while (0)
#define CHECK_ARG(env, a) do { if (!(a)) return set_status(env, napi_invalid_arg); } while (0)
#define OK(env) set_status(env, napi_ok)

/* Engine threw: move the exception into the env's pending slot. */
static napi_status take_exception(napi_env env)
{
    MBJSValue e = MBJS_GetException(env->ctx);
    if (env->has_pending) MBJS_FreeValue(env->ctx, env->pending);
    env->pending = e;
    env->has_pending = 1;
    return set_status(env, napi_pending_exception);
}

/* ---- registry: JS-owned storage for values C must keep across calls ---- */
static int32_t reg_put(napi_env env, MBJSValue v /* owned */)
{
    int32_t i = env->nfree ? env->free_slots[--env->nfree] : env->next_slot++;
    MBJS_SetPropertyUint32(env->ctx, env->registry, (uint32_t)i, v);
    return i;
}

static MBJSValue reg_get(napi_env env, int32_t i)   /* new reference */
{
    if (i < 0) return MBJS_UNDEFINED;
    return MBJS_GetPropertyUint32(env->ctx, env->registry, (uint32_t)i);
}

static void reg_set(napi_env env, int32_t i, MBJSValue v /* owned */)
{
    MBJS_SetPropertyUint32(env->ctx, env->registry, (uint32_t)i, v);
}

static void reg_del(napi_env env, int32_t i)
{
    if (i < 0) return;
    MBJS_SetPropertyUint32(env->ctx, env->registry, (uint32_t)i, MBJS_UNDEFINED);
    if (env->nfree == env->capfree) {
        size_t nc = env->capfree ? env->capfree * 2 : 64;
        int32_t *p = (int32_t *)realloc(env->free_slots, nc * sizeof(int32_t));
        if (!p) return;                 /* slot just stays unused */
        env->free_slots = p;
        env->capfree = nc;
    }
    env->free_slots[env->nfree++] = i;
}

static MBJSValue helper(napi_env env, const char *name)
{
    return MBJS_GetPropertyStr(env->ctx, env->helpers, name);
}

/* call a helper; returns new value or MBJS_EXCEPTION */
static MBJSValue call_helper(napi_env env, const char *name, int argc, MBJSValueConst *argv)
{
    MBJSValue f = helper(env, name);
    MBJSValue r = MBJS_Call(env->ctx, f, MBJS_UNDEFINED, argc, argv);
    MBJS_FreeValue(env->ctx, f);
    return r;
}

/* ------------------------------------------------------------------ */
/* finalizers (queued from GC, run at safe points)                     */
/* ------------------------------------------------------------------ */
static void queue_finalizer(napi_env env, napi_finalize cb, void *data, void *hint)
{
    if (!cb || !env) return;
    Finalizer *f = (Finalizer *)malloc(sizeof(*f));
    if (!f) return;
    f->cb = cb; f->data = data; f->hint = hint;
    pthread_mutex_lock(&env->fin_lock);
    f->next = env->finalizers;
    env->finalizers = f;
    pthread_mutex_unlock(&env->fin_lock);
}

static void run_finalizers(napi_env env)
{
    for (;;) {
        pthread_mutex_lock(&env->fin_lock);
        Finalizer *f = env->finalizers;
        env->finalizers = NULL;
        pthread_mutex_unlock(&env->fin_lock);
        if (!f) return;
        while (f) {
            Finalizer *n = f->next;
            size_t mark = env->nh;
            f->cb(env, f->data, f->hint);
            close_to(env, mark);
            free(f);
            f = n;
        }
    }
}

/* holder objects: carry a native finalizer, freed with the object that holds them */
typedef struct Holder { napi_env env; void *data; napi_finalize cb; void *hint; } Holder;

static void holder_finalizer(MBJSRuntime *rt, MBJSValueConst val)
{
    (void)rt;
    Holder *h = (Holder *)MBJS_GetOpaque(val, cls_holder);
    if (!h) h = (Holder *)MBJS_GetOpaque(val, cls_external);
    if (!h) return;
    queue_finalizer(h->env, h->cb, h->data, h->hint);
    free(h);
}

static void record_finalizer(MBJSRuntime *rt, MBJSValueConst val)
{
    (void)rt;
    free(MBJS_GetOpaque(val, cls_record));
}

static MBJSValue new_holder(napi_env env, MBJSClassID cls, void *data, napi_finalize cb, void *hint)
{
    Holder *h = (Holder *)calloc(1, sizeof(*h));
    if (!h) return MBJS_ThrowOutOfMemory(env->ctx);
    h->env = env; h->data = data; h->cb = cb; h->hint = hint;
    MBJSValue o = MBJS_NewObjectClass(env->ctx, (int)cls);
    if (MBJS_IsException(o)) { free(h); return o; }
    MBJS_SetOpaque(o, h);
    return o;
}

/* ------------------------------------------------------------------ */
/* callbacks: JS -> native                                             */
/* ------------------------------------------------------------------ */
static MBJSValue invoke(napi_env env, CbRecord *rec, MBJSValueConst this_val, MBJSValueConst new_target,
                        int argc, MBJSValueConst *argv)
{
    struct napi_callback_info__ ci = { this_val, new_target, argc, argv, rec->data };
    size_t mark = env->nh;
    napi_value r = rec->cb(env, &ci);
    MBJSValue ret = r ? MBJS_DupValue(env->ctx, V(r)) : MBJS_UNDEFINED;
    close_to(env, mark);
    if (env->has_pending) {
        MBJS_FreeValue(env->ctx, ret);
        env->has_pending = 0;
        MBJSValue e = env->pending;
        env->pending = MBJS_UNDEFINED;
        run_finalizers(env);
        return MBJS_Throw(env->ctx, e);
    }
    run_finalizers(env);
    return ret;
}

static MBJSValue trampoline(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv,
                            int magic, MBJSValueConst *data)
{
    (void)magic;
    CbRecord *rec = (CbRecord *)MBJS_GetOpaque(data[0], cls_record);
    if (!rec) return MBJS_ThrowTypeError(ctx, "napi: stale callback");
    napi_env env = rec->env;
    if (rec->is_class) {
        /* constructor bit set: `new C()` passes new.target (a function) as this_val */
        if (!MBJS_IsFunction(ctx, this_val))
            return MBJS_ThrowTypeError(ctx, "Class constructor cannot be invoked without 'new'");
        MBJSValue proto = MBJS_GetPropertyStr(ctx, this_val, "prototype");
        if (MBJS_IsException(proto)) return proto;
        MBJSValue obj = MBJS_IsObject(proto) ? MBJS_NewObjectProto(ctx, proto) : MBJS_NewObject(ctx);
        MBJS_FreeValue(ctx, proto);
        if (MBJS_IsException(obj)) return obj;
        MBJSValue r = invoke(env, rec, obj, this_val, argc, argv);
        if (MBJS_IsException(r)) { MBJS_FreeValue(ctx, obj); return r; }
        if (MBJS_IsObject(r)) { MBJS_FreeValue(ctx, obj); return r; }
        MBJS_FreeValue(ctx, r);
        return obj;
    }
    return invoke(env, rec, this_val, MBJS_UNDEFINED, argc, argv);
}

static MBJSValue new_function(napi_env env, const char *name, size_t len, napi_callback cb, void *data, int is_class)
{
    CbRecord *rec = (CbRecord *)calloc(1, sizeof(*rec));
    if (!rec) return MBJS_ThrowOutOfMemory(env->ctx);
    rec->env = env; rec->cb = cb; rec->data = data; rec->is_class = is_class;
    MBJSValue holder = MBJS_NewObjectClass(env->ctx, (int)cls_record);
    if (MBJS_IsException(holder)) { free(rec); return holder; }
    MBJS_SetOpaque(holder, rec);
    char nbuf[256] = "";
    if (name) {
        size_t n = len == NAPI_AUTO_LENGTH ? strlen(name) : len;
        if (n >= sizeof(nbuf)) n = sizeof(nbuf) - 1;
        memcpy(nbuf, name, n);
        nbuf[n] = 0;
    }
    MBJSValue f = MBJS_NewCFunctionData2(env->ctx, trampoline, nbuf, 0, 0, 1, (MBJSValueConst *)&holder);
    MBJS_FreeValue(env->ctx, holder);
    if (!MBJS_IsException(f) && is_class) MBJS_SetConstructorBit(env->ctx, f, true);
    return f;
}

/* ------------------------------------------------------------------ */
/* basic values                                                        */
/* ------------------------------------------------------------------ */
NAPI_EXPORT napi_status napi_get_undefined(napi_env env, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_UNDEFINED); return OK(env); }
NAPI_EXPORT napi_status napi_get_null(napi_env env, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NULL); return OK(env); }
NAPI_EXPORT napi_status napi_get_global(napi_env env, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_GetGlobalObject(env->ctx)); return OK(env); }
NAPI_EXPORT napi_status napi_get_boolean(napi_env env, bool value, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewBool(env->ctx, value)); return OK(env); }
NAPI_EXPORT napi_status napi_create_object(napi_env env, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewObject(env->ctx)); return OK(env); }
NAPI_EXPORT napi_status napi_create_array(napi_env env, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewArray(env->ctx)); return OK(env); }
NAPI_EXPORT napi_status napi_create_array_with_length(napi_env env, size_t length, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    MBJSValue a = MBJS_NewArray(env->ctx);
    if (length) MBJS_SetLength(env->ctx, a, (int64_t)length);
    *result = H(env, a);
    return OK(env);
}
NAPI_EXPORT napi_status napi_create_double(napi_env env, double v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewFloat64(env->ctx, v)); return OK(env); }
NAPI_EXPORT napi_status napi_create_int32(napi_env env, int32_t v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewInt32(env->ctx, v)); return OK(env); }
NAPI_EXPORT napi_status napi_create_uint32(napi_env env, uint32_t v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewUint32(env->ctx, v)); return OK(env); }
NAPI_EXPORT napi_status napi_create_int64(napi_env env, int64_t v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewFloat64(env->ctx, (double)v)); return OK(env); }

NAPI_EXPORT napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    if (!str && length) return set_status(env, napi_invalid_arg);
    size_t n = length == NAPI_AUTO_LENGTH ? (str ? strlen(str) : 0) : length;
    *result = H(env, MBJS_NewStringLen(env->ctx, str ? str : "", n));
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_string_latin1(napi_env env, const char *str, size_t length, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    size_t n = length == NAPI_AUTO_LENGTH ? (str ? strlen(str) : 0) : length;
    char *u = (char *)malloc(n * 2 + 1);
    if (!u) return set_status(env, napi_generic_failure);
    size_t o = 0;
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)str[i];
        if (c < 0x80) u[o++] = (char)c;
        else { u[o++] = (char)(0xc0 | (c >> 6)); u[o++] = (char)(0x80 | (c & 0x3f)); }
    }
    *result = H(env, MBJS_NewStringLen(env->ctx, u, o));
    free(u);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_string_utf16(napi_env env, const uint16_t *str, size_t length, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    size_t n = 0;
    if (length == NAPI_AUTO_LENGTH) { while (str && str[n]) n++; } else n = length;
    *result = H(env, MBJS_NewStringUTF16(env->ctx, str, n));
    return OK(env);
}

NAPI_EXPORT napi_status node_api_symbol_for(napi_env env, const char *descr, size_t length, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    size_t n = length == NAPI_AUTO_LENGTH ? strlen(descr) : length;
    char *d = (char *)malloc(n + 1);
    if (!d) return set_status(env, napi_generic_failure);
    memcpy(d, descr, n); d[n] = 0;
    *result = H(env, MBJS_NewSymbol(env->ctx, d, true));   /* global registry == Symbol.for */
    free(d);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_symbol(napi_env env, napi_value description, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    const char *d = description ? MBJS_ToCString(env->ctx, V(description)) : NULL;
    *result = H(env, MBJS_NewSymbol(env->ctx, d ? d : "", false));
    if (d) MBJS_FreeCString(env->ctx, d);
    return OK(env);
}

NAPI_EXPORT napi_status napi_typeof(napi_env env, napi_value value, napi_valuetype *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    MBJSValue v = V(value);
    if (MBJS_IsUndefined(v)) *result = napi_undefined;
    else if (MBJS_IsNull(v)) *result = napi_null;
    else if (MBJS_IsBool(v)) *result = napi_boolean;
    else if (MBJS_IsNumber(v)) *result = napi_number;
    else if (MBJS_IsString(v)) *result = napi_string;
    else if (MBJS_IsSymbol(v)) *result = napi_symbol;
    else if (MBJS_IsBigInt(v)) *result = napi_bigint;
    else if (MBJS_IsFunction(env->ctx, v)) *result = napi_function;
    else if (MBJS_IsObject(v) && MBJS_GetClassID(v) == cls_external) *result = napi_external;
    else if (MBJS_IsObject(v)) *result = napi_object;
    else return set_status(env, napi_invalid_arg);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_double(napi_env env, napi_value value, double *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsNumber(V(value))) return set_status(env, napi_number_expected);
    MBJS_ToFloat64(env->ctx, result, V(value));
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_int32(napi_env env, napi_value value, int32_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsNumber(V(value))) return set_status(env, napi_number_expected);
    double d = 0;
    MBJS_ToFloat64(env->ctx, &d, V(value));
    if (d != d || d == 1.0 / 0.0 || d == -1.0 / 0.0) { *result = 0; return OK(env); }
    MBJS_ToInt32(env->ctx, result, V(value));
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_uint32(napi_env env, napi_value value, uint32_t *result)
{
    int32_t i = 0;
    napi_status s = napi_get_value_int32(env, value, &i);
    if (s == napi_ok) *result = (uint32_t)i;
    return s;
}

NAPI_EXPORT napi_status napi_get_value_int64(napi_env env, napi_value value, int64_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsNumber(V(value))) return set_status(env, napi_number_expected);
    double d = 0;
    MBJS_ToFloat64(env->ctx, &d, V(value));
    if (d != d || d == 1.0 / 0.0 || d == -1.0 / 0.0) *result = 0;
    else if (d >= 9223372036854775807.0) *result = INT64_MAX;
    else if (d <= -9223372036854775808.0) *result = INT64_MIN;
    else *result = (int64_t)d;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_bool(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsBool(V(value))) return set_status(env, napi_boolean_expected);
    *result = MBJS_ToBool(env->ctx, V(value)) > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char *buf, size_t bufsize, size_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value);
    if (!MBJS_IsString(V(value))) return set_status(env, napi_string_expected);
    size_t len = 0;
    const char *s = MBJS_ToCStringLen(env->ctx, &len, V(value));
    if (!s) return take_exception(env);
    if (!buf) {
        CHECK_ARG(env, result);
        *result = len;
    } else if (bufsize) {
        size_t n = len < bufsize - 1 ? len : bufsize - 1;
        /* never cut a UTF-8 sequence in half */
        if (n < len) while (n > 0 && ((unsigned char)s[n] & 0xc0) == 0x80) n--;
        memcpy(buf, s, n);
        buf[n] = 0;
        if (result) *result = n;
    } else if (result) *result = 0;
    MBJS_FreeCString(env->ctx, s);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_string_latin1(napi_env env, napi_value value, char *buf, size_t bufsize, size_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value);
    if (!MBJS_IsString(V(value))) return set_status(env, napi_string_expected);
    size_t len = 0;
    const uint16_t *s = MBJS_ToCStringLenUTF16(env->ctx, &len, V(value));
    if (!s) return take_exception(env);
    if (!buf) { if (result) *result = len; }
    else if (bufsize) {
        size_t n = len < bufsize - 1 ? len : bufsize - 1;
        for (size_t i = 0; i < n; i++) buf[i] = (char)(s[i] & 0xff);
        buf[n] = 0;
        if (result) *result = n;
    }
    MBJS_FreeCStringUTF16(env->ctx, s);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_string_utf16(napi_env env, napi_value value, uint16_t *buf, size_t bufsize, size_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value);
    if (!MBJS_IsString(V(value))) return set_status(env, napi_string_expected);
    size_t len = 0;
    const uint16_t *s = MBJS_ToCStringLenUTF16(env->ctx, &len, V(value));
    if (!s) return take_exception(env);
    if (!buf) { CHECK_ARG(env, result); *result = len; }
    else if (bufsize) {
        size_t n = len < bufsize - 1 ? len : bufsize - 1;
        memcpy(buf, s, n * 2);
        buf[n] = 0;
        if (result) *result = n;
    } else if (result) *result = 0;
    MBJS_FreeCStringUTF16(env->ctx, s);
    return OK(env);
}

/* ---- coercion ---- */
NAPI_EXPORT napi_status napi_coerce_to_bool(napi_env env, napi_value value, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    int b = MBJS_ToBool(env->ctx, V(value));
    if (b < 0) return take_exception(env);
    *result = H(env, MBJS_NewBool(env->ctx, b));
    return OK(env);
}
NAPI_EXPORT napi_status napi_coerce_to_number(napi_env env, napi_value value, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    MBJSValue r = MBJS_ToNumber(env->ctx, V(value));
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}
NAPI_EXPORT napi_status napi_coerce_to_object(napi_env env, napi_value value, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    MBJSValue r = MBJS_ToObject(env->ctx, V(value));
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}
NAPI_EXPORT napi_status napi_coerce_to_string(napi_env env, napi_value value, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    MBJSValue r = MBJS_ToString(env->ctx, V(value));
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

/* ---- BigInt (via helper: hex <-> words) ---- */
NAPI_EXPORT napi_status napi_create_bigint_int64(napi_env env, int64_t v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewBigInt64(env->ctx, v)); return OK(env); }
NAPI_EXPORT napi_status napi_create_bigint_uint64(napi_env env, uint64_t v, napi_value *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = H(env, MBJS_NewBigUint64(env->ctx, v)); return OK(env); }

NAPI_EXPORT napi_status napi_create_bigint_words(napi_env env, int sign_bit, size_t word_count, const uint64_t *words, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    if (word_count > 0x7fffffff) return set_status(env, napi_invalid_arg);
    size_t cap = word_count * 16 + 2;
    char *hex = (char *)malloc(cap);
    if (!hex) return set_status(env, napi_generic_failure);
    size_t o = 0;
    for (size_t i = word_count; i-- > 0;) o += (size_t)snprintf(hex + o, cap - o, "%016llx", (unsigned long long)words[i]);
    if (o == 0) { hex[0] = '0'; hex[1] = 0; o = 1; }
    MBJSValue args[2] = { MBJS_NewBool(env->ctx, sign_bit != 0), MBJS_NewStringLen(env->ctx, hex, o) };
    free(hex);
    MBJSValue r = call_helper(env, "bigFromHex", 2, args);
    MBJS_FreeValue(env->ctx, args[1]);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_bigint_words(napi_env env, napi_value value, int *sign_bit, size_t *word_count, uint64_t *words)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, word_count);
    if (!MBJS_IsBigInt(V(value))) return set_status(env, napi_bigint_expected);
    MBJSValue r = call_helper(env, "bigToHex", 1, (MBJSValueConst *)&V(value));
    if (MBJS_IsException(r)) return take_exception(env);
    const char *s = MBJS_ToCString(env->ctx, r);     /* "-ff00" or "ff00" */
    int neg = s[0] == '-';
    const char *h = s + neg;
    size_t hl = strlen(h);
    size_t need = (hl + 15) / 16;
    if (need == 0) need = 1;
    if (!words) {
        *word_count = need;
    } else {
        size_t cap = *word_count;
        for (size_t w = 0; w < cap; w++) {
            uint64_t v = 0;
            if (w < need) {
                size_t end = hl - w * 16 > hl ? 0 : hl - w * 16;
                size_t start = end >= 16 ? end - 16 : 0;
                for (size_t i = start; i < end; i++) {
                    char c = h[i];
                    v = (v << 4) | (uint64_t)(c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10);
                }
            }
            words[w] = v;
        }
        *word_count = need < cap ? need : cap;
        if (sign_bit) *sign_bit = neg;
    }
    if (sign_bit && !words) *sign_bit = neg;
    MBJS_FreeCString(env->ctx, s);
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_bigint_int64(napi_env env, napi_value value, int64_t *result, bool *lossless)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsBigInt(V(value))) return set_status(env, napi_bigint_expected);
    MBJS_ToBigInt64(env->ctx, result, V(value));
    if (lossless) *lossless = true;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_bigint_uint64(napi_env env, napi_value value, uint64_t *result, bool *lossless)
{
    int64_t i = 0;
    napi_status s = napi_get_value_bigint_int64(env, value, &i, lossless);
    if (s == napi_ok) *result = (uint64_t)i;
    return s;
}

/* ------------------------------------------------------------------ */
/* objects and properties                                              */
/* ------------------------------------------------------------------ */
static int key_atom(napi_env env, napi_value key, MBJSAtom *out)
{
    *out = MBJS_ValueToAtom(env->ctx, V(key));
    return *out == MBJS_ATOM_NULL ? -1 : 0;
}

NAPI_EXPORT napi_status napi_set_property(napi_env env, napi_value object, napi_value key, napi_value value)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, key); CHECK_ARG(env, value);
    MBJSAtom a;
    if (key_atom(env, key, &a) < 0) return take_exception(env);
    int r = MBJS_SetProperty(env->ctx, V(object), a, DUP(value));
    MBJS_FreeAtom(env->ctx, a);
    return r < 0 ? take_exception(env) : OK(env);
}

NAPI_EXPORT napi_status napi_get_property(napi_env env, napi_value object, napi_value key, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, key); CHECK_ARG(env, result);
    MBJSAtom a;
    if (key_atom(env, key, &a) < 0) return take_exception(env);
    MBJSValue v = MBJS_GetProperty(env->ctx, V(object), a);
    MBJS_FreeAtom(env->ctx, a);
    if (MBJS_IsException(v)) return take_exception(env);
    *result = H(env, v);
    return OK(env);
}

NAPI_EXPORT napi_status napi_has_property(napi_env env, napi_value object, napi_value key, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, key); CHECK_ARG(env, result);
    MBJSAtom a;
    if (key_atom(env, key, &a) < 0) return take_exception(env);
    int r = MBJS_HasProperty(env->ctx, V(object), a);
    MBJS_FreeAtom(env->ctx, a);
    if (r < 0) return take_exception(env);
    *result = r > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_delete_property(napi_env env, napi_value object, napi_value key, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, key);
    MBJSAtom a;
    if (key_atom(env, key, &a) < 0) return take_exception(env);
    int r = MBJS_DeleteProperty(env->ctx, V(object), a, 0);
    MBJS_FreeAtom(env->ctx, a);
    if (r < 0) return take_exception(env);
    if (result) *result = r > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_has_own_property(napi_env env, napi_value object, napi_value key, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, key); CHECK_ARG(env, result);
    MBJSValue args[2] = { V(object), V(key) };
    MBJSValue r = call_helper(env, "hasOwn", 2, args);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = MBJS_ToBool(env->ctx, r) > 0;
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_set_named_property(napi_env env, napi_value object, const char *name, napi_value value)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, name); CHECK_ARG(env, value);
    if (MBJS_SetPropertyStr(env->ctx, V(object), name, DUP(value)) < 0) return take_exception(env);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_named_property(napi_env env, napi_value object, const char *name, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, name); CHECK_ARG(env, result);
    MBJSValue v = MBJS_GetPropertyStr(env->ctx, V(object), name);
    if (MBJS_IsException(v)) return take_exception(env);
    *result = H(env, v);
    return OK(env);
}

NAPI_EXPORT napi_status napi_has_named_property(napi_env env, napi_value object, const char *name, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, name); CHECK_ARG(env, result);
    MBJSAtom a = MBJS_NewAtom(env->ctx, name);
    int r = MBJS_HasProperty(env->ctx, V(object), a);
    MBJS_FreeAtom(env->ctx, a);
    if (r < 0) return take_exception(env);
    *result = r > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, value);
    if (MBJS_SetPropertyUint32(env->ctx, V(object), index, DUP(value)) < 0) return take_exception(env);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_element(napi_env env, napi_value object, uint32_t index, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, result);
    MBJSValue v = MBJS_GetPropertyUint32(env->ctx, V(object), index);
    if (MBJS_IsException(v)) return take_exception(env);
    *result = H(env, v);
    return OK(env);
}

NAPI_EXPORT napi_status napi_has_element(napi_env env, napi_value object, uint32_t index, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, result);
    MBJSAtom a = MBJS_NewAtomUInt32(env->ctx, index);
    int r = MBJS_HasProperty(env->ctx, V(object), a);
    MBJS_FreeAtom(env->ctx, a);
    if (r < 0) return take_exception(env);
    *result = r > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_delete_element(napi_env env, napi_value object, uint32_t index, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object);
    MBJSAtom a = MBJS_NewAtomUInt32(env->ctx, index);
    int r = MBJS_DeleteProperty(env->ctx, V(object), a, 0);
    MBJS_FreeAtom(env->ctx, a);
    if (r < 0) return take_exception(env);
    if (result) *result = r > 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_array(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsArray(V(value));
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_array_length(napi_env env, napi_value value, uint32_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsArray(V(value))) return set_status(env, napi_array_expected);
    int64_t n = 0;
    if (MBJS_GetLength(env->ctx, V(value), &n) < 0) return take_exception(env);
    *result = (uint32_t)n;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_prototype(napi_env env, napi_value object, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, result);
    MBJSValue r = call_helper(env, "getProto", 1, (MBJSValueConst *)&V(object));
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_property_names(napi_env env, napi_value object, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, result);
    MBJSValue r = call_helper(env, "forInKeys", 1, (MBJSValueConst *)&V(object));
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_all_property_names(napi_env env, napi_value object, napi_key_collection_mode mode,
                                                    napi_key_filter filter, napi_key_conversion conv, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, result);
    MBJSValue args[4] = { V(object), MBJS_NewInt32(env->ctx, (int)mode), MBJS_NewInt32(env->ctx, (int)filter), MBJS_NewInt32(env->ctx, (int)conv) };
    MBJSValue r = call_helper(env, "allKeys", 4, args);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

static int define_one(napi_env env, MBJSValueConst target, const napi_property_descriptor *p)
{
    MBJSContext *ctx = env->ctx;
    MBJSAtom a;
    if (p->utf8name) a = MBJS_NewAtom(ctx, p->utf8name);
    else if (p->name) a = MBJS_ValueToAtom(ctx, V(p->name));
    else return -2;
    if (a == MBJS_ATOM_NULL) return -1;
    int flags = MBJS_PROP_THROW;
    if (p->attributes & napi_enumerable) flags |= MBJS_PROP_ENUMERABLE;
    if (p->attributes & napi_configurable) flags |= MBJS_PROP_CONFIGURABLE;
    int r;
    const char *nm = p->utf8name ? p->utf8name : "";
    if (p->getter || p->setter) {
        MBJSValue g = p->getter ? new_function(env, nm, NAPI_AUTO_LENGTH, p->getter, p->data, 0) : MBJS_UNDEFINED;
        MBJSValue s = p->setter ? new_function(env, nm, NAPI_AUTO_LENGTH, p->setter, p->data, 0) : MBJS_UNDEFINED;
        r = MBJS_DefinePropertyGetSet(ctx, target, a, g, s, flags);
    } else if (p->method) {
        MBJSValue f = new_function(env, nm, NAPI_AUTO_LENGTH, p->method, p->data, 0);
        if (p->attributes & napi_writable) flags |= MBJS_PROP_WRITABLE;
        r = MBJS_DefinePropertyValue(ctx, target, a, f, flags);
    } else {
        if (p->attributes & napi_writable) flags |= MBJS_PROP_WRITABLE;
        r = MBJS_DefinePropertyValue(ctx, target, a, p->value ? MBJS_DupValue(ctx, V(p->value)) : MBJS_UNDEFINED, flags);
    }
    MBJS_FreeAtom(ctx, a);
    return r < 0 ? -1 : 0;
}

NAPI_EXPORT napi_status napi_define_properties(napi_env env, napi_value object, size_t count, const napi_property_descriptor *props)
{
    CHECK_ENV(env); CHECK_ARG(env, object);
    if (count && !props) return set_status(env, napi_invalid_arg);
    for (size_t i = 0; i < count; i++) {
        int r = define_one(env, V(object), &props[i]);
        if (r == -2) return set_status(env, napi_name_expected);
        if (r < 0) return take_exception(env);
    }
    return OK(env);
}

NAPI_EXPORT napi_status napi_object_freeze(napi_env env, napi_value object)
{
    CHECK_ENV(env); CHECK_ARG(env, object);
    MBJSValue r = call_helper(env, "freeze", 1, (MBJSValueConst *)&V(object));
    if (MBJS_IsException(r)) return take_exception(env);
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_object_seal(napi_env env, napi_value object)
{
    CHECK_ENV(env); CHECK_ARG(env, object);
    MBJSValue r = call_helper(env, "seal", 1, (MBJSValueConst *)&V(object));
    if (MBJS_IsException(r)) return take_exception(env);
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_strict_equals(napi_env env, napi_value lhs, napi_value rhs, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, lhs); CHECK_ARG(env, rhs); CHECK_ARG(env, result);
    *result = MBJS_IsStrictEqual(env->ctx, V(lhs), V(rhs));
    return OK(env);
}

NAPI_EXPORT napi_status napi_instanceof(napi_env env, napi_value object, napi_value constructor, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, constructor); CHECK_ARG(env, result);
    if (!MBJS_IsFunction(env->ctx, V(constructor))) {
        MBJS_ThrowTypeError(env->ctx, "Constructor must be a function");
        take_exception(env);
        return set_status(env, napi_function_expected);
    }
    int r = MBJS_IsInstanceOf(env->ctx, V(object), V(constructor));
    if (r < 0) return take_exception(env);
    *result = r > 0;
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* functions, calls, classes                                           */
/* ------------------------------------------------------------------ */
NAPI_EXPORT napi_status napi_create_function(napi_env env, const char *utf8name, size_t length, napi_callback cb, void *data, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, cb); CHECK_ARG(env, result);
    MBJSValue f = new_function(env, utf8name, length, cb, data, 0);
    if (MBJS_IsException(f)) return take_exception(env);
    *result = H(env, f);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_cb_info(napi_env env, napi_callback_info info, size_t *argc, napi_value *argv, napi_value *this_arg, void **data)
{
    CHECK_ENV(env); CHECK_ARG(env, info);
    if (argv && argc) {
        for (size_t i = 0; i < *argc; i++)
            argv[i] = H(env, (int)i < info->argc ? MBJS_DupValue(env->ctx, info->argv[i]) : MBJS_UNDEFINED);
    }
    if (argc) *argc = (size_t)info->argc;
    if (this_arg) *this_arg = H(env, MBJS_DupValue(env->ctx, info->this_val));
    if (data) *data = info->data;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_new_target(napi_env env, napi_callback_info info, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, info); CHECK_ARG(env, result);
    *result = MBJS_IsUndefined(info->new_target) ? NULL : H(env, MBJS_DupValue(env->ctx, info->new_target));
    return OK(env);
}

NAPI_EXPORT napi_status napi_call_function(napi_env env, napi_value recv, napi_value func, size_t argc, const napi_value *argv, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, func);
    if (env->has_pending) return set_status(env, napi_pending_exception);
    if (!MBJS_IsFunction(env->ctx, V(func))) return set_status(env, napi_function_expected);
    MBJSValue stackargs[16];
    MBJSValue *args = argc <= 16 ? stackargs : (MBJSValue *)malloc(sizeof(MBJSValue) * argc);
    for (size_t i = 0; i < argc; i++) args[i] = V(argv[i]);
    MBJSValue r = MBJS_Call(env->ctx, V(func), recv ? V(recv) : MBJS_UNDEFINED, (int)argc, args);
    if (args != stackargs) free(args);
    if (MBJS_IsException(r)) return take_exception(env);
    if (result) *result = H(env, r); else MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_new_instance(napi_env env, napi_value cons, size_t argc, const napi_value *argv, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, cons); CHECK_ARG(env, result);
    MBJSValue stackargs[16];
    MBJSValue *args = argc <= 16 ? stackargs : (MBJSValue *)malloc(sizeof(MBJSValue) * argc);
    for (size_t i = 0; i < argc; i++) args[i] = V(argv[i]);
    MBJSValue r = MBJS_CallConstructor(env->ctx, V(cons), (int)argc, args);
    if (args != stackargs) free(args);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_define_class(napi_env env, const char *utf8name, size_t length, napi_callback constructor, void *data,
                                          size_t property_count, const napi_property_descriptor *properties, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, constructor); CHECK_ARG(env, result);
    MBJSContext *ctx = env->ctx;
    MBJSValue ctor = new_function(env, utf8name, length, constructor, data, 1);
    if (MBJS_IsException(ctor)) return take_exception(env);
    MBJSValue proto = MBJS_NewObject(ctx);
    MBJS_SetConstructor(ctx, ctor, proto);
    for (size_t i = 0; i < property_count; i++) {
        const napi_property_descriptor *p = &properties[i];
        int r = define_one(env, (p->attributes & napi_static) ? ctor : proto, p);
        if (r < 0) {
            MBJS_FreeValue(ctx, proto);
            MBJS_FreeValue(ctx, ctor);
            return r == -2 ? set_status(env, napi_name_expected) : take_exception(env);
        }
    }
    MBJS_FreeValue(ctx, proto);
    *result = H(env, ctor);
    return OK(env);
}

NAPI_EXPORT napi_status napi_run_script(napi_env env, napi_value script, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, script); CHECK_ARG(env, result);
    if (!MBJS_IsString(V(script))) return set_status(env, napi_string_expected);
    size_t len = 0;
    const char *src = MBJS_ToCStringLen(env->ctx, &len, V(script));
    MBJSValue r = MBJS_Eval(env->ctx, src, len, "<napi_run_script>", MBJS_EVAL_TYPE_GLOBAL);
    MBJS_FreeCString(env->ctx, src);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* errors and exceptions                                               */
/* ------------------------------------------------------------------ */
static MBJSValue make_error(napi_env env, const char *kind, MBJSValueConst code, MBJSValueConst msg)
{
    MBJSValue args[3] = { MBJS_NewString(env->ctx, kind), MBJS_DupValue(env->ctx, msg), MBJS_DupValue(env->ctx, code) };
    MBJSValue r = call_helper(env, "mkError", 3, args);
    for (int i = 0; i < 3; i++) MBJS_FreeValue(env->ctx, args[i]);
    return r;
}

static napi_status create_err(napi_env env, const char *kind, napi_value code, napi_value msg, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, msg); CHECK_ARG(env, result);
    if (!MBJS_IsString(V(msg))) return set_status(env, napi_string_expected);
    MBJSValue e = make_error(env, kind, code ? V(code) : MBJS_UNDEFINED, V(msg));
    if (MBJS_IsException(e)) return take_exception(env);
    *result = H(env, e);
    return OK(env);
}
NAPI_EXPORT napi_status napi_create_error(napi_env env, napi_value code, napi_value msg, napi_value *result) { return create_err(env, "Error", code, msg, result); }
NAPI_EXPORT napi_status napi_create_type_error(napi_env env, napi_value code, napi_value msg, napi_value *result) { return create_err(env, "TypeError", code, msg, result); }
NAPI_EXPORT napi_status napi_create_range_error(napi_env env, napi_value code, napi_value msg, napi_value *result) { return create_err(env, "RangeError", code, msg, result); }
NAPI_EXPORT napi_status node_api_create_syntax_error(napi_env env, napi_value code, napi_value msg, napi_value *result) { return create_err(env, "SyntaxError", code, msg, result); }

NAPI_EXPORT napi_status napi_throw(napi_env env, napi_value error)
{
    CHECK_ENV(env); CHECK_ARG(env, error);
    if (env->has_pending) MBJS_FreeValue(env->ctx, env->pending);
    env->pending = DUP(error);
    env->has_pending = 1;
    return OK(env);
}

static napi_status throw_kind(napi_env env, const char *kind, const char *code, const char *msg)
{
    CHECK_ENV(env);
    MBJSValue m = MBJS_NewString(env->ctx, msg ? msg : "");
    MBJSValue c = code ? MBJS_NewString(env->ctx, code) : MBJS_UNDEFINED;
    MBJSValue e = make_error(env, kind, c, m);
    MBJS_FreeValue(env->ctx, m);
    MBJS_FreeValue(env->ctx, c);
    if (MBJS_IsException(e)) return take_exception(env);
    if (env->has_pending) MBJS_FreeValue(env->ctx, env->pending);
    env->pending = e;
    env->has_pending = 1;
    return OK(env);
}
NAPI_EXPORT napi_status napi_throw_error(napi_env env, const char *code, const char *msg) { return throw_kind(env, "Error", code, msg); }
NAPI_EXPORT napi_status napi_throw_type_error(napi_env env, const char *code, const char *msg) { return throw_kind(env, "TypeError", code, msg); }
NAPI_EXPORT napi_status napi_throw_range_error(napi_env env, const char *code, const char *msg) { return throw_kind(env, "RangeError", code, msg); }
NAPI_EXPORT napi_status node_api_throw_syntax_error(napi_env env, const char *code, const char *msg) { return throw_kind(env, "SyntaxError", code, msg); }

NAPI_EXPORT napi_status napi_is_error(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsError(V(value));
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_exception_pending(napi_env env, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    *result = env->has_pending != 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_and_clear_last_exception(napi_env env, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    if (!env->has_pending) { *result = H(env, MBJS_UNDEFINED); return OK(env); }
    *result = H(env, env->pending);
    env->pending = MBJS_UNDEFINED;
    env->has_pending = 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_last_error_info(napi_env env, const napi_extended_error_info **result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    static const char *msgs[] = { NULL, "Invalid argument", "An object was expected", "A string was expected",
        "A string or symbol was expected", "A function was expected", "A number was expected",
        "A boolean was expected", "An array was expected", "Unknown failure", "An exception is pending",
        "The async work item was cancelled", "napi_escape_handle already called on scope",
        "Invalid handle scope usage", "Invalid callback scope usage", "Thread-safe function queue is full",
        "Thread-safe function handle is closing", "A bigint was expected", "A date was expected",
        "An arraybuffer was expected", "A detachable arraybuffer was expected",
        "Main thread would deadlock", "External buffers are not allowed", "Cannot run JavaScript" };
    int c = env->last_error.error_code;
    env->last_error.error_message = c >= 0 && c < (int)(sizeof(msgs) / sizeof(msgs[0])) ? msgs[c] : NULL;
    *result = &env->last_error;
    return napi_ok;
}

NAPI_EXPORT void napi_fatal_error(const char *location, size_t location_len, const char *message, size_t message_len)
{
    fprintf(stderr, "FATAL ERROR: %.*s %.*s\n",
            (int)(location_len == NAPI_AUTO_LENGTH ? (location ? strlen(location) : 0) : location_len), location ? location : "",
            (int)(message_len == NAPI_AUTO_LENGTH ? (message ? strlen(message) : 0) : message_len), message ? message : "");
    abort();
}

NAPI_EXPORT napi_status napi_fatal_exception(napi_env env, napi_value err)
{
    CHECK_ENV(env); CHECK_ARG(env, err);
    MBJSValue r = call_helper(env, "uncaught", 1, (MBJSValueConst *)&V(err));
    if (MBJS_IsException(r)) MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx));
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* handle scopes                                                       */
/* ------------------------------------------------------------------ */
NAPI_EXPORT napi_status napi_open_handle_scope(napi_env env, napi_handle_scope *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    *result = (napi_handle_scope)(uintptr_t)(env->nh + 1);
    return OK(env);
}

NAPI_EXPORT napi_status napi_close_handle_scope(napi_env env, napi_handle_scope scope)
{
    CHECK_ENV(env); CHECK_ARG(env, scope);
    size_t mark = (size_t)(uintptr_t)scope - 1;
    if (mark > env->nh) return set_status(env, napi_handle_scope_mismatch);
    close_to(env, mark);
    return OK(env);
}

/* escapable: the scope reserves one slot below its mark for the escaped value */
NAPI_EXPORT napi_status napi_open_escapable_handle_scope(napi_env env, napi_escapable_handle_scope *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    H(env, MBJS_UNDEFINED);
    *result = (napi_escapable_handle_scope)(uintptr_t)(env->nh + 1);
    return OK(env);
}

NAPI_EXPORT napi_status napi_close_escapable_handle_scope(napi_env env, napi_escapable_handle_scope scope)
{
    return napi_close_handle_scope(env, (napi_handle_scope)scope);
}

NAPI_EXPORT napi_status napi_escape_handle(napi_env env, napi_escapable_handle_scope scope, napi_value escapee, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, scope); CHECK_ARG(env, escapee); CHECK_ARG(env, result);
    size_t mark = (size_t)(uintptr_t)scope - 1;
    if (mark == 0) return set_status(env, napi_handle_scope_mismatch);
    MBJSValue *slot = slot_at(env, mark - 1);
    if (!MBJS_IsUndefined(*slot)) return set_status(env, napi_escape_called_twice);
    *slot = DUP(escapee);
    *result = (napi_value)slot;
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* references                                                          */
/* ------------------------------------------------------------------ */
static void ref_make_weak(napi_env env, napi_ref r)
{
    if (r->weak || !r->is_object) return;
    MBJSValue v = reg_get(env, r->slot);
    MBJSValue w = call_helper(env, "mkWeak", 1, (MBJSValueConst *)&v);
    MBJS_FreeValue(env->ctx, v);
    if (MBJS_IsException(w)) { MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx)); return; }
    reg_set(env, r->slot, w);
    r->weak = 1;
}

static void ref_make_strong(napi_env env, napi_ref r)
{
    if (!r->weak) return;
    MBJSValue w = reg_get(env, r->slot);
    MBJSValue v = call_helper(env, "deref", 1, (MBJSValueConst *)&w);
    MBJS_FreeValue(env->ctx, w);
    if (MBJS_IsException(v)) { MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx)); v = MBJS_UNDEFINED; }
    reg_set(env, r->slot, v);
    r->weak = 0;
}

NAPI_EXPORT napi_status napi_create_reference(napi_env env, napi_value value, uint32_t initial_refcount, napi_ref *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    napi_ref r = (napi_ref)calloc(1, sizeof(*r));
    if (!r) return set_status(env, napi_generic_failure);
    r->slot = reg_put(env, DUP(value));
    r->count = initial_refcount;
    r->is_object = MBJS_IsObject(V(value)) || MBJS_IsFunction(env->ctx, V(value));
    if (initial_refcount == 0) ref_make_weak(env, r);
    *result = r;
    return OK(env);
}

NAPI_EXPORT napi_status napi_delete_reference(napi_env env, napi_ref ref)
{
    CHECK_ENV(env); CHECK_ARG(env, ref);
    reg_del(env, ref->slot);
    free(ref);
    return OK(env);
}

NAPI_EXPORT napi_status napi_reference_ref(napi_env env, napi_ref ref, uint32_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, ref);
    if (ref->count == 0) ref_make_strong(env, ref);
    ref->count++;
    if (result) *result = ref->count;
    return OK(env);
}

NAPI_EXPORT napi_status napi_reference_unref(napi_env env, napi_ref ref, uint32_t *result)
{
    CHECK_ENV(env); CHECK_ARG(env, ref);
    if (ref->count == 0) return set_status(env, napi_generic_failure);
    if (--ref->count == 0) ref_make_weak(env, ref);
    if (result) *result = ref->count;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_reference_value(napi_env env, napi_ref ref, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, ref); CHECK_ARG(env, result);
    MBJSValue held = reg_get(env, ref->slot);
    if (ref->weak) {
        MBJSValue v = call_helper(env, "deref", 1, (MBJSValueConst *)&held);
        MBJS_FreeValue(env->ctx, held);
        if (MBJS_IsException(v)) return take_exception(env);
        if (MBJS_IsUndefined(v)) { *result = NULL; return OK(env); }
        *result = H(env, v);
    } else {
        *result = H(env, held);
    }
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* wrap, externals, finalizers, type tags                              */
/* ------------------------------------------------------------------ */
NAPI_EXPORT napi_status napi_wrap(napi_env env, napi_value js_object, void *native_object, napi_finalize finalize_cb,
                                  void *finalize_hint, napi_ref *result)
{
    CHECK_ENV(env); CHECK_ARG(env, js_object);
    MBJSContext *ctx = env->ctx;
    if (!MBJS_IsObject(V(js_object))) return set_status(env, napi_object_expected);
    MBJSValue old = MBJS_GetProperty(ctx, V(js_object), env->wrap_atom);
    int had = MBJS_IsObject(old);
    MBJS_FreeValue(ctx, old);
    if (had) return set_status(env, napi_invalid_arg);
    MBJSValue h = new_holder(env, cls_holder, native_object, finalize_cb, finalize_hint);
    if (MBJS_IsException(h)) return take_exception(env);
    if (MBJS_DefinePropertyValue(ctx, V(js_object), env->wrap_atom, h, MBJS_PROP_CONFIGURABLE) < 0) return take_exception(env);
    if (result) return napi_create_reference(env, js_object, 0, result);
    return OK(env);
}

static Holder *wrap_holder(napi_env env, MBJSValueConst obj, MBJSValue *out)
{
    MBJSValue h = MBJS_GetProperty(env->ctx, obj, env->wrap_atom);
    Holder *p = MBJS_IsObject(h) ? (Holder *)MBJS_GetOpaque(h, cls_holder) : NULL;
    if (out) *out = h; else MBJS_FreeValue(env->ctx, h);
    return p;
}

NAPI_EXPORT napi_status napi_unwrap(napi_env env, napi_value js_object, void **result)
{
    CHECK_ENV(env); CHECK_ARG(env, js_object); CHECK_ARG(env, result);
    if (!MBJS_IsObject(V(js_object))) return set_status(env, napi_object_expected);
    Holder *h = wrap_holder(env, V(js_object), NULL);
    if (!h) return set_status(env, napi_invalid_arg);
    *result = h->data;
    return OK(env);
}

NAPI_EXPORT napi_status napi_remove_wrap(napi_env env, napi_value js_object, void **result)
{
    CHECK_ENV(env); CHECK_ARG(env, js_object);
    MBJSValue hv;
    Holder *h = wrap_holder(env, V(js_object), &hv);
    if (!h) { MBJS_FreeValue(env->ctx, hv); return set_status(env, napi_invalid_arg); }
    if (result) *result = h->data;
    h->cb = NULL;  /* removed: the finalizer must not run */
    MBJS_FreeValue(env->ctx, hv);
    MBJS_DeleteProperty(env->ctx, V(js_object), env->wrap_atom, 0);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_external(napi_env env, void *data, napi_finalize finalize_cb, void *finalize_hint, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    MBJSValue o = new_holder(env, cls_external, data, finalize_cb, finalize_hint);
    if (MBJS_IsException(o)) return take_exception(env);
    *result = H(env, o);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_value_external(napi_env env, napi_value value, void **result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    Holder *h = MBJS_IsObject(V(value)) ? (Holder *)MBJS_GetOpaque(V(value), cls_external) : NULL;
    if (!h) return set_status(env, napi_invalid_arg);
    *result = h->data;
    return OK(env);
}

NAPI_EXPORT napi_status napi_add_finalizer(napi_env env, napi_value js_object, void *data, napi_finalize finalize_cb,
                                           void *finalize_hint, napi_ref *result)
{
    CHECK_ENV(env); CHECK_ARG(env, js_object); CHECK_ARG(env, finalize_cb);
    MBJSContext *ctx = env->ctx;
    if (!MBJS_IsObject(V(js_object))) return set_status(env, napi_object_expected);
    MBJSValue list = MBJS_GetProperty(ctx, V(js_object), env->fin_atom);
    if (!MBJS_IsArray(list)) {
        MBJS_FreeValue(ctx, list);
        list = MBJS_NewArray(ctx);
        if (MBJS_DefinePropertyValue(ctx, V(js_object), env->fin_atom, MBJS_DupValue(ctx, list), MBJS_PROP_CONFIGURABLE) < 0) {
            MBJS_FreeValue(ctx, list);
            return take_exception(env);
        }
    }
    int64_t n = 0;
    MBJS_GetLength(ctx, list, &n);
    MBJSValue h = new_holder(env, cls_holder, data, finalize_cb, finalize_hint);
    MBJS_SetPropertyUint32(ctx, list, (uint32_t)n, h);
    MBJS_FreeValue(ctx, list);
    if (result) return napi_create_reference(env, js_object, 0, result);
    return OK(env);
}

NAPI_EXPORT napi_status napi_type_tag_object(napi_env env, napi_value object, const napi_type_tag *tag)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, tag);
    if (!MBJS_IsObject(V(object))) return set_status(env, napi_object_expected);
    MBJSValue old = MBJS_GetProperty(env->ctx, V(object), env->tag_atom);
    int had = !MBJS_IsUndefined(old);
    MBJS_FreeValue(env->ctx, old);
    if (had) return set_status(env, napi_invalid_arg);
    char buf[40];
    snprintf(buf, sizeof(buf), "%016llx%016llx", (unsigned long long)tag->upper, (unsigned long long)tag->lower);
    if (MBJS_DefinePropertyValue(env->ctx, V(object), env->tag_atom, MBJS_NewString(env->ctx, buf), 0) < 0) return take_exception(env);
    return OK(env);
}

NAPI_EXPORT napi_status napi_check_object_type_tag(napi_env env, napi_value object, const napi_type_tag *tag, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, object); CHECK_ARG(env, tag); CHECK_ARG(env, result);
    *result = false;
    if (!MBJS_IsObject(V(object))) return set_status(env, napi_object_expected);
    MBJSValue v = MBJS_GetProperty(env->ctx, V(object), env->tag_atom);
    if (MBJS_IsString(v)) {
        char buf[40];
        snprintf(buf, sizeof(buf), "%016llx%016llx", (unsigned long long)tag->upper, (unsigned long long)tag->lower);
        const char *s = MBJS_ToCString(env->ctx, v);
        *result = s && strcmp(s, buf) == 0;
        if (s) MBJS_FreeCString(env->ctx, s);
    }
    MBJS_FreeValue(env->ctx, v);
    return OK(env);
}

NAPI_EXPORT napi_status napi_adjust_external_memory(napi_env env, int64_t change, int64_t *result)
{
    CHECK_ENV(env);
    env->external_memory += change;
    if (result) *result = env->external_memory;
    return OK(env);
}

NAPI_EXPORT napi_status napi_set_instance_data(napi_env env, void *data, napi_finalize finalize_cb, void *finalize_hint)
{
    CHECK_ENV(env);
    env->instance_data = data;
    env->instance_finalize = finalize_cb;
    env->instance_hint = finalize_hint;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_instance_data(napi_env env, void **data)
{
    CHECK_ENV(env); CHECK_ARG(env, data);
    *data = env->instance_data;
    return OK(env);
}

NAPI_EXPORT napi_status napi_add_env_cleanup_hook(napi_env env, napi_cleanup_hook fun, void *arg)
{
    CHECK_ENV(env); CHECK_ARG(env, fun);
    CleanupHook *h = (CleanupHook *)malloc(sizeof(*h));
    if (!h) return set_status(env, napi_generic_failure);
    h->fn = fun; h->arg = arg; h->next = env->cleanup;
    env->cleanup = h;
    return OK(env);
}

NAPI_EXPORT napi_status napi_remove_env_cleanup_hook(napi_env env, napi_cleanup_hook fun, void *arg)
{
    CHECK_ENV(env); CHECK_ARG(env, fun);
    for (CleanupHook **p = &env->cleanup; *p; p = &(*p)->next) {
        if ((*p)->fn == fun && (*p)->arg == arg) {
            CleanupHook *d = *p;
            *p = d->next;
            free(d);
            break;
        }
    }
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* ArrayBuffer, TypedArray, Buffer                                     */
/* ------------------------------------------------------------------ */
static void *free_realloc(MBJSRuntime *rt, void *opaque, void *ptr, size_t size)
{
    (void)rt; (void)opaque;
    if (size == 0) { free(ptr); return NULL; }
    return realloc(ptr, size);
}

typedef struct ExtBuf { napi_env env; napi_finalize cb; void *hint; } ExtBuf;

static void *external_realloc(MBJSRuntime *rt, void *opaque, void *ptr, size_t size)
{
    (void)rt;
    ExtBuf *e = (ExtBuf *)opaque;
    if (size != 0) return NULL;          /* external memory is never resized */
    if (e) { queue_finalizer(e->env, e->cb, ptr, e->hint); free(e); }
    return NULL;
}

static MBJSValue to_buffer(napi_env env, MBJSValue u8)
{
    /* Node's Buffer is a Uint8Array subclass: use Buffer.prototype when a Buffer global exists */
    MBJSValue r = call_helper(env, "asBuffer", 1, (MBJSValueConst *)&u8);
    if (MBJS_IsException(r)) { MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx)); return u8; }
    MBJS_FreeValue(env->ctx, r);
    return u8;
}

NAPI_EXPORT napi_status napi_create_arraybuffer(napi_env env, size_t byte_length, void **data, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    uint8_t *buf = (uint8_t *)calloc(1, byte_length ? byte_length : 1);
    if (!buf) return set_status(env, napi_generic_failure);
    MBJSValue ab = MBJS_NewArrayBuffer(env->ctx, buf, byte_length, 0, free_realloc, NULL, false);
    if (MBJS_IsException(ab)) { free(buf); return take_exception(env); }
    if (data) *data = buf;
    *result = H(env, ab);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_external_arraybuffer(napi_env env, void *external_data, size_t byte_length,
                                                         napi_finalize finalize_cb, void *finalize_hint, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    ExtBuf *e = (ExtBuf *)calloc(1, sizeof(*e));
    if (!e) return set_status(env, napi_generic_failure);
    e->env = env; e->cb = finalize_cb; e->hint = finalize_hint;
    MBJSValue ab = MBJS_NewArrayBuffer(env->ctx, (uint8_t *)external_data, byte_length, 0, external_realloc, e, false);
    if (MBJS_IsException(ab)) { free(e); return take_exception(env); }
    *result = H(env, ab);
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_arraybuffer_info(napi_env env, napi_value arraybuffer, void **data, size_t *byte_length)
{
    CHECK_ENV(env); CHECK_ARG(env, arraybuffer);
    size_t n = 0;
    uint8_t *p = MBJS_GetArrayBuffer(env->ctx, &n, V(arraybuffer));
    if (!p && !MBJS_IsArrayBuffer(V(arraybuffer))) { MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx)); return set_status(env, napi_arraybuffer_expected); }
    if (data) *data = p;
    if (byte_length) *byte_length = n;
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_arraybuffer(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsArrayBuffer(V(value));
    return OK(env);
}

static const MBJSTypedArrayEnum TA_MAP[] = {
    MBJS_TYPED_ARRAY_INT8, MBJS_TYPED_ARRAY_UINT8, MBJS_TYPED_ARRAY_UINT8C, MBJS_TYPED_ARRAY_INT16,
    MBJS_TYPED_ARRAY_UINT16, MBJS_TYPED_ARRAY_INT32, MBJS_TYPED_ARRAY_UINT32, MBJS_TYPED_ARRAY_FLOAT32,
    MBJS_TYPED_ARRAY_FLOAT64, MBJS_TYPED_ARRAY_BIG_INT64, MBJS_TYPED_ARRAY_BIG_UINT64
};
static const size_t TA_SIZE[] = { 1, 1, 1, 2, 2, 4, 4, 4, 8, 8, 8 };

NAPI_EXPORT napi_status napi_create_typedarray(napi_env env, napi_typedarray_type type, size_t length, napi_value arraybuffer,
                                               size_t byte_offset, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, arraybuffer); CHECK_ARG(env, result);
    if ((unsigned)type > napi_biguint64_array) return set_status(env, napi_invalid_arg);
    if (byte_offset % TA_SIZE[type]) {
        MBJS_ThrowRangeError(env->ctx, "start offset of TypedArray should be a multiple of %zu", TA_SIZE[type]);
        return take_exception(env);
    }
    MBJSValue args[3] = { V(arraybuffer), MBJS_NewFloat64(env->ctx, (double)byte_offset), MBJS_NewFloat64(env->ctx, (double)length) };
    MBJSValue ta = MBJS_NewTypedArray(env->ctx, 3, args, TA_MAP[type]);
    if (MBJS_IsException(ta)) return take_exception(env);
    *result = H(env, ta);
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_typedarray(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsObject(V(value)) && MBJS_GetTypedArrayType(V(value)) >= 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_typedarray_info(napi_env env, napi_value typedarray, napi_typedarray_type *type, size_t *length,
                                                 void **data, napi_value *arraybuffer, size_t *byte_offset)
{
    CHECK_ENV(env); CHECK_ARG(env, typedarray);
    int t = MBJS_GetTypedArrayType(V(typedarray));
    if (t < 0) return set_status(env, napi_invalid_arg);
    size_t off = 0, blen = 0, bpe = 1;
    MBJSValue ab = MBJS_GetTypedArrayBuffer(env->ctx, V(typedarray), &off, &blen, &bpe);
    if (MBJS_IsException(ab)) return take_exception(env);
    if (type) {
        napi_typedarray_type nt = napi_uint8_array;
        for (int i = 0; i <= napi_biguint64_array; i++) if ((int)TA_MAP[i] == t) { nt = (napi_typedarray_type)i; break; }
        *type = nt;
    }
    if (length) *length = bpe ? blen / bpe : 0;
    if (data) { size_t n = 0; uint8_t *p = MBJS_GetArrayBuffer(env->ctx, &n, ab); *data = p ? p + off : NULL; }
    if (byte_offset) *byte_offset = off;
    if (arraybuffer) *arraybuffer = H(env, ab); else MBJS_FreeValue(env->ctx, ab);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_dataview(napi_env env, size_t length, napi_value arraybuffer, size_t byte_offset, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, arraybuffer); CHECK_ARG(env, result);
    MBJSValue args[3] = { V(arraybuffer), MBJS_NewFloat64(env->ctx, (double)byte_offset), MBJS_NewFloat64(env->ctx, (double)length) };
    MBJSValue r = call_helper(env, "mkDataView", 3, args);
    if (MBJS_IsException(r)) return take_exception(env);
    *result = H(env, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_buffer(napi_env env, size_t size, void **data, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    uint8_t *buf = (uint8_t *)calloc(1, size ? size : 1);
    if (!buf) return set_status(env, napi_generic_failure);
    MBJSValue u8 = MBJS_NewUint8Array(env->ctx, buf, size, free_realloc, NULL, false);
    if (MBJS_IsException(u8)) { free(buf); return take_exception(env); }
    if (data) *data = buf;
    *result = H(env, to_buffer(env, u8));
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_buffer_copy(napi_env env, size_t length, const void *data, void **result_data, napi_value *result)
{
    void *p = NULL;
    napi_status s = napi_create_buffer(env, length, &p, result);
    if (s != napi_ok) return s;
    if (length) memcpy(p, data, length);
    if (result_data) *result_data = p;
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_external_buffer(napi_env env, size_t length, void *data, napi_finalize finalize_cb,
                                                    void *finalize_hint, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    ExtBuf *e = (ExtBuf *)calloc(1, sizeof(*e));
    if (!e) return set_status(env, napi_generic_failure);
    e->env = env; e->cb = finalize_cb; e->hint = finalize_hint;
    MBJSValue u8 = MBJS_NewUint8Array(env->ctx, (uint8_t *)data, length, external_realloc, e, false);
    if (MBJS_IsException(u8)) { free(e); return take_exception(env); }
    *result = H(env, to_buffer(env, u8));
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_buffer_info(napi_env env, napi_value value, void **data, size_t *length)
{
    CHECK_ENV(env); CHECK_ARG(env, value);
    if (MBJS_GetTypedArrayType(V(value)) < 0) return set_status(env, napi_invalid_arg);
    size_t off = 0, blen = 0, bpe = 1;
    MBJSValue ab = MBJS_GetTypedArrayBuffer(env->ctx, V(value), &off, &blen, &bpe);
    if (MBJS_IsException(ab)) return take_exception(env);
    size_t n = 0;
    uint8_t *p = MBJS_GetArrayBuffer(env->ctx, &n, ab);
    MBJS_FreeValue(env->ctx, ab);
    if (data) *data = p ? p + off : NULL;
    if (length) *length = blen;
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_buffer(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsObject(V(value)) && MBJS_GetTypedArrayType(V(value)) >= 0;
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_dataview(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    MBJSValue r = call_helper(env, "isDataView", 1, (MBJSValueConst *)&V(value));
    *result = !MBJS_IsException(r) && MBJS_ToBool(env->ctx, r) > 0;
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

NAPI_EXPORT napi_status napi_is_date(napi_env env, napi_value value, bool *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    *result = MBJS_IsDate(V(value));
    return OK(env);
}

NAPI_EXPORT napi_status napi_create_date(napi_env env, double time, napi_value *result)
{
    CHECK_ENV(env); CHECK_ARG(env, result);
    *result = H(env, MBJS_NewDate(env->ctx, time));
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_date_value(napi_env env, napi_value value, double *result)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, result);
    if (!MBJS_IsDate(V(value))) return set_status(env, napi_date_expected);
    MBJSValue r = call_helper(env, "dateValue", 1, (MBJSValueConst *)&V(value));
    MBJS_ToFloat64(env->ctx, result, r);
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* promises                                                            */
/* ------------------------------------------------------------------ */
static void keepalive_update(napi_env env);

NAPI_EXPORT napi_status napi_create_promise(napi_env env, napi_deferred *deferred, napi_value *promise)
{
    CHECK_ENV(env); CHECK_ARG(env, deferred); CHECK_ARG(env, promise);
    napi_deferred d = (napi_deferred)calloc(1, sizeof(*d));
    if (!d) return set_status(env, napi_generic_failure);
    MBJSValue funcs[2];
    MBJSValue p = MBJS_NewPromiseCapability(env->ctx, funcs);
    if (MBJS_IsException(p)) { free(d); return take_exception(env); }
    d->resolve = reg_put(env, funcs[0]);
    d->reject = reg_put(env, funcs[1]);
    *deferred = d;
    *promise = H(env, p);
    env->pending_deferreds++;
    keepalive_update(env);
    return OK(env);
}

static napi_status settle(napi_env env, napi_deferred d, napi_value value, int reject)
{
    CHECK_ENV(env); CHECK_ARG(env, d); CHECK_ARG(env, value);
    MBJSValue fn = reg_get(env, reject ? d->reject : d->resolve);
    MBJSValue r = MBJS_Call(env->ctx, fn, MBJS_UNDEFINED, 1, (MBJSValueConst *)&V(value));
    MBJS_FreeValue(env->ctx, fn);
    reg_del(env, d->resolve);
    reg_del(env, d->reject);
    free(d);
    if (env->pending_deferreds) env->pending_deferreds--;
    keepalive_update(env);
    if (MBJS_IsException(r)) return take_exception(env);
    MBJS_FreeValue(env->ctx, r);
    return OK(env);
}
NAPI_EXPORT napi_status napi_resolve_deferred(napi_env env, napi_deferred d, napi_value v) { return settle(env, d, v, 0); }
NAPI_EXPORT napi_status napi_reject_deferred(napi_env env, napi_deferred d, napi_value v) { return settle(env, d, v, 1); }

NAPI_EXPORT napi_status napi_is_promise(napi_env env, napi_value value, bool *is_promise)
{
    CHECK_ENV(env); CHECK_ARG(env, value); CHECK_ARG(env, is_promise);
    *is_promise = MBJS_IsPromise(V(value));
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* threadsafe functions                                                */
/* ------------------------------------------------------------------ */
static void wake(napi_env env)
{
    char c = 1;
    ssize_t n;
    do { n = write(env->wake_wr, &c, 1); } while (n < 0 && errno == EINTR);
    /* EAGAIN: the pipe is already full of wake-ups, which is just as good */
}

static void keepalive_update(napi_env env)
{
    int want = (env->refd_tsfns + env->pending_deferreds) > 0;
    if (want == env->keepalive_on || env->keepalive_slot < 0) return;
    env->keepalive_on = want;
    MBJSValue arg = MBJS_NewBool(env->ctx, want);
    MBJSValue cb = reg_get(env, env->keepalive_slot);
    MBJSValue r = MBJS_Call(env->ctx, cb, MBJS_UNDEFINED, 1, &arg);
    MBJS_FreeValue(env->ctx, cb);
    if (MBJS_IsException(r)) MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx));
    MBJS_FreeValue(env->ctx, r);
}

NAPI_EXPORT napi_status napi_create_threadsafe_function(napi_env env, napi_value func, napi_value async_resource,
                                                        napi_value async_resource_name, size_t max_queue_size,
                                                        size_t initial_thread_count, void *thread_finalize_data,
                                                        napi_finalize thread_finalize_cb, void *context,
                                                        napi_threadsafe_function_call_js call_js_cb,
                                                        napi_threadsafe_function *result)
{
    (void)async_resource; (void)async_resource_name;
    CHECK_ENV(env); CHECK_ARG(env, result);
    if (!func && !call_js_cb) return set_status(env, napi_invalid_arg);
    if (initial_thread_count == 0) return set_status(env, napi_invalid_arg);
    napi_threadsafe_function t = (napi_threadsafe_function)calloc(1, sizeof(*t));
    if (!t) return set_status(env, napi_generic_failure);
    t->env = env;
    t->func_slot = func ? reg_put(env, DUP(func)) : -1;
    t->context = context;
    t->call_js = call_js_cb;
    t->finalize_cb = thread_finalize_cb;
    t->finalize_data = thread_finalize_data;
    t->max_queue = max_queue_size;
    t->thread_count = initial_thread_count;
    t->refd = 1;
    pthread_cond_init(&t->space, NULL);
    t->next_live = env->tsfns;
    env->tsfns = t;
    env->refd_tsfns++;
    keepalive_update(env);
    *result = t;
    return OK(env);
}

NAPI_EXPORT napi_status napi_get_threadsafe_function_context(napi_threadsafe_function func, void **result)
{
    if (!func || !result) return napi_invalid_arg;
    *result = func->context;
    return napi_ok;
}

NAPI_EXPORT napi_status napi_call_threadsafe_function(napi_threadsafe_function func, void *data, napi_threadsafe_function_call_mode mode)
{
    if (!func) return napi_invalid_arg;
    napi_env env = func->env;
    pthread_mutex_lock(&env->q_lock);
    if (func->closing || func->aborted) { pthread_mutex_unlock(&env->q_lock); return napi_closing; }
    while (func->max_queue && func->queued >= func->max_queue) {
        if (mode == napi_tsfn_nonblocking) { pthread_mutex_unlock(&env->q_lock); return napi_queue_full; }
        pthread_cond_wait(&func->space, &env->q_lock);
        if (func->closing || func->aborted) { pthread_mutex_unlock(&env->q_lock); return napi_closing; }
    }
    TsfnItem *it = (TsfnItem *)malloc(sizeof(*it));
    if (!it) { pthread_mutex_unlock(&env->q_lock); return napi_generic_failure; }
    it->data = data;
    it->next = NULL;
    if (func->tail) func->tail->next = it; else func->head = it;
    func->tail = it;
    func->queued++;
    pthread_mutex_unlock(&env->q_lock);
    wake(env);
    return napi_ok;
}

NAPI_EXPORT napi_status napi_acquire_threadsafe_function(napi_threadsafe_function func)
{
    if (!func) return napi_invalid_arg;
    pthread_mutex_lock(&func->env->q_lock);
    napi_status s = func->closing ? napi_closing : napi_ok;
    if (s == napi_ok) func->thread_count++;
    pthread_mutex_unlock(&func->env->q_lock);
    return s;
}

NAPI_EXPORT napi_status napi_release_threadsafe_function(napi_threadsafe_function func, napi_threadsafe_function_release_mode mode)
{
    if (!func) return napi_invalid_arg;
    napi_env env = func->env;
    pthread_mutex_lock(&env->q_lock);
    if (func->thread_count == 0) { pthread_mutex_unlock(&env->q_lock); return napi_invalid_arg; }
    func->thread_count--;
    if (func->thread_count == 0 || mode == napi_tsfn_abort) {
        func->closing = 1;
        if (mode == napi_tsfn_abort) func->aborted = 1;
        pthread_cond_broadcast(&func->space);
    }
    pthread_mutex_unlock(&env->q_lock);
    wake(env);
    return napi_ok;
}

NAPI_EXPORT napi_status napi_unref_threadsafe_function(napi_env env, napi_threadsafe_function func)
{
    CHECK_ENV(env); CHECK_ARG(env, func);
    if (func->refd && !func->finalized) { func->refd = 0; if (env->refd_tsfns) env->refd_tsfns--; keepalive_update(env); }
    return OK(env);
}

NAPI_EXPORT napi_status napi_ref_threadsafe_function(napi_env env, napi_threadsafe_function func)
{
    CHECK_ENV(env); CHECK_ARG(env, func);
    if (!func->refd && !func->finalized) { func->refd = 1; env->refd_tsfns++; keepalive_update(env); }
    return OK(env);
}

static void tsfn_finalize(napi_env env, napi_threadsafe_function t)
{
    if (t->finalized) return;
    t->finalized = 1;
    if (t->refd && env->refd_tsfns) env->refd_tsfns--;
    t->refd = 0;
    if (t->finalize_cb) {
        size_t mark = env->nh;
        t->finalize_cb(env, t->finalize_data, t->context);
        close_to(env, mark);
    }
    reg_del(env, t->func_slot);
    t->func_slot = -1;
}

/* main thread: drain every queue; returns how many calls ran */
static int pump(napi_env env)
{
    char buf[256];
    while (read(env->wake_rd, buf, sizeof(buf)) > 0) {}
    int ran = 0;
    for (napi_threadsafe_function *pp = &env->tsfns; *pp;) {
        napi_threadsafe_function t = *pp;
        for (;;) {
            pthread_mutex_lock(&env->q_lock);
            TsfnItem *it = t->aborted ? NULL : t->head;
            if (it) {
                t->head = it->next;
                if (!t->head) t->tail = NULL;
                t->queued--;
                pthread_cond_signal(&t->space);
            }
            pthread_mutex_unlock(&env->q_lock);
            if (!it) break;
            size_t mark = env->nh;
            napi_value fn = t->func_slot < 0 ? NULL : H(env, reg_get(env, t->func_slot));
            if (t->call_js) {
                t->call_js(env, fn, t->context, it->data);
            } else if (fn) {
                MBJSValue r = MBJS_Call(env->ctx, V(fn), MBJS_UNDEFINED, 0, NULL);
                if (MBJS_IsException(r)) take_exception(env); else MBJS_FreeValue(env->ctx, r);
            }
            close_to(env, mark);
            free(it);
            ran++;
            if (env->has_pending) {
                MBJSValue e = env->pending;
                env->pending = MBJS_UNDEFINED;
                env->has_pending = 0;
                MBJSValue r = call_helper(env, "uncaught", 1, (MBJSValueConst *)&e);
                if (MBJS_IsException(r)) MBJS_FreeValue(env->ctx, MBJS_GetException(env->ctx));
                MBJS_FreeValue(env->ctx, r);
                MBJS_FreeValue(env->ctx, e);
            }
        }
        pthread_mutex_lock(&env->q_lock);
        int done = t->closing && (t->head == NULL || t->aborted);
        pthread_mutex_unlock(&env->q_lock);
        if (done) {
            /* drop items an abort left behind */
            for (TsfnItem *it = t->head; it;) { TsfnItem *n = it->next; free(it); it = n; }
            t->head = t->tail = NULL;
            tsfn_finalize(env, t);
            *pp = t->next_live;
            pthread_cond_destroy(&t->space);
            free(t);
            continue;
        }
        pp = &t->next_live;
    }
    run_finalizers(env);
    keepalive_update(env);
    return ran;
}

/* ------------------------------------------------------------------ */
/* async work (rarely used by napi-rs, kept for completeness)          */
/* ------------------------------------------------------------------ */
struct napi_async_work__ {
    napi_env env;
    napi_async_execute_callback execute;
    napi_async_complete_callback complete;
    void *data;
    pthread_t thread;
    int cancelled, started;
    napi_threadsafe_function done;
};

static void async_complete_js(napi_env env, napi_value js_cb, void *context, void *data)
{
    (void)js_cb; (void)data;
    napi_async_work w = (napi_async_work)context;
    if (w->complete) w->complete(env, w->cancelled ? napi_cancelled : napi_ok, w->data);
}

static void *async_thread(void *arg)
{
    napi_async_work w = (napi_async_work)arg;
    w->execute(w->env, w->data);
    napi_call_threadsafe_function(w->done, NULL, napi_tsfn_blocking);
    napi_release_threadsafe_function(w->done, napi_tsfn_release);
    return NULL;
}

NAPI_EXPORT napi_status napi_create_async_work(napi_env env, napi_value async_resource, napi_value async_resource_name,
                                               napi_async_execute_callback execute, napi_async_complete_callback complete,
                                               void *data, napi_async_work *result)
{
    (void)async_resource; (void)async_resource_name;
    CHECK_ENV(env); CHECK_ARG(env, execute); CHECK_ARG(env, result);
    napi_async_work w = (napi_async_work)calloc(1, sizeof(*w));
    if (!w) return set_status(env, napi_generic_failure);
    w->env = env; w->execute = execute; w->complete = complete; w->data = data;
    *result = w;
    return OK(env);
}

NAPI_EXPORT napi_status napi_queue_async_work(napi_env env, napi_async_work work)
{
    CHECK_ENV(env); CHECK_ARG(env, work);
    if (napi_create_threadsafe_function(env, NULL, NULL, NULL, 0, 1, NULL, NULL, work, async_complete_js, &work->done) != napi_ok)
        return set_status(env, napi_generic_failure);
    work->started = 1;
    if (pthread_create(&work->thread, NULL, async_thread, work) != 0) return set_status(env, napi_generic_failure);
    pthread_detach(work->thread);
    return OK(env);
}

NAPI_EXPORT napi_status napi_cancel_async_work(napi_env env, napi_async_work work)
{
    CHECK_ENV(env); CHECK_ARG(env, work);
    return set_status(env, work->started ? napi_generic_failure : napi_ok);
}

NAPI_EXPORT napi_status napi_delete_async_work(napi_env env, napi_async_work work)
{
    CHECK_ENV(env); CHECK_ARG(env, work);
    free(work);
    return OK(env);
}

/* ------------------------------------------------------------------ */
/* versions, uv stub                                                   */
/* ------------------------------------------------------------------ */
NAPI_EXPORT napi_status napi_get_version(napi_env env, uint32_t *result) { CHECK_ENV(env); CHECK_ARG(env, result); *result = NAPI_VERSION_SUPPORTED; return OK(env); }
NAPI_EXPORT napi_status napi_get_node_version(napi_env env, const napi_node_version **version)
{
    static const napi_node_version v = { 22, 0, 0, "mochiberry" };
    CHECK_ENV(env); CHECK_ARG(env, version);
    *version = &v;
    return OK(env);
}
NAPI_EXPORT napi_status napi_get_uv_event_loop(napi_env env, void **loop) { CHECK_ENV(env); (void)loop; return set_status(env, napi_generic_failure); }

/* classic registration: an addon's static constructor calls this during dlopen() */
static napi_module *g_registered;
NAPI_EXPORT void napi_module_register(napi_module *mod) { g_registered = mod; }

/* ------------------------------------------------------------------ */
/* module: load(path) / pump() / wakeFd() / setKeepAlive(fn)           */
/* ------------------------------------------------------------------ */
static const char HELPERS_JS[] =
    "({\n"
    " bigFromHex(neg, hex) { const v = BigInt('0x' + hex); return neg ? -v : v; },\n"
    " bigToHex(b) { return b < 0n ? '-' + (-b).toString(16) : b.toString(16); },\n"
    " hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); },\n"
    " getProto(o) { return Object.getPrototypeOf(o); },\n"
    " forInKeys(o) { const r = []; for (const k in o) r.push(k); return r; },\n"
    " allKeys(o, mode, filter, conv) {\n"
    "   const out = [], seen = new Set();\n"
    "   for (let t = o; t !== null && t !== undefined; t = mode === 0 ? Object.getPrototypeOf(t) : null) {\n"
    "     for (const k of Reflect.ownKeys(t)) {\n"
    "       if (seen.has(k)) continue; seen.add(k);\n"
    "       const isSym = typeof k === 'symbol';\n"
    "       if ((filter & 8) && !isSym) continue; if ((filter & 16) && isSym) continue;\n"
    "       const d = Object.getOwnPropertyDescriptor(t, k);\n"
    "       if ((filter & 1) && !d.writable) continue; if ((filter & 2) && !d.enumerable) continue;\n"
    "       if ((filter & 4) && !d.configurable) continue;\n"
    "       out.push(!isSym && conv === 0 && /^(0|[1-9][0-9]*)$/.test(k) && +k < 4294967295 ? +k : k);\n"
    "     }\n"
    "     if (mode !== 0) break;\n"
    "   }\n"
    "   return out;\n"
    " },\n"
    " mkError(kind, msg, code) { const C = globalThis[kind] || Error; const e = new C(msg);\n"
    "   if (code !== undefined) e.code = code; return e; },\n"
    " mkWeak(o) { return new WeakRef(o); },\n"
    " deref(w) { return w.deref(); },\n"
    " freeze(o) { return Object.freeze(o); },\n"
    " seal(o) { return Object.seal(o); },\n"
    " mkDataView(ab, off, len) { return new DataView(ab, off, len); },\n"
    " isDataView(v) { return v instanceof DataView; },\n"
    " dateValue(d) { return d.valueOf(); },\n"
    " asBuffer(u8) { const B = globalThis.Buffer; if (B && B.prototype && B.prototype !== Uint8Array.prototype)\n"
    "   Object.setPrototypeOf(u8, B.prototype); return u8; },\n"
    " uncaught(e) { const p = globalThis.process;\n"
    "   if (p && typeof p.emit === 'function' && p.listenerCount && p.listenerCount('uncaughtException')) { p.emit('uncaughtException', e); return; }\n"
    "   const msg = e && e.stack ? e.stack : String(e); (globalThis.console ? console.error : print)('Uncaught (napi): ' + msg); },\n"
    "})";

static napi_env env_for(MBJSContext *ctx)
{
    if (g_env) return g_env;
    napi_env env = (napi_env)calloc(1, sizeof(*env));
    if (!env) return NULL;
    env->ctx = ctx;
    env->rt = MBJS_GetRuntime(ctx);
    env->pending = MBJS_UNDEFINED;
    env->keepalive_slot = -1;
    pthread_mutex_init(&env->fin_lock, NULL);
    pthread_mutex_init(&env->q_lock, NULL);
    int fds[2];
    if (pipe(fds) != 0) { free(env); return NULL; }
    for (int i = 0; i < 2; i++) {
        fcntl(fds[i], F_SETFL, fcntl(fds[i], F_GETFL, 0) | O_NONBLOCK);
        fcntl(fds[i], F_SETFD, FD_CLOEXEC);
    }
    env->wake_rd = fds[0];
    env->wake_wr = fds[1];
    MBJSValue helpers = MBJS_Eval(ctx, HELPERS_JS, sizeof(HELPERS_JS) - 1, "<mochinapi>", MBJS_EVAL_TYPE_GLOBAL);
    if (MBJS_IsException(helpers)) {
        MBJSValue e = MBJS_GetException(ctx);
        const char *s = MBJS_ToCString(ctx, e);
        fprintf(stderr, "[mochinapi] helper init failed: %s\n", s ? s : "?");
        if (s) MBJS_FreeCString(ctx, s);
        MBJS_FreeValue(ctx, e);
        free(env);
        return NULL;
    }
    MBJSValue s1 = MBJS_NewPrivateSymbol(ctx, "napi.wrap");
    MBJSValue s2 = MBJS_NewPrivateSymbol(ctx, "napi.typetag");
    MBJSValue s3 = MBJS_NewPrivateSymbol(ctx, "napi.finalizers");
    MBJSValue s4 = MBJS_NewPrivateSymbol(ctx, "napi.state");
    env->wrap_atom = MBJS_ValueToAtom(ctx, s1);
    env->tag_atom = MBJS_ValueToAtom(ctx, s2);
    env->fin_atom = MBJS_ValueToAtom(ctx, s3);
    MBJSAtom state_atom = MBJS_ValueToAtom(ctx, s4);
    MBJS_FreeValue(ctx, s1); MBJS_FreeValue(ctx, s2); MBJS_FreeValue(ctx, s3); MBJS_FreeValue(ctx, s4);

    /* the global object owns helpers + registry; env only borrows them */
    MBJSValue state = MBJS_NewArray(ctx);
    MBJSValue registry = MBJS_NewArray(ctx);
    env->helpers = helpers;
    env->registry = registry;
    MBJS_SetPropertyUint32(ctx, state, 0, helpers);
    MBJS_SetPropertyUint32(ctx, state, 1, registry);
    MBJSValue global = MBJS_GetGlobalObject(ctx);
    MBJS_DefinePropertyValue(ctx, global, state_atom, state, 0);
    MBJS_FreeValue(ctx, global);
    MBJS_FreeAtom(ctx, state_atom);
    g_env = env;
    return env;
}

/* this module must be RTLD_GLOBAL so the addon's napi_* references bind to it */
static int promote_self(char *err, size_t errlen)
{
    Dl_info info;
    if (!dladdr((void *)&promote_self, &info) || !info.dli_fname) { snprintf(err, errlen, "dladdr failed"); return -1; }
#ifdef RTLD_NOLOAD
    void *h = dlopen(info.dli_fname, RTLD_NOW | RTLD_GLOBAL | RTLD_NOLOAD);
    if (!h) h = dlopen(info.dli_fname, RTLD_NOW | RTLD_GLOBAL);
#else
    void *h = dlopen(info.dli_fname, RTLD_NOW | RTLD_GLOBAL);
#endif
    if (!h) { snprintf(err, errlen, "%s", dlerror()); return -1; }
    return 0;
}

static MBJSValue js_load(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 1) return MBJS_ThrowTypeError(ctx, "load(path): path expected");
    char err[512] = "";
    if (promote_self(err, sizeof(err)) < 0) return MBJS_ThrowReferenceError(ctx, "napi: cannot export the Node-API symbols: %s", err);
    napi_env env = env_for(ctx);
    if (!env) return MBJS_ThrowInternalError(ctx, "napi: env setup failed");
    const char *path = MBJS_ToCString(ctx, argv[0]);
    if (!path) return MBJS_EXCEPTION;
    g_registered = NULL;
    void *h = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!h) {
        MBJSValue e = MBJS_ThrowReferenceError(ctx, "napi: cannot load %s: %s", path, dlerror());
        MBJS_FreeCString(ctx, path);
        return e;
    }
    napi_addon_register_func reg = (napi_addon_register_func)dlsym(h, "napi_register_module_v1");
    if (!reg && g_registered) reg = g_registered->nm_register_func;
    if (!reg) {
        MBJSValue e = MBJS_ThrowReferenceError(ctx, "napi: %s is not a Node-API addon (no napi_register_module_v1)", path);
        MBJS_FreeCString(ctx, path);
        return e;
    }
    free(env->filename);
    env->filename = strdup(path);
    MBJS_FreeCString(ctx, path);

    size_t mark = env->nh;
    napi_value exports = H(env, MBJS_NewObject(ctx));
    /* "module" object some addons look at through their own JS glue */
    napi_value r = reg(env, exports);
    MBJSValue out = MBJS_DupValue(ctx, r ? V(r) : V(exports));
    close_to(env, mark);
    if (env->has_pending) {
        MBJS_FreeValue(ctx, out);
        env->has_pending = 0;
        MBJSValue e = env->pending;
        env->pending = MBJS_UNDEFINED;
        return MBJS_Throw(ctx, e);
    }
    run_finalizers(env);
    return out;
}

static MBJSValue js_pump(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    napi_env env = g_env;
    if (!env) return MBJS_NewInt32(ctx, 0);
    return MBJS_NewInt32(ctx, pump(env));
}

static MBJSValue js_wake_fd(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    napi_env env = env_for(ctx);
    return MBJS_NewInt32(ctx, env ? env->wake_rd : -1);
}

static MBJSValue js_set_keepalive(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    napi_env env = env_for(ctx);
    if (!env) return MBJS_UNDEFINED;
    reg_del(env, env->keepalive_slot);
    env->keepalive_slot = argc > 0 && MBJS_IsFunction(ctx, argv[0]) ? reg_put(env, MBJS_DupValue(ctx, argv[0])) : -1;
    env->keepalive_on = -1;          /* force the next update to report */
    keepalive_update(env);
    return MBJS_UNDEFINED;
}

/*
 * shutdown(): what Node does when an environment goes away, before the process exits.
 * Env cleanup hooks run newest first (napi-rs stops its tokio runtime there, so its worker
 * threads are gone before the engine frees the runtime), every live threadsafe function is
 * closed (threads blocked on a full queue get napi_closing), then the instance-data finalizer
 * and queued finalizers run. Idempotent; JS calls it from the "exit" path of the Node layer.
 */
static MBJSValue js_shutdown(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    napi_env env = g_env;
    if (!env || env->shut_down) return MBJS_UNDEFINED;
    env->shut_down = 1;
    int hooks = 0;
    while (env->cleanup) {
        CleanupHook *h = env->cleanup;
        env->cleanup = h->next;
        size_t mark = env->nh;
        h->fn(h->arg);
        close_to(env, mark);
        free(h);
        hooks++;
    }
    pthread_mutex_lock(&env->q_lock);
    for (napi_threadsafe_function t = env->tsfns; t; t = t->next_live) {
        t->closing = 1;
        t->aborted = 1;
        pthread_cond_broadcast(&t->space);
    }
    pthread_mutex_unlock(&env->q_lock);
    if (env->instance_finalize) {
        napi_finalize fin = env->instance_finalize;
        env->instance_finalize = NULL;
        size_t mark = env->nh;
        fin(env, env->instance_data, env->instance_hint);
        close_to(env, mark);
    }
    run_finalizers(env);
    if (env->has_pending) {          /* an exception from a hook cannot go anywhere now */
        env->has_pending = 0;
        MBJS_FreeValue(ctx, env->pending);
        env->pending = MBJS_UNDEFINED;
    }
    return MBJS_NewInt32(ctx, hooks);
}

static MBJSValue js_stats(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    napi_env env = g_env;
    MBJSValue o = MBJS_NewObject(ctx);
    size_t live = 0;
    if (env) for (napi_threadsafe_function t = env->tsfns; t; t = t->next_live) live++;
    MBJS_SetPropertyStr(ctx, o, "handles", MBJS_NewFloat64(ctx, env ? (double)env->nh : 0));
    MBJS_SetPropertyStr(ctx, o, "tsfns", MBJS_NewFloat64(ctx, (double)live));
    MBJS_SetPropertyStr(ctx, o, "refdTsfns", MBJS_NewFloat64(ctx, env ? (double)env->refd_tsfns : 0));
    MBJS_SetPropertyStr(ctx, o, "pendingPromises", MBJS_NewFloat64(ctx, env ? (double)env->pending_deferreds : 0));
    MBJS_SetPropertyStr(ctx, o, "napiVersion", MBJS_NewInt32(ctx, NAPI_VERSION_SUPPORTED));
    return o;
}

static const MBJSCFunctionListEntry napi_funcs[] = {
    MBJS_CFUNC_DEF("load", 1, js_load),
    MBJS_CFUNC_DEF("pump", 0, js_pump),
    MBJS_CFUNC_DEF("wakeFd", 0, js_wake_fd),
    MBJS_CFUNC_DEF("setKeepAlive", 1, js_set_keepalive),
    MBJS_CFUNC_DEF("stats", 0, js_stats),
    MBJS_CFUNC_DEF("shutdown", 0, js_shutdown),
};

static int napi_mod_init(MBJSContext *ctx, MBJSModuleDef *m)
{
    return MBJS_SetModuleExportList(ctx, m, napi_funcs, (int)(sizeof(napi_funcs) / sizeof(napi_funcs[0])));
}

__attribute__((visibility("default"))) MBJSModuleDef *mbjs_init_module(MBJSContext *ctx, const char *name)
{
    MBJSRuntime *rt = MBJS_GetRuntime(ctx);
    if (!cls_record) {
        MBJSClassDef rec = { "NapiCallback", record_finalizer, NULL, NULL, NULL };
        MBJSClassDef ext = { "NapiExternal", holder_finalizer, NULL, NULL, NULL };
        MBJSClassDef hol = { "NapiFinalizer", holder_finalizer, NULL, NULL, NULL };
        MBJS_NewClassID(rt, &cls_record);
        MBJS_NewClassID(rt, &cls_external);
        MBJS_NewClassID(rt, &cls_holder);
        MBJS_NewClass(rt, cls_record, &rec);
        MBJS_NewClass(rt, cls_external, &ext);
        MBJS_NewClass(rt, cls_holder, &hol);
    }
    MBJSModuleDef *m = MBJS_NewCModule(ctx, name ? name : "mochinapi", napi_mod_init);
    if (!m) return NULL;
    MBJS_AddModuleExportList(ctx, m, napi_funcs, (int)(sizeof(napi_funcs) / sizeof(napi_funcs[0])));
    return m;
}
