#!/bin/sh
# CI: rsbuild end-to-end on MochiBerry's node (tests/rsbuild-mochiberry/run.sh). On failure the
# tail of the log goes into a public annotation, and a crash (signal) is re-run under gdb for a
# backtrace (job logs need admin rights; annotations are public).
#
#   sh ide/scripts/ci/rsbuild-e2e.sh <target-name> <mochiberry-out-dir>
set -u
TARGET=$1
OUT=$(cd "$2" && pwd)
T=ide/tests/rsbuild-mochiberry
LOG=e2e-$TARGET.log
status=0
sh "$T/run.sh" "$OUT" > "$LOG" 2>&1 || status=$?
cat "$LOG"
[ "$status" = 0 ] && exit 0

esc() { sed -e 's/%/%25/g' | tr -d '\r' | sed -e 's/\x1b\[[0-9;]*m//g' | awk 'BEGIN{ORS="%0A"} {print}'; }
echo "::error title=rsbuild e2e $TARGET failed (exit $status)::$(tail -25 "$LOG" | esc)"

# exit >= 128: killed by a signal (139 = SIGSEGV). Find what crashed and get a backtrace.
if [ "$status" -ge 128 ]; then
  # Linux runners: gdb (package lists first); macOS runners: lldb from the Xcode tools
  if ! command -v gdb >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    { sudo apt-get update -qq && sudo apt-get install -y -qq gdb; } >/dev/null 2>&1 || true
  fi
  P="$OUT/usr"
  cd "$T"
  for probe in "-e console.log(1)" \
               "-e require('@rspack/binding')" \
               "node_modules/@rsbuild/core/bin/rsbuild.js build"; do
    # shellcheck disable=SC2086
    MOCHI_NODE_BIN="$P/bin/node" MBJS_NODE_LIB="$P/lib/mochiberry/node" \
      "$P/bin/mbjs" -m "$P/lib/mochiberry/node/_run.js" $probe > /dev/null 2>&1
    rc=$?
    echo "[probe] node $probe -> exit $rc"
    if [ "$rc" -ge 128 ]; then
      bt="no gdb/lldb"
      if command -v gdb >/dev/null 2>&1; then
        # shellcheck disable=SC2086
        bt=$(MOCHI_NODE_BIN="$P/bin/node" MBJS_NODE_LIB="$P/lib/mochiberry/node" \
          gdb -q -batch -ex run -ex bt -ex 'info sharedlibrary' \
          --args "$P/bin/mbjs" -m "$P/lib/mochiberry/node/_run.js" $probe 2>&1 | grep -E '^#|signal|SIG|mochinapi|libmbjs|rspack' | head -40)
      elif command -v lldb >/dev/null 2>&1; then
        # shellcheck disable=SC2086
        bt=$(MOCHI_NODE_BIN="$P/bin/node" MBJS_NODE_LIB="$P/lib/mochiberry/node" \
          lldb --batch -o run -k bt -k quit -- "$P/bin/mbjs" -m "$P/lib/mochiberry/node/_run.js" $probe 2>&1 | grep -E 'frame #|stop reason|EXC_|mochinapi|libmbjs|rspack' | head -40)
      fi
      echo "$bt"
      echo "::error title=crash in $TARGET: node $probe (exit $rc)::$(printf '%s\n' "$bt" | esc)"
      break
    fi
  done
fi
exit "$status"
