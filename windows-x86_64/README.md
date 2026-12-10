# MochiBerry — Windows x86_64

Prebuilt MochiBerry runtime for 64-bit Windows (MinGW-w64). `usr/bin/mbjs.exe`,
`mbjsc.exe`, `cmochi.exe`; `usr/bin/node.cmd` (+ a `node` sh shim) is the
Node.js-compatible launcher backed by the Node layer in
`usr/lib/mochiberry/node/`. Native modules (`cmochicode_x86_64.dll`,
`mochinode_net_x86_64.dll`) live in `usr/lib/` and `usr/lib/mochiberry/`.

`mochiberry-windows-x86_64.tar.gz` is the release artifact.

## Smoke test

```sh
usr/bin/mbjs.exe -e 'console.log("mbjs ok", 6*7)'
usr/bin/node.cmd -e 'console.log("node layer ok", process.version)'
```

Node-API addons (`*.node`) are not loaded on Windows yet — mochinapi is a
POSIX build (see `ide/mochi_modules/napi/`); the IDE falls back to a Node.js
install there (`src/server/rspackService.js`). Build a mochinapi for Windows
from `ide/mochi_modules/napi/src/mochinapi.c` to enable them.

## Rebuilding

```sh
sh ide/mochiberry/build.sh <libmochiberry> <cmochicode> /path/to/out   # MinGW gcc
MOCHI_TARGET_OS=windows MOCHI_TARGET_ARCH=x86_64 \
  sh ide/mochiberry/install-node-layer.sh /path/to/out
```
