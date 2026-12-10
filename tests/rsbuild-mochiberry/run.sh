#!/bin/sh
# rsbuild on MochiBerry, end to end: `rsbuild build` and the dev server, with `node` being
# MochiBerry's Node layer (ide/mochiberry/install-node-layer.sh), not Node.js.
#
#   sh ide/tests/rsbuild-mochiberry/run.sh <mochiberry-out-dir> [port]
#
# npm (any Node.js) is used only to fetch the packages, before `node` is switched to MochiBerry.
# Set SKIP_INSTALL=1 when node_modules is already there.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
P=$(cd "$1" && pwd)/usr
PORT=${2:-3123}
cd "$HERE"
if [ "${SKIP_INSTALL:-0}" != 1 ]; then
  npm ci --ignore-scripts --no-audit --no-fund
fi
export PATH="$P/bin:$PATH"
[ "$(command -v node)" = "$P/bin/node" ] || { echo "[!] node on PATH is not MochiBerry's ($(command -v node))"; exit 1; }
echo "[i] node = $(command -v node) $(node -v)"
RSBUILD=node_modules/@rsbuild/core/bin/rsbuild.js

# ---- build ----
rm -rf dist
node "$RSBUILD" build
js=$(cat dist/static/js/index.*.js)
case "$js" in *"built by rsbuild on mbjs"*) ;; *) echo "[!] build output lacks the TS module"; exit 1 ;; esac
grep -q "display:flex" dist/static/css/index.*.css || { echo "[!] build output lacks the CSS"; exit 1; }
echo "[ok] rsbuild build"

# ---- dev server: serve, then rebuild after an edit ----
LOG=${TMPDIR:-/tmp}/rsbuild-mochiberry-dev.$$.log
node "$RSBUILD" dev --port "$PORT" > "$LOG" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true; cp src/greet.ts.orig src/greet.ts 2>/dev/null && rm -f src/greet.ts.orig; true' EXIT
fetch() { curl -fsS --max-time 10 "http://127.0.0.1:$PORT$1" 2>/dev/null || wget -q -T 10 -O - "http://127.0.0.1:$PORT$1"; }
i=0; while ! grep -q "built in" "$LOG"; do
  i=$((i + 1)); [ $i -lt 240 ] || { cat "$LOG"; echo "[!] dev server did not finish its first build"; exit 1; }
  kill -0 $PID 2>/dev/null || { cat "$LOG"; echo "[!] dev server exited"; exit 1; }
  sleep 0.5
done
fetch / | grep -q '<div id="root">' || { cat "$LOG"; echo "[!] dev server did not serve /"; exit 1; }
fetch /static/js/index.js | grep -q "built by rsbuild on mbjs" || { echo "[!] dev server did not serve index.js"; exit 1; }
cp src/greet.ts src/greet.ts.orig
sed 's/built by rsbuild on mbjs/HOT-RELOADED/' src/greet.ts.orig > src/greet.ts
i=0; while ! fetch /static/js/index.js | grep -q "HOT-RELOADED"; do
  i=$((i + 1)); [ $i -lt 60 ] || { cat "$LOG"; echo "[!] dev server did not rebuild after an edit"; exit 1; }
  sleep 0.5
done
echo "[ok] rsbuild dev (serve + rebuild)"
