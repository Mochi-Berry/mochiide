#!/bin/sh
# Install the Node.js layer into a MochiBerry prefix built by build.sh, so the prefix answers
# `node` with no Node.js: Node's builtins (mochi_modules/node), Node-API addons through
# dynalib's "napi" ABI (mochi_modules/napi) and real sockets (mochi_modules/mochinode_net).
#
#   sh ide/mochiberry/install-node-layer.sh <out-dir>      # the <out-dir> given to build.sh
#
# Cross/foreign-arch installs (e.g. staging an aarch64 prefix on an x86_64 host):
#   MOCHI_TARGET_OS=linux MOCHI_TARGET_ARCH=aarch64 MOCHI_SKIP_NATIVES=1 MOCHI_SKIP_SMOKE=1 \\
#     sh ide/mochiberry/install-node-layer.sh <out-dir>
# MOCHI_TARGET_OS     linux|macos|windows (default: host uname; set this when staging a foreign prefix)
# MOCHI_SKIP_NATIVES=1  install the JS layer only (mochinapi/mochinode_net/mochiproc are
#                         built natively by CI, or later on the target)
# MOCHI_TARGET_ARCH     override the arch tag used for native module names
# MOCHI_SKIP_SMOKE=1    do not execute a foreign-arch `node`
#
# Adds to <out>/usr:
#   bin/node                         mbjs -m lib/mochiberry/node/_run.js "$@" (node.cmd on Windows)
#   lib/mochiberry/node/             builtins + _run.js (node CLI) + _globals.js
#   lib/mochiberry/napi/             index.js + lib/mochinapi_<arch>.so (POSIX, macOS too)
#   lib/mochiberry/mochinode_net/    lib/mochinode_net_<arch>.so|dll
#   lib/mochiberry/mochiproc.<ext>   terminal (forkpty) for the IDE backend (POSIX)
# then runs a smoke test through the new `node`.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
IDE=$(cd "$HERE/.." && pwd)
M="$IDE/mochi_modules"
P=$(cd "$1" && pwd)/usr
[ -f "$P/bin/mbjs" ] || [ -f "$P/bin/mbjs.exe" ] || { echo "[!] $P/bin/mbjs missing: run build.sh first"; exit 1; }
L="$P/lib/mochiberry"
INC="$P/include/mochiberry"

# Target OS: the prefix decides (mbjs.exe => windows, otherwise unix), unless MOCHI_TARGET_OS is set.
if [ -n "${MOCHI_TARGET_OS:-}" ]; then
  OS="$MOCHI_TARGET_OS"
else
  case "$(uname -s)" in
    Linux*) OS=linux ;;
    Darwin*) OS=macos ;;
    MINGW*|MSYS*|CYGWIN*) OS=windows ;;
    *) echo "unsupported host $(uname -s)"; exit 1 ;;
  esac
fi
# EXT: native modules the engine import()s. mbjs only treats MBJS_NATIVE_MODULE_SUFFIX as native,
# which is ".so" on every POSIX system (macOS too), so macOS modules are Mach-O files named .so.
# LIBEXT: the engine library itself (libmbjs) the modules link against.
case "$OS" in
  linux) EXT=so; LIBEXT=so; MODFLAGS="-shared -fPIC" ;;
  macos) EXT=so; LIBEXT=dylib; MODFLAGS="-dynamiclib -undefined dynamic_lookup" ;;
  windows) EXT=dll; LIBEXT=dll; MODFLAGS="-shared" ;;
  *) echo "unsupported MOCHI_TARGET_OS $OS"; exit 1 ;;
esac
ARCH=$(uname -m)
case "$ARCH" in arm64) ARCH=aarch64 ;; amd64|x64) ARCH=x86_64 ;; esac
ARCH=${MOCHI_TARGET_ARCH:-$ARCH}
CC=${CC:-$( [ "$OS" = macos ] && echo clang || echo gcc )}
CF="-O2 -std=gnu11 -D_GNU_SOURCE -w"
SKIP_NATIVES=${MOCHI_SKIP_NATIVES:-0}
SKIP_SMOKE=${MOCHI_SKIP_SMOKE:-0}

# ---- JS layer (sources only: no tests, no build outputs) ----
rm -rf "$L/node" "$L/napi" "$L/mochinode_net"
mkdir -p "$L/node" "$L/napi/lib" "$L/mochinode_net/lib"
(cd "$M/node" && tar cf - --exclude='test' --exclude='*.md' .) | (cd "$L/node" && tar xf -)
cp "$M/napi/index.js" "$L/napi/index.js"
echo "[ok] node layer -> ${L#$P/}/node ($(find "$L/node" -name '*.js' | wc -l | tr -d ' ') modules)"

# ---- native modules (they resolve MBJS_* from the host mbjs; none links a second engine) ----
if [ "$SKIP_NATIVES" = 1 ]; then
  echo "[i] MOCHI_SKIP_NATIVES=1: no native modules (foreign arch or no compiler here)"
