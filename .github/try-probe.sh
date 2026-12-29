cd "$RUNNER_TEMP"
E=$(node -e 'process.stdout.write(require("electron"))')
rm -rf app && mkdir app && cp "$GITHUB_WORKSPACE/.github/try-probe-main.mjs" app/main.mjs && echo '{"name":"p","type":"module","main":"main.mjs"}' > app/package.json
for m in none load define cache; do
  open -a TextEdit; sleep 3
  MODE=$m perl -e 'alarm 40; exec @ARGV' "$E" -r "$GITHUB_WORKSPACE/.github/try-probe.cjs" app 2>&1 | grep probe || echo "[probe] $m failed"
done
