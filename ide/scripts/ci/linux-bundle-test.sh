#!/bin/sh
# End-to-end test of a Mochi IDE Linux bundle (package-linux.sh) on the machine it runs on:
# engine, Node layer, the server, the workbench page, project create/delete, PTY terminal, exec.
#   sh linux-bundle-test.sh <MochiIDE-linux-...dir> [port]
# Needs only sh + curl or wget (busybox wget on a bare Alpine). Exit status = number of failed checks.
B=$(cd "${1:?bundle folder}" && pwd)
P=${2:-8711}
U=http://127.0.0.1:$P
PROJ=${TMPDIR:-/tmp}/mochi-bundle-test-projects
FAILS=0
ok() { echo "OK    $*"; }
bad() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }
if command -v curl >/dev/null 2>&1; then
  get() { curl -fs "$U$1"; }
  post() { curl -fs -X POST -H 'content-type: application/json' -d "$2" "$U$1"; }
else
  get() { wget -q -O - "$U$1"; }
  post() { wget -q -O - --header='content-type: application/json' --post-data="$2" "$U$1"; }
fi

echo "== $(uname -srm) | $( (. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME") ) | $(basename "$B")"
"$B/usr/bin/mbjs" -v 2>&1 | head -1
v=$("$B/usr/bin/mbjs" -e 'print(6*7)' 2>&1) && [ "$v" = 42 ] && ok "mbjs runs" || bad "mbjs: $v"
n=$("$B/usr/bin/node" -e 'console.log(process.platform + " " + process.arch + " " + require("path").join("a","b"))' 2>&1)
case $n in linux*a/b) ok "node layer: $n" ;; *) bad "node layer: $n" ;; esac

rm -rf "$PROJ"
HOME=${HOME:-/root} "$B/mochi-ide" --no-window --port "$P" --projects "$PROJ" > "${TMPDIR:-/tmp}/mochi-bundle-test.log" 2>&1 &
i=0
while [ $i -lt 80 ] && ! get /api/version >/dev/null 2>&1; do sleep 0.5; i=$((i + 1)); done
if v=$(get /api/version); then ok "server up after ~$((i / 2))s: $v"; else
  bad "server did not start"; tail -30 "${TMPDIR:-/tmp}/mochi-bundle-test.log"; exit 99
fi
get / | grep -q '<div id="app">' && ok "workbench page" || bad "workbench page"
s=$(get /vendor/vue.global.prod.js | wc -c)
[ "${s:-0}" -gt 10000 ] && ok "static assets ($s bytes vue)" || bad "static assets"

c=$(post /api/workspace/project '{"projectName":"bundle-test","starterKit":"Pure MBJS Script"}')
echo "$c" | grep -q '"projectName":"bundle-test"' && ok "create project" || bad "create project: $(echo "$c" | head -c 200)"
[ -d "$PROJ/bundle-test" ] && ok "project folder $(ls "$PROJ/bundle-test" | tr '\n' ' ')" || bad "project folder missing"

st=$(post /api/terminal/mbjs/start '{"shell":"sh","cols":100,"rows":24}')
sid=$(echo "$st" | sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p')
out=$(post /api/terminal/mbjs/send "{\"sessionId\":\"$sid\",\"data\":\"echo pty-\$((6*7)); pwd; tty; mbjs -e 'print(1+1)'\\n\"}")
i=0
while [ $i -lt 20 ]; do
  case $out in *pty-42*/dev/pts*) break ;; esac
  out="$out$(post /api/terminal/mbjs/poll "{\"sessionId\":\"$sid\",\"waitMs\":500}")"
  i=$((i + 1))
done
case $out in *pty-42*) ok "terminal runs commands (session $sid)" ;; *) bad "terminal: $(echo "$out" | head -c 300)" ;; esac
case $out in */dev/pts/*) ok "terminal is a real PTY" ;; *) echo "note  terminal in pipe mode" ;; esac
case $out in *bundle-test*) ok "terminal cwd is the project" ;; *) echo "note  terminal cwd not the project" ;; esac
post /api/terminal/mbjs/stop "{\"sessionId\":\"$sid\"}" > /dev/null

e=$(post /api/terminal/exec '{"command":"echo exec-ok; mbjs -v | head -1","shellMode":"sh"}')
echo "$e" | grep -q exec-ok && ok "/api/terminal/exec" || bad "exec: $(echo "$e" | head -c 200)"

d=$(post /api/workspace/projects/delete '{"name":"bundle-test","deleteFiles":true}')
echo "$d" | grep -q '"ok":true' && [ ! -e "$PROJ/bundle-test" ] && ok "delete project (folder removed)" || bad "delete: $(echo "$d" | head -c 200)"

"$B/mochi-ide" --stop > /dev/null 2>&1
sleep 1
get /api/version >/dev/null 2>&1 && bad "server still running after --stop" || ok "mochi-ide --stop"
rm -rf "$PROJ"
echo "== $FAILS failed"
exit $FAILS
