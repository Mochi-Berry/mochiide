/* testaddon.c — a minimal Node-API addon exercising the paths napi-rs relies on.
 * Built against mochinapi's declarations only (no Node headers): symbols resolve at dlopen. */
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef int napi_status;
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_deferred__ *napi_deferred;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef struct napi_ref__ *napi_ref;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_finalize)(napi_env, void *, void *);
typedef void (*napi_tsfn_call_js)(napi_env, napi_value, void *, void *);
typedef struct { const char *utf8name; napi_value name; napi_callback method, getter, setter; napi_value value; int attributes; void *data; } napi_property_descriptor;
typedef struct { uint64_t lower, upper; } napi_type_tag;

napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);
napi_status napi_get_named_property(napi_env, napi_value, const char *, napi_value *);
napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
napi_status napi_get_value_double(napi_env, napi_value, double *);
napi_status napi_create_double(napi_env, double, napi_value *);
napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
napi_status napi_define_class(napi_env, const char *, size_t, napi_callback, void *, size_t, const napi_property_descriptor *, napi_value *);
napi_status napi_wrap(napi_env, napi_value, void *, napi_finalize, void *, napi_ref *);
napi_status napi_unwrap(napi_env, napi_value, void **);
napi_status napi_throw_error(napi_env, const char *, const char *);
napi_status napi_create_promise(napi_env, napi_deferred *, napi_value *);
napi_status napi_resolve_deferred(napi_env, napi_deferred, napi_value);
napi_status napi_create_threadsafe_function(napi_env, napi_value, napi_value, napi_value, size_t, size_t, void *, napi_finalize, void *, napi_tsfn_call_js, napi_threadsafe_function *);
napi_status napi_call_threadsafe_function(napi_threadsafe_function, void *, int);
napi_status napi_release_threadsafe_function(napi_threadsafe_function, int);
napi_status napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
napi_status napi_get_undefined(napi_env, napi_value *);
napi_status napi_create_buffer_copy(napi_env, size_t, const void *, void **, napi_value *);
napi_status napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
napi_status napi_create_bigint_words(napi_env, int, size_t, const uint64_t *, napi_value *);
napi_status napi_get_value_bigint_words(napi_env, napi_value, int *, size_t *, uint64_t *);
napi_status napi_type_tag_object(napi_env, napi_value, const napi_type_tag *);
napi_status napi_check_object_type_tag(napi_env, napi_value, const napi_type_tag *, bool *);
napi_status napi_get_boolean(napi_env, bool, napi_value *);
napi_status napi_create_external(napi_env, void *, napi_finalize, void *, napi_value *);
napi_status napi_get_value_external(napi_env, napi_value, void **);
napi_status napi_get_all_property_names(napi_env, napi_value, int, int, int, napi_value *);
napi_status napi_get_array_length(napi_env, napi_value, uint32_t *);
napi_status node_api_symbol_for(napi_env, const char *, size_t, napi_value *);

static napi_value add(napi_env env, napi_callback_info info)
{
    size_t argc = 2; napi_value a[2]; double x = 0, y = 0; napi_value r;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_value_double(env, a[0], &x);
    napi_get_value_double(env, a[1], &y);
    napi_create_double(env, x + y, &r);
    return r;
}

static napi_value greet(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1]; char buf[64], out[96]; napi_value r;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_value_string_utf8(env, a[0], buf, sizeof buf, NULL);
    strcpy(out, "hello, "); strcat(out, buf);
    napi_create_string_utf8(env, out, (size_t)-1, &r);
    return r;
}

static napi_value boom(napi_env env, napi_callback_info info)
{
    (void)info;
    napi_throw_error(env, "E_BOOM", "boom from native");
    return NULL;
}

/* class Counter { constructor(start); inc() -> number } */
static void counter_free(napi_env env, void *data, void *hint) { (void)env; (void)hint; free(data); }
static napi_value counter_new(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1], self; double s = 0;
    napi_get_cb_info(env, info, &argc, a, &self, NULL);
    if (argc > 0) napi_get_value_double(env, a[0], &s);
    double *st = malloc(sizeof *st); *st = s;
    napi_wrap(env, self, st, counter_free, NULL, NULL);
    return self;
}
static napi_value counter_inc(napi_env env, napi_callback_info info)
{
    napi_value self, r; double *st;
    napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
    napi_unwrap(env, self, (void **)&st);
    *st += 1;
    napi_create_double(env, *st, &r);
    return r;
}

