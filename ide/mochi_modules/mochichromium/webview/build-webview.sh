#!/bin/sh
# build-webview.sh — compile the mochichromium CEF WebView app (CEF 94, MinGW).
#
# Produces webview/bin/mochichromium_webview.exe plus the CEF runtime files it
# needs (libcef.dll, *.pak, icudtl.dat, locales, swiftshader...) copied next to
# it. The app is the *real* Chromium host: it links libcef via the C++ wrapper
# (libcef_dll_wrapper) and renders a page in a native Win32 window.
#
# WHY THE FLAGS
#   -DWRAPPING_CEF_SHARED   : the wrapper's cpptoc/ctocpp headers require it.
#   -fpermissive -include cstring : CEF 94 headers predate some modern GCC
#                             strictness (bare strlen in a template); harmless.
#   libcef_mingw.a          : import lib generated from libcef.dll with
#                             gendef+dlltool (the official libcef.lib is MSVC).
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
SDK="$HERE/sdk/cef_binary_94.4.11+gc4d96f0+chromium-94.0.4606.81_windows64_minimal"
CXX=${CXX:-g++}
CC=${CC:-gcc}
OUT="$HERE/bin"
# Object files are large (~250 TUs) and E: is nearly full, so build objects in
# the system temp dir when it has more room (override with MCR_OBJDIR).
OBJ="${MCR_OBJDIR:-${TEMP:-/tmp}/mcr_webview_obj}"
rm -rf "$OBJ"
mkdir -p "$OUT" "$OBJ"

CXXFLAGS="-std=gnu++17 -O2 -DWRAPPING_CEF_SHARED -fpermissive -include cstring -w -I $SDK -I $SDK/include"

echo "[1/4] compile libcef_dll_wrapper (C++ -> C API bridge)"
# Compile every .cc under libcef_dll (base support TUs + all cpptoc/ctocpp
# bindings + the amalgamated wrapper). The cpptoc/ctocpp TUs are NOT #included
# by the amalgamation — each defines one CefXxx::Create / conversion — so they
# must be compiled individually. Skip only libcef_dll_dylib.cc (builds libcef
# itself, not the wrapper). Parallelized because it is ~250 TUs.
WRAP_OBJS=""
i=0
: > "$OBJ/wrap_sources.txt"
for src in $(find "$SDK/libcef_dll" -name '*.cc' \
               ! -name 'libcef_dll_dylib.cc' | sort); do
  o="$OBJ/wrap_$i.o"; i=$((i+1))
  echo "$src" >> "$OBJ/wrap_sources.txt"
  WRAP_OBJS="$WRAP_OBJS $o"
done
# -O0 for these TUs keeps the compile fast; the app itself is -O2.
WRAP_CXXFLAGS="-std=gnu++17 -O0 -DWRAPPING_CEF_SHARED -fpermissive -include cstring -w -I $SDK -I $SDK/include -I $SDK/libcef_dll"
cat > "$OBJ/one.sh" <<EOF
#!/bin/sh
src=\$1; obj=\$2
exec $CXX $WRAP_CXXFLAGS -c "\$src" -o "\$obj"
EOF
chmod +x "$OBJ/one.sh"
i=0
while read -r src; do
  o="$OBJ/wrap_$i.o"; i=$((i+1))
  echo "$src" "$o"
done < "$OBJ/wrap_sources.txt" > "$OBJ/wrap_jobs.txt"
JOBS=$(nproc 2>/dev/null || echo 4)
if ! xargs -P "$JOBS" -L 1 "$OBJ/one.sh" < "$OBJ/wrap_jobs.txt"; then
  echo "[!!] wrapper compile failed"; exit 1
fi

echo "[2/4] compile webview app"
$CXX $CXXFLAGS -c "$HERE/src/webview_app.cc" -o "$OBJ/app.o"

echo "[3/4] import lib from libcef.dll (gendef + dlltool)"
if [ ! -f "$SDK/libcef_mingw.a" ]; then
  ( cd "$SDK" && gendef -f libcef.def Release/libcef.dll >/dev/null 2>&1 \
      && dlltool -d libcef.def -D libcef.dll -l libcef_mingw.a )
fi

echo "[4/4] link exe"
# Static C++ runtime so the app does not need libstdc++-6/libgcc_s DLLs. The
# MCF thread runtime (libmcfgthread) is linked statically too (the compiler
# knows its path); the matching libmcfgthread-2.dll is staged below as a
# fallback for toolchains that only ship the shared form.
MCF_A=$($CXX -print-file-name=libmcfgthread.a)
MCF_LINK=""
[ -f "$MCF_A" ] && MCF_LINK="$MCF_A"
$CXX -O2 -municode -static-libgcc -static-libstdc++ \
  $MCF_LINK \
  -o "$OUT/mochichromium_webview.exe" "$OBJ/app.o" $WRAP_OBJS \
  "$SDK/libcef_mingw.a" -lole32 -loleaut32 -lshlwapi -luuid -lcomdlg32 \
  -lwinmm -lws2_32 -lgdi32 -luser32 -ladvapi32 -lshell32 \
  -Wl,-subsystem,windows

echo "[ok] $OUT/mochichromium_webview.exe"

echo "[+] staging CEF runtime next to the exe"
# MinGW thread runtime (shared) — resolve next to the compiler.
MCF_DLL=$($CXX -print-file-name=libmcfgthread-2.dll)
[ -f "$MCF_DLL" ] && cp -f "$MCF_DLL" "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/libcef.dll"            "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/chrome_elf.dll"        "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/libEGL.dll"            "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/libGLESv2.dll"         "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/d3dcompiler_47.dll"    "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/vk_swiftshader.dll"    "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/vulkan-1.dll"          "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/snapshot_blob.bin"     "$OUT/" 2>/dev/null || true
cp -f "$SDK/Release/v8_context_snapshot.bin" "$OUT/" 2>/dev/null || true
cp -rf "$SDK/Resources/." "$OUT/" 2>/dev/null || true

# Stage the sample web app (web/index.html + style.css + app.js) next to the
# exe; the app loads it as the default page (file://<exe dir>/web/index.html).
if [ -d "$HERE/web" ]; then
  rm -rf "$OUT/web"
  cp -rf "$HERE/web" "$OUT/web"
  echo "[ok] sample web app staged in $OUT/web"
fi
echo "[ok] runtime staged in $OUT"
