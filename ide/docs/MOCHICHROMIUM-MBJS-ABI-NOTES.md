# mbjs ABI quick reference for mochichromium's object helpers

The concurrent `mochichromium.c` extension (wheel-event coalescing, color blend)
calls `rt.GetProp / rt.NewObject / rt.SetProp`, but the `MBJSRuntime` struct in
`mbjs_runtime.h` deliberately exposes **only** these members:

    NewCModule, AddModuleExportList, SetModuleExportList,
    NewStringLen, ToCStringLen, FreeCString, ThrowTypeError,
    ToFloat64, NewBigInt64, NewBigUint64, ToBigInt64, ToBigUint64, ready

It has **no** property/object helpers. Those live in `mbjs.h` as direct
`MBJS_*(ctx, …)` calls (they build a value inline — no host lookup needed).
Use these exact names/signatures:

| what the code used (does NOT exist) | correct mbjs.h call |
|-------------------------------------|---------------------|
| `rt.GetProp(ctx, obj, name)`        | `MBJS_GetPropertyStr(ctx, obj, name)` → `MBJSValue` |
| `rt.NewObject(ctx)`                 | `MBJS_NewObject(ctx)` → `MBJSValue` |
| `rt.SetProp(ctx, obj, name, val)`   | `MBJS_SetPropertyStr(ctx, obj, name, val)` → `int` (0 ok) |
| —                                   | `MBJS_NewFloat64(ctx, double)` → `MBJSValue` |
| `rt.NewBool(...)` (via table)       | `MBJS_NewBool(ctx, int)` → `MBJSValue` |
| —                                   | `MBJS_NewInt32(ctx, int32_t)` → `MBJSValue` |

`MBJS_SetPropertyStr` returns an `int` status (not a value), and the property is
best added with `MBJS_PROP_C_W_E` semantics (configurable|writable|enumerable)
— but `MBJS_SetPropertyStr` already applies that, so no flags argument.

## Patch pattern

```c
// before (broken: rt has no such members)
MBJSValue obj = rt.NewObject(ctx);
...
rt.SetProp(ctx, obj, keys[i], MBJS_NewFloat64(ctx, floats[i]));

// after (correct)
MBJSValue obj = MBJS_NewObject(ctx);
...
MBJS_SetPropertyStr(ctx, obj, keys[i], MBJS_NewFloat64(ctx, (double)floats[i]));
```

Reads:

```c
// before
MBJSValueConst v = rt.GetProp(ctx, obj, keys[i]);
// after
MBJSValue v = MBJS_GetPropertyStr(ctx, obj, keys[i]);
```

## Also fix in this file

`color_from_js` / `color_to_js` are called (around the color-blend command) but
never declared or defined — add their prototypes near the top of the file (or
define them before first use), e.g.:

```c
static void     color_from_js(MBJSContext *ctx, MBJSValueConst v, McrColor *out);
static MBJSValue color_to_js(MBJSContext *ctx, const McrColor *c);
```

(`McrColor` is whatever struct the color helper uses — define it alongside.)

These are the only blockers in the otherwise-clean `mochichromium_base.c` +
`mochichromium_ws.c` WebSocket/CDP core, which compiles and exports
`mbjs_init_module` with `connect/send/recv/nextId/close/isOpen/httpGet`.