/* later(ms, value) -> Promise resolved from a worker thread via a tsfn */
typedef struct { napi_threadsafe_function tsfn; napi_deferred d; char msg[64]; int ms; } Later;
static void later_js(napi_env env, napi_value cb, void *ctx, void *data)
{
    (void)cb; (void)ctx;
    Later *l = data; napi_value v;
    napi_create_string_utf8(env, l->msg, (size_t)-1, &v);
    napi_resolve_deferred(env, l->d, v);
    free(l);
}
static void *later_thread(void *p)
{
    Later *l = p;
    usleep((useconds_t)l->ms * 1000);
    napi_threadsafe_function t = l->tsfn;
    napi_call_threadsafe_function(t, l, 1);
    napi_release_threadsafe_function(t, 0);
    return NULL;
}
static napi_value later(napi_env env, napi_callback_info info)
{
    size_t argc = 2; napi_value a[2], p; double ms = 0;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_value_double(env, a[0], &ms);
    Later *l = calloc(1, sizeof *l);
    l->ms = (int)ms;
    napi_get_value_string_utf8(env, a[1], l->msg, sizeof l->msg, NULL);
    napi_create_promise(env, &l->d, &p);
    napi_create_threadsafe_function(env, NULL, NULL, NULL, 0, 1, NULL, NULL, NULL, later_js, &l->tsfn);
    pthread_t th; pthread_create(&th, NULL, later_thread, l); pthread_detach(th);
    return p;
}

/* callMe(fn, x) -> fn(x * 2) */
static napi_value call_me(napi_env env, napi_callback_info info)
{
    size_t argc = 2; napi_value a[2], und, r, arg; double x = 0;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_value_double(env, a[1], &x);
    napi_create_double(env, x * 2, &arg);
    napi_get_undefined(env, &und);
    if (napi_call_function(env, und, a[0], 1, &arg, &r) != 0) return NULL;   /* propagate */
    return r;
}

/* reverse(buffer) -> new Buffer */
static napi_value reverse(napi_env env, napi_callback_info info)
{
    size_t argc = 1, n = 0; napi_value a[1], r; uint8_t *src, *dst;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_buffer_info(env, a[0], (void **)&src, &n);
    napi_create_buffer_copy(env, n, src, (void **)&dst, &r);
    for (size_t i = 0; i < n / 2; i++) { uint8_t t = dst[i]; dst[i] = dst[n - 1 - i]; dst[n - 1 - i] = t; }
    return r;
}

/* bigDouble(bigint) -> bigint * 2 (via words) */
static napi_value big_double(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1], r; int sign = 0; uint64_t w[4] = {0}; size_t wc = 4;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_value_bigint_words(env, a[0], &sign, &wc, w);
    uint64_t carry = 0;
    for (size_t i = 0; i < wc; i++) { uint64_t nc = w[i] >> 63; w[i] = (w[i] << 1) | carry; carry = nc; }
    if (carry && wc < 4) w[wc++] = carry;
    napi_create_bigint_words(env, sign, wc, w, &r);
    return r;
}

static const napi_type_tag TAG = { 0x1122334455667788ull, 0x99aabbccddeeff00ull };
static napi_value tag(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1];
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_type_tag_object(env, a[0], &TAG);
    return a[0];
}
static napi_value is_tagged(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1], r; bool ok = false;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_check_object_type_tag(env, a[0], &TAG, &ok);
    napi_get_boolean(env, ok, &r);
    return r;
}

static int ext_payload = 42;
static napi_value ext_roundtrip(napi_env env, napi_callback_info info)
{
    (void)info;
    napi_value e, r; int *p = NULL;
    napi_create_external(env, &ext_payload, NULL, NULL, &e);
    napi_get_value_external(env, e, (void **)&p);
    napi_create_double(env, p ? *p : -1, &r);
    return r;
}

static napi_value key_count(napi_env env, napi_callback_info info)
{
    size_t argc = 1; napi_value a[1], keys, r; uint32_t n = 0;
    napi_get_cb_info(env, info, &argc, a, NULL, NULL);
    napi_get_all_property_names(env, a[0], 1, 2 | 16, 1, &keys);   /* own, enumerable, skip symbols, numbers->strings */
    napi_get_array_length(env, keys, &n);
    napi_create_double(env, n, &r);
    return r;
}

static void set_fn(napi_env env, napi_value exports, const char *name, napi_callback cb)
{
    napi_value f;
    napi_create_function(env, name, (size_t)-1, cb, NULL, &f);
    napi_set_named_property(env, exports, name, f);
}

napi_value napi_register_module_v1(napi_env env, napi_value exports)
{
    set_fn(env, exports, "add", add);
    set_fn(env, exports, "greet", greet);
    set_fn(env, exports, "boom", boom);
    set_fn(env, exports, "later", later);
    set_fn(env, exports, "callMe", call_me);
    set_fn(env, exports, "reverse", reverse);
    set_fn(env, exports, "bigDouble", big_double);
    set_fn(env, exports, "tag", tag);
    set_fn(env, exports, "isTagged", is_tagged);
    set_fn(env, exports, "extRoundtrip", ext_roundtrip);
    set_fn(env, exports, "keyCount", key_count);
    napi_property_descriptor props[] = { { "inc", NULL, counter_inc, NULL, NULL, NULL, 0, NULL } };
    napi_value cls;
    napi_define_class(env, "Counter", (size_t)-1, counter_new, NULL, 1, props, &cls);
    napi_set_named_property(env, exports, "Counter", cls);
    napi_value sym;
    node_api_symbol_for(env, "mochi.test", (size_t)-1, &sym);
    napi_set_named_property(env, exports, "sym", sym);
    return exports;
}
