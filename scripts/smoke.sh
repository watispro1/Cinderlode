#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE_ENTRY="${CORE_ENTRY:-$ROOT_DIR/dist/index.js}"
VERIFIER_BIN="${VERIFIER_BIN:-$ROOT_DIR/edge-proxy/ed25519_verifier/ed25519_verifier}"

CORE_PORT="${CORE_PORT:-18080}"
EDGE_PORT="${EDGE_PORT:-18081}"

if [[ ! -f "$CORE_ENTRY" ]]; then
  echo "ERROR: Core dist entrypoint not found: $CORE_ENTRY (run npm run build)" >&2
  exit 1
fi
if [[ ! -x "$VERIFIER_BIN" ]]; then
  echo "ERROR: Edge verifier binary not found or not executable: $VERIFIER_BIN" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
CORE_PID=""
EDGE_PID=""

stop_pid() {
  local pid="$1"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 30); do
      if ! kill -0 "$pid" 2>/dev/null; then
        wait "$pid" 2>/dev/null || true
        return 0
      fi
      sleep 0.1
    done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
}

cleanup() {
  stop_pid "$EDGE_PID"
  stop_pid "$CORE_PID"
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

DAILY_BODY='{"id":"smoke-daily-1","type":2,"guild_id":"g-smoke","member":{"user":{"id":"u-smoke","username":"miner"},"permissions":"0"},"data":{"id":"c1","name":"daily","type":1}}'

# Generate an ephemeral Ed25519 keypair + signed PING and /daily requests using Go stdlib.
cat > "$TMP_DIR/sign.go" << 'EOF'
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"time"
)

func sign(priv ed25519.PrivateKey, ts, body string) string {
	msg := append([]byte(ts), []byte(body)...)
	return hex.EncodeToString(ed25519.Sign(priv, msg))
}

func main() {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		fmt.Fprintf(os.Stderr, "keygen: %v\n", err)
		os.Exit(1)
	}
	now := time.Now().Unix()
	pingBody := `{"type":1}`
	dailyBody := os.Args[1]
	tsValid := strconv.FormatInt(now, 10)
	tsStale := strconv.FormatInt(now-30, 10)
	fmt.Printf("PUB_HEX=%s\n", hex.EncodeToString(pub))
	fmt.Printf("TS_VALID=%s\n", tsValid)
	fmt.Printf("SIG_PING=%s\n", sign(priv, tsValid, pingBody))
	fmt.Printf("SIG_DAILY=%s\n", sign(priv, tsValid, dailyBody))
	fmt.Printf("TS_STALE=%s\n", tsStale)
	fmt.Printf("SIG_STALE=%s\n", sign(priv, tsStale, pingBody))
}
EOF

eval "$(go run "$TMP_DIR/sign.go" "$DAILY_BODY")"

INTERNAL_BIND="127.0.0.1:${CORE_PORT}" \
DB_URL="$TMP_DIR/cinderlode-smoke.db" \
node "$CORE_ENTRY" >"$TMP_DIR/core.log" 2>&1 &
CORE_PID=$!

DISCORD_PUBLIC_KEY="$PUB_HEX" \
EDGE_BIND="127.0.0.1:${EDGE_PORT}" \
CORE_UPSTREAM="http://127.0.0.1:${CORE_PORT}" \
"$VERIFIER_BIN" >"$TMP_DIR/edge.log" 2>&1 &
EDGE_PID=$!

# Wait for readiness on /healthz through edge -> core (fail fast if either process died)
READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$CORE_PID" 2>/dev/null || ! kill -0 "$EDGE_PID" 2>/dev/null; then
    echo "ERROR: process exited prematurely before readiness" >&2
    echo "--- core.log ---" >&2; cat "$TMP_DIR/core.log" >&2 || true
    echo "--- edge.log ---" >&2; cat "$TMP_DIR/edge.log" >&2 || true
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${EDGE_PORT}/healthz" >"$TMP_DIR/health.out" 2>/dev/null; then
    READY=1
    break
  fi
  sleep 0.1
done

if [[ "$READY" -ne 1 ]]; then
  echo "ERROR: stack did not become ready on :${EDGE_PORT}" >&2
  echo "--- core.log ---" >&2; cat "$TMP_DIR/core.log" >&2 || true
  echo "--- edge.log ---" >&2; cat "$TMP_DIR/edge.log" >&2 || true
  exit 1
fi

HEALTH_BODY="$(cat "$TMP_DIR/health.out")"
if [[ "$HEALTH_BODY" != '{"status":"ok"}' ]]; then
  echo "FAIL: unexpected /healthz body: $HEALTH_BODY" >&2
  exit 1
