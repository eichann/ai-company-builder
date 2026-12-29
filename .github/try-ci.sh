#!/bin/bash
# One-off: the whole trial with its app on a GitHub Mac, operated only through `pnpm try ui`. Removed afterwards.
set -u
export NODE_OPTIONS=
T="node $PWD/staging/try/try.mjs"
fail() { echo "FAIL $*"; $T logs app --lines 60; $T logs server --lines 30; $T logs renderer; $T stop; exit 1; }
ui() { $T ui "$@"; }
ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
front() { lsappinfo info -only name "$(lsappinfo front)" 2>/dev/null; }
until_text() { for i in $(seq 1 600); do ui text 2>/dev/null | grep -qF "$1" && return 0; sleep 0.2; done; return 1; }

open -a TextEdit; sleep 3; echo "frontmost before: $(front)"
S=$(ms); $T || fail start; echo "first start: $(( $(ms)-S ))ms"
sleep 8; echo "frontmost after start: $(front)"
ui windows
until_text 'ログイン' || until_text 'メール' || fail 'no sign-in screen'
ui text | head -30
ui shot || fail shot
ui js 'navigator.userAgent'
EMAIL=$(head -c 2000 ~/acb-try/secrets/accounts* 2>/dev/null | grep -o '[a-z0-9._-]*@[a-z0-9.-]*' | head -1)
PASS=$(node -e 'const {loadAccounts,kitPaths}=require(process.argv[1]);const [e,a]=[...loadAccounts(kitPaths(process.env.HOME+"/acb-try").accounts)][0];process.stdout.write(e+" "+a.password)' "$PWD/staging/lib/kit.mjs")
set -- $PASS
echo "::add-mask::$2"
ui type 'css:input[type=email]' "$1" || fail email
ui type 'css:input[type=password]' "$2" >/dev/null || fail password
ui click 'css:button[type=submit]' || fail submit
until_text 'すべての部署' || fail 'no department screen'
ui click 'すべての部署' || fail departments
sleep 1; ui click 'すべての部署にする' || ui text
sleep 8; ui click '始める' || fail 'start button'
sleep 45; ui text | head -60; ui shot
echo "--- ask"; S=$(ms); ui ask '「試し」とだけ返してください' --timeout 90; echo "ask took $(( $(ms)-S ))ms"; ui text | head -40; ui shot; $T logs ai --lines 10; $T logs app --lines 15
ui js 'document.cookie="trial=kept; max-age=3600"; localStorage.setItem("trial","kept"); 1'
echo "--- a site window's cookie survives a restart"
echo "--- edits"
F=client/index.html
R=$(grep -rl --include=*.tsx 'ログイン' client/src/features/auth | head -1); echo "renderer file: $R"
WORD=$(ui text | grep -m1 . ); echo "first line on screen: $WORD"
S=$(ms); python3 - <<'PY'
p='client/src/index.css'; open(p,'a').write('\nbody::before{content:"EDIT-CSS";position:fixed;bottom:0;left:0;z-index:99}\n')
PY
for i in $(seq 1 300); do ui js 'getComputedStyle(document.body,"::before").content' 2>/dev/null | grep -q EDIT-CSS && break; sleep 0.1; done; echo "screen (css) visible in $(( $(ms)-S ))ms"
S=$(ms); echo 'body::after{content:"EDIT-TWO" !important}' >> client/src/index.css
for i in $(seq 1 300); do ui js 'getComputedStyle(document.body,"::after").content' 2>/dev/null | grep -q EDIT-TWO && break; sleep 0.1; done; echo "screen (css, second edit) visible in $(( $(ms)-S ))ms"
S=$(ms); O=$(ui js 'performance.timeOrigin' | grep value)
printf '\nwindow.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.editPreload = "1" })\n' >> client/electron/preload.ts
for i in $(seq 1 600); do ui js 'document.documentElement.dataset.editPreload' 2>/dev/null | grep -q '"1"' && break; sleep 0.1; done; echo "preload visible in $(( $(ms)-S ))ms"
P=$(ui ping | grep pid); S=$(ms)
printf '\nprocess.env.ACB_EDIT_MAIN = "1"\n' >> client/electron/main.ts
for i in $(seq 1 900); do N=$(ui ping 2>/dev/null | grep pid); [ -n "$N" ] && [ "$N" != "$P" ] && break; sleep 0.1; done; echo "main: app restarted in $(( $(ms)-S ))ms"
[ -n "$N" ] && [ "$N" != "$P" ] || { $T logs app --lines 40; fail "no restart after a main edit"; }
echo "frontmost at restart: $(front)"
for i in $(seq 1 300); do ui text 2>/dev/null | grep -q . && break; sleep 0.1; done; echo "main: screen back in $(( $(ms)-S ))ms"
sleep 20; echo '--- after the restart'; ui text | head -20
echo "frontmost after restart: $(front)"
sleep 3; ui js '[document.cookie, localStorage.getItem("trial")]'; ui text | head -15
S=$(ms); A=$(lsof -nP -iTCP:14101 -sTCP:LISTEN -t | head -1)
printf '\n// edit\n' >> server/src/index.ts
for i in $(seq 1 600); do B=$(lsof -nP -iTCP:14101 -sTCP:LISTEN -t | head -1); [ -n "$B" ] && [ "$B" != "$A" ] && curl -sf localhost:14101/api/config >/dev/null && break; sleep 0.1; done; echo "server answering again in $(( $(ms)-S ))ms"
git checkout -q client/src/index.css client/electron/preload.ts client/electron/main.ts server/src/index.ts
echo "--- a second bring keeps the login"
S=$(ms); $T || fail again; echo "warm start: $(( $(ms)-S ))ms"; sleep 8; ui text | head -15; ui js '[document.cookie, localStorage.getItem("trial")]'
$T logs refused --lines 5
ui front; sleep 2; echo "frontmost after front: $(front)"; ui shot
mkdir -p "$RUNNER_TEMP/shots"; cp ~/acb-try/shots/*.png "$RUNNER_TEMP/shots/"
$T stop; $T status; $T delete --yes; sleep 2
ps -axo command | grep -c '[a]cb-try/' || true
