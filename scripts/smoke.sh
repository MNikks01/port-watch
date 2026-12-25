#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, auth, and (with an API key and the ingest token) the main flow: set a
# webhook, watch a ship, post its AIS positions, wait for the worker to turn them into a port call and an alert, and check
# the webhook got it. Use a key made for this test: it adds a watch and a webhook to its own account.
# Usage: scripts/smoke.sh <base-url> [api-key] [ingest-token] [hook-url-as-the-worker-sees-it] [hook-url-from-here]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key] [ingest-token] [hook-url] [hook-url-from-here]}"
KEY="${2:-}"
TOKEN="${3:-}"
HOOK="${4:-http://hook:8080/hook}"
HOOK_HERE="${5:-http://localhost:8080/hook}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/ports")" = 401 ] || fail "ports were served without a key"
[ "$(status -X POST "$BASE/v1/positions" -H 'content-type: application/json' -d '{"positions":[]}')" != 202 ] || fail "positions were taken without the token"

if [ -n "$KEY" ] && [ -n "$TOKEN" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  send() { curl -sf -X "$1" "$BASE$2" "${AUTH[@]}" -d @-; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  MMSI=$((199000000 + RANDOM))

  get /v1/ports | grep -q '"code":"INMUN"' || fail "the port list"
  echo "{\"webhookUrl\":\"$HOOK\"}" | send PUT /v1/settings | grep -q '"secret":"whsec_' || fail "set the webhook"
  echo "{\"kind\":\"vessel\",\"mmsi\":$MMSI,\"thresholdHours\":1,\"label\":\"smoke test\"}" | send POST /v1/watches | grep -q '"openAlertId":null' || fail "add a watch"
  # Slowed down in Mundra's anchorage three hours ago, still there an hour ago.
  T1=$(date -u -d '-3 hours' +%FT%TZ 2>/dev/null || date -u -v-3H +%FT%TZ)
  T2=$(date -u -d '-1 hours' +%FT%TZ 2>/dev/null || date -u -v-1H +%FT%TZ)
  curl -sf "$BASE/v1/positions" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
    -d "{\"positions\":[{\"mmsi\":$MMSI,\"ts\":\"$T1\",\"lat\":22.74,\"lon\":69.58,\"sog\":0.3,\"name\":\"SMOKE TEST\"},{\"mmsi\":$MMSI,\"ts\":\"$T2\",\"lat\":22.74,\"lon\":69.58,\"sog\":0.2}]}" \
    | grep -q '"accepted":2' || fail "post positions"
  for _ in $(seq 1 90); do get "/v1/vessels/$MMSI" 2>/dev/null | grep -q '"status":"waiting"' && break; sleep 1; done
  get "/v1/vessels/$MMSI" | grep -q '"status":"waiting"' || fail "the positions did not become a port call"
  for _ in $(seq 1 120); do ALERTS=$(get /v1/alerts); echo "$ALERTS" | grep -q "SMOKE TEST has waited" && break; sleep 1; done
  echo "$ALERTS" | grep -q "SMOKE TEST has waited 3 h at Mundra" || fail "no alert for the ship: $ALERTS"
  if curl -sf "$HOOK_HERE" >/dev/null 2>&1; then
    for _ in $(seq 1 30); do curl -sf "$HOOK_HERE" | grep -q '"received":[1-9]' && break; sleep 1; done
    curl -sf "$HOOK_HERE" | grep -q "\"mmsi\":$MMSI" || fail "the webhook did not get the alert"
  fi
fi
echo "smoke ok: $BASE"