fi
echo "PASS: GET /healthz -> 200 $HEALTH_BODY"

# 1. Invalid Ed25519 signature must return 401
BAD_CODE="$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST "http://127.0.0.1:${EDGE_PORT}/interactions" \
  -H 'Content-Type: application/json' \
  -H "X-Signature-Timestamp: ${TS_VALID}" \
  -H "X-Signature-Ed25519: $(printf '00%.0s' {1..64})" \
  --data '{"type":1}')"
if [[ "$BAD_CODE" != "401" ]]; then
  echo "FAIL: expected 401 on bad signature, got $BAD_CODE" >&2
  exit 1
fi
echo "PASS: bad Ed25519 signature -> 401"

# 2. Stale timestamp must return 401
STALE_CODE="$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST "http://127.0.0.1:${EDGE_PORT}/interactions" \
  -H 'Content-Type: application/json' \
  -H "X-Signature-Timestamp: ${TS_STALE}" \
  -H "X-Signature-Ed25519: ${SIG_STALE}" \
  --data '{"type":1}')"
if [[ "$STALE_CODE" != "401" ]]; then
  echo "FAIL: expected 401 on stale timestamp, got $STALE_CODE" >&2
  exit 1
fi
echo "PASS: stale timestamp -> 401"

# 3. Valid Ed25519-signed Discord PING must return 200 {"type":1} in < 100ms
START_NS="$(date +%s%N)"
PING_CODE="$(curl -s -o "$TMP_DIR/ping.out" -w '%{http_code}' \
  -X POST "http://127.0.0.1:${EDGE_PORT}/interactions" \
  -H 'Content-Type: application/json' \
  -H "X-Signature-Timestamp: ${TS_VALID}" \
  -H "X-Signature-Ed25519: ${SIG_PING}" \
  --data '{"type":1}')"
END_NS="$(date +%s%N)"
ELAPSED_MS=$(( (END_NS - START_NS) / 1000000 ))
PING_BODY="$(cat "$TMP_DIR/ping.out")"

if [[ "$PING_CODE" != "200" || "$PING_BODY" != '{"type":1}' ]]; then
  echo "FAIL: expected 200 {\"type\":1}, got $PING_CODE $PING_BODY" >&2
  exit 1
fi
if (( ELAPSED_MS >= 100 )); then
  echo "FAIL: PING ACK latency ${ELAPSED_MS}ms exceeded 100ms budget" >&2
  exit 1
fi
echo "PASS: valid Discord PING -> 200 $PING_BODY in ${ELAPSED_MS}ms (< 100ms)"

# 4. Valid Ed25519-signed /daily + duplicate webhook replay must return identical cached response
DAILY_CODE_1="$(curl -s -o "$TMP_DIR/daily1.out" -w '%{http_code}' \
  -X POST "http://127.0.0.1:${EDGE_PORT}/interactions" \
  -H 'Content-Type: application/json' \
  -H "X-Signature-Timestamp: ${TS_VALID}" \
  -H "X-Signature-Ed25519: ${SIG_DAILY}" \
  --data "$DAILY_BODY")"
DAILY_CODE_2="$(curl -s -o "$TMP_DIR/daily2.out" -w '%{http_code}' \
  -X POST "http://127.0.0.1:${EDGE_PORT}/interactions" \
  -H 'Content-Type: application/json' \
  -H "X-Signature-Timestamp: ${TS_VALID}" \
  -H "X-Signature-Ed25519: ${SIG_DAILY}" \
  --data "$DAILY_BODY")"

if [[ "$DAILY_CODE_1" != "200" || "$DAILY_CODE_2" != "200" ]]; then
  echo "FAIL: expected 200 on /daily + replay, got $DAILY_CODE_1 / $DAILY_CODE_2" >&2
  exit 1
fi
if ! diff -q "$TMP_DIR/daily1.out" "$TMP_DIR/daily2.out" >/dev/null; then
  echo "FAIL: duplicate /daily webhook replay did not return identical cached response" >&2
  exit 1
fi
if ! grep -q "Daily Stipend Claimed" "$TMP_DIR/daily1.out"; then
  echo "FAIL: unexpected /daily response: $(cat "$TMP_DIR/daily1.out")" >&2
  exit 1
fi
echo "PASS: valid /daily + duplicate webhook replay -> identical 200 cached response"

# 5. Graceful SIGTERM shutdown on Cinderlode Core
kill -TERM "$CORE_PID"
wait "$CORE_PID"
CORE_PID=""
echo "PASS: Cinderlode Core exited 0 on SIGTERM"
