#!/usr/bin/env bash
# Stages the Windows release image and zips it.
#
#   MochiIDE-win-x64/
#     mochi-ide-server.jar   Kotlin IDE server (module :server) - the main app.
#                            Serves the embedded workbench and opens it in an app
#                            window of the OS web engine (Edge --app = WebView2 engine).
#     runtime/               minimal JRE (jlink) for the jar - no system Java needed.
#     mochiide.ico           app icon (shortcuts)
#     mbjs/                  optional MochiBerry engine bundle: MochiIDE.exe, usr/, ide/,
#                            assets/ (the mbjs server + Node backend variant)
#     README.txt
#
# Set MOCHIIDE_NATIVE_BIN to a GraalVM native-image build (mochi-ide.exe) to ship
# that instead of the jar + jlink runtime.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/.." && pwd)"
ide="$repo/ide"
stage="$here/dist/MochiIDE-win-x64"
zip_out="$here/mochiide-windows-x86_64.zip"
jar="$repo/server/build/libs/mochi-ide-server.jar"
native_bin="${MOCHIIDE_NATIVE_BIN:-$here/dist/mochi-ide.exe}"

fail() { echo "error: $*" >&2; exit 1; }

if [ -n "${MOCHIIDE_NATIVE_BIN:-}" ]; then
  [ -f "$MOCHIIDE_NATIVE_BIN" ] || fail "MOCHIIDE_NATIVE_BIN not found: $MOCHIIDE_NATIVE_BIN"
  native_bin="$MOCHIIDE_NATIVE_BIN"
  echo "==> app mode: native ($native_bin)"
elif [ -f "$native_bin" ] && [ -f "$jar" ] && [ -d "$here/dist/jre" ]; then
  echo "==> app mode: kotlin jar + jlink runtime, launched by $native_bin"
else
  fail "app not prepared - run launcher/build-setup.sh (builds :server:serverJar, jlink runtime and mochi-ide.exe)"
fi

if [ ! -f "$here/MochiIDE.exe" ]; then
  echo "error: $here/MochiIDE.exe missing - run launcher/build.sh first" >&2
  exit 1
fi
if [ ! -d "$here/usr/bin" ]; then
  echo "error: $here/usr missing (MochiBerry runtime)" >&2
  exit 1
fi

echo "==> staging $stage"
rm -rf "$stage"
mkdir -p "$stage/mbjs/ide/vendor"

cp "$native_bin" "$stage/mochi-ide.exe"
if [ -z "${MOCHIIDE_NATIVE_BIN:-}" ]; then
  cp "$jar" "$stage/mochi-ide-server.jar"
  rm -rf "$stage/runtime"
  cp -r "$here/dist/jre" "$stage/runtime"
fi
cp "$here/launcher/mochiide.ico" "$stage/mochiide.ico"

cp "$here/MochiIDE.exe" "$stage/mbjs/"
cp -r "$here/usr" "$stage/mbjs/usr"

for d in src public lang themes extensions templates; do
  if [ -d "$ide/$d" ]; then
    cp -r "$ide/$d" "$stage/mbjs/ide/$d"
  fi
done
if [ -d "$ide/vendor/sevm" ]; then cp -r "$ide/vendor/sevm" "$stage/mbjs/ide/vendor/sevm"; fi
# Shadow the ambient native modules: loadNative() walks from the workspace root UP through every
# mochi_modules/ directory, so a stale ~/mochi_modules/mochinode_net.dll in the user profile would
# beat the bundled runtime (installs under %LOCALAPPDATA% always sit below it). Shipping the same
# DLL inside ide/mochi_modules/<name>/lib/<name>_<arch>.dll makes the bundle win.
if [ -f "$here/usr/lib/mochiberry/mochinode_net/lib/mochinode_net_x86_64.dll" ]; then
  mkdir -p "$stage/mbjs/ide/mochi_modules/mochinode_net/lib"
  cp "$here/usr/lib/mochiberry/mochinode_net/lib/mochinode_net_x86_64.dll" \
     "$stage/mbjs/ide/mochi_modules/mochinode_net/lib/mochinode_net_x86_64.dll"
fi
# the mbjs server imports Hono from node_modules/hono (no other npm package is needed)
if [ -d "$ide/node_modules/hono" ]; then
  mkdir -p "$stage/mbjs/ide/node_modules"
  cp -r "$ide/node_modules/hono" "$stage/mbjs/ide/node_modules/hono"
fi
if [ -d "$repo/assets" ]; then cp -r "$repo/assets" "$stage/mbjs/assets"; fi

cat > "$stage/README.txt" <<'EOF'
MochiBerry BundleIDE (Mochi IDE) - Windows x86_64
=================================================

APP UTAMA (Kotlin):
  mochi-ide-server.jar   server IDE Kotlin (module :server). Workbench-nya
                         tertanam di dalam jar; jendela IDE dibuka dengan mesin
                         web milik OS: Microsoft Edge --app di Windows (engine
                         Chromium/WebView2 yang sudah ada di Win10/11).
  runtime/               JRE minimal (jlink) - Java tidak perlu terpasang di sistem.

Jalankan:
  runtime\bin\javaw.exe -jar mochi-ide-server.jar
  runtime\bin\javaw.exe -jar mochi-ide-server.jar --no-window --port 8090
  runtime\bin\javaw.exe -jar mochi-ide-server.jar --stop

Bundle opsional (engine MochiBerry / backend Node):
  mbjs\MochiIDE.exe      launcher native; saat pertama kali dijalankan ia meminta
                         izin install MochiBerry ke %LOCALAPPDATA%\MochiBerryIDE
  mbjs\usr\              runtime MochiBerry: bin/mbjs.exe, bin/mbjsc.exe,
                         bin/cmochi.exe, lib/cmochicode_x86_64.dll, lib/mochiberry/*
  mbjs\ide\              IDE: src/ (server mbjs + frontend), public/ (workbench),
                         lang/ (EN/ID), themes/, templates/, vendor/sevm
  mbjs\assets\           logo brand

Proyek default: %USERPROFILE%\MochiProjects
EOF

echo "==> zip"
rm -f "$zip_out"
if command -v zip >/dev/null 2>&1; then
  (cd "$here/dist" && zip -qr "$zip_out" "MochiIDE-win-x64")
else
  (cd "$here/dist" && tar -a -cf "$zip_out" "MochiIDE-win-x64")
fi

du -sh "$stage" "$zip_out" 2>/dev/null || true
echo "==> $zip_out"
