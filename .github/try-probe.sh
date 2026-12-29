cd "$RUNNER_TEMP"
E=$(node -e 'process.stdout.write(require("electron"))')
P="$GITHUB_WORKSPACE/.github/try-probe.cjs"
for m in nowindow inactive accessory-hidden; do
  open -a TextEdit; sleep 3
  MODE=$m perl -e 'alarm 40; exec @ARGV' "$E" "$P" 2>/dev/null | grep probe || echo "[probe] $m failed"
done
