set -u
cd "$(dirname "$0")/.."
DIR=$(mktemp -d)
printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=op.test\n[ext]\nsubjectAltName=DNS:op.test\n' > "$DIR/c.cnf"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$DIR/key.pem" -out "$DIR/cert.pem" -config "$DIR/c.cnf" 2>/dev/null
xcrun swiftc -O -o "$DIR/order" try/order.swift || true
sw_vers; uptime
BROWSER_TEST_DIR="$DIR" BROWSER_TEST_PORT=24871 NODE_OPTIONS='--import tsx' "$(node -p "require('electron')")" try/dock.ts > "$DIR/app.log" 2>&1 &
P=$!
"$DIR/order" $P 250 > "$DIR/order.txt" &
wait $P; echo "exit $?"; uptime
grep RESULT "$DIR/app.log" || tail -40 "$DIR/app.log"
grep -o '"error":.*' "$DIR/result.json" || true
echo "--- what was where"; { grep -E '^[0-9]{13} ' "$DIR/app.log"; cat "$DIR/order.txt"; } | sort -n | head -150