else
NET_LIBS=""; [ "$OS" = windows ] && NET_LIBS="-lws2_32"
if $CC $MODFLAGS $CF -o "$L/mochinode_net/lib/mochinode_net_$ARCH.$EXT" \
     "$M/mochinode_net/src/mochinode_net.c" -I "$M/mochinode_net/include" -I "$INC" $NET_LIBS; then
  echo "[ok] mochinode_net_$ARCH.$EXT"
else
  echo "[!] mochinode_net failed: net/http will throw ENOSYS"
fi
if [ "$OS" != windows ]; then
  NAPI_LINK=""; [ -f "$P/lib/libmbjs.$LIBEXT" ] && NAPI_LINK="-L$P/lib -lmbjs"
  if $CC $MODFLAGS $CF -o "$L/napi/lib/mochinapi_$ARCH.$EXT" \
       "$M/napi/src/mochinapi.c" -I "$M/napi/include" -I "$INC" $NAPI_LINK -ldl -lpthread; then
    echo "[ok] mochinapi_$ARCH.$EXT"
  else
    echo "[!] mochinapi failed: .node addons will not load"
  fi
  UTIL=""
  if [ "$OS" = linux ] && echo 'int main(void){return 0;}' | $CC -x c -o /dev/null - -lutil 2>/dev/null; then UTIL=-lutil; fi
  if $CC $MODFLAGS $CF -o "$L/mochiproc.$EXT" "$IDE/src/native/posix/mochiproc_posix.c" \
       -I "$M/mochinode_net/include" -I "$INC" $UTIL; then
    echo "[ok] mochiproc.$EXT"
  else
    echo "[!] mochiproc failed: the IDE terminal falls back to pipes"
  fi
  [ "$OS" = macos ] || strip --strip-unneeded "$L"/*/lib/*."$EXT" "$L"/*."$EXT" 2>/dev/null || true
fi
fi

# ---- the `node` command ----
if [ "$OS" = windows ]; then
  cat > "$P/bin/node.cmd" <<'CMD'
@echo off
rem Node.js command line on MochiBerry (no Node.js installed): see lib\mochiberry\node
setlocal
set "MOCHI_NODE_BIN=%~dp0node.cmd"
if not defined MBJS_NODE_LIB set "MBJS_NODE_LIB=%~dp0..\lib\mochiberry\node"
"%~dp0mbjs.exe" -m "%~dp0..\lib\mochiberry\node\_run.js" %*
exit /b %ERRORLEVEL%
CMD
  NODE="$P/bin/node.cmd"
  # MSYS shells look for a file without extension
  printf '#!/bin/sh\nexec "$(dirname "$0")/mbjs.exe" -m "$(dirname "$0")/../lib/mochiberry/node/_run.js" "$@"\n' > "$P/bin/node"
  chmod 0755 "$P/bin/node"
else
  cat > "$P/bin/node" <<'SH'
#!/bin/sh
# Node.js command line on MochiBerry (no Node.js installed): the Node layer in
# ../lib/mochiberry/node gives mbjs Node's builtins, CommonJS, Node-API addons and sockets.
self=$0
while [ -L "$self" ]; do
  l=$(readlink "$self")
  case $l in /*) self=$l ;; *) self=$(dirname "$self")/$l ;; esac
done
p=$(cd "$(dirname "$self")/.." && pwd)
export MOCHI_NODE_BIN="$p/bin/node"
export MBJS_NODE_LIB="${MBJS_NODE_LIB:-$p/lib/mochiberry/node}"
exec "$p/bin/mbjs" -m "$p/lib/mochiberry/node/_run.js" "$@"
SH
  chmod 0755 "$P/bin/node"
  NODE="$P/bin/node"
fi
echo "[ok] ${NODE#$P/}"
# one VERSION line for the layer, however often this runs
V="$P/share/mochiberry/VERSION"
mkdir -p "$(dirname "$V")"
{ [ -f "$V" ] && grep -v '^node-layer ' "$V" || true
  echo "node-layer $(cd "$IDE" && git rev-parse --short HEAD 2>/dev/null || echo local)"; } > "$V.tmp" && mv "$V.tmp" "$V"

# ---- smoke test through `node` ----
if [ "$SKIP_SMOKE" = 1 ]; then
  echo "[i] MOCHI_SKIP_SMOKE=1: skipping node smoke test"
  exit 0
fi
if [ "$OS" = windows ]; then RUN="sh $P/bin/node"; else RUN="$NODE"; fi
out=$($RUN -e '
const crypto = require("crypto"), zlib = require("zlib"), path = require("path");
const h = crypto.createHash("sha256").update("mochi").digest("hex").slice(0, 12);
const z = zlib.gunzipSync(zlib.gzipSync(Buffer.from("berry"))).toString();
console.log("node-layer ok", process.version, h, z, path.join("a", "b"));
')
echo "$out"
case "$out" in *"node-layer ok"*"berry"*) ;; *) echo "[!] node smoke test failed"; exit 1 ;; esac
