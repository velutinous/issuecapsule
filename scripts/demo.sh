#!/usr/bin/env bash
# Full IssueCapsule walkthrough on the synthetic TinyCart demo.
# Usage: scripts/demo.sh [output-dir]      (needs Node 22+, Docker for the last step)
# Set ISSUECAPSULE_CA_CERT=/path/ca.pem if your network intercepts TLS (corporate proxy).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/demo-output}"
IC="node $ROOT/bin/issuecapsule.js"
CA=()
[ -n "${ISSUECAPSULE_CA_CERT:-}" ] && CA=(--ca-cert "$ISSUECAPSULE_CA_CERT")

rm -rf "$OUT" && mkdir -p "$OUT"
WORK="$(mktemp -d)"
cp -a "$ROOT/examples/tinycart" "$WORK/tinycart"
rm -rf "$WORK/tinycart/.issuecapsule" "$WORK/tinycart/test-results"
cd "$WORK/tinycart"
[ -d node_modules/@playwright/test ] || npm ci --no-audit --no-fund

step() { printf '\n\033[1m$ %s\033[0m\n' "$*"; }

step issuecapsule record --project .
$IC record --project .
step issuecapsule preview --project .
$IC preview --project .
if docker info >/dev/null 2>&1; then
  step issuecapsule minimise --project . --yes
  $IC minimise --project . --yes "${CA[@]}"
fi
step issuecapsule pack --project .
$IC pack --project . || true
step issuecapsule pack --project . --redact-files --out "$OUT/tinycart.executable.capsule.tgz"
$IC pack --project . --redact-files --out "$OUT/tinycart.executable.capsule.tgz"
step issuecapsule pack --project . --kind evidence --out "$OUT/tinycart.evidence.capsule.tgz"
$IC pack --project . --kind evidence --out "$OUT/tinycart.evidence.capsule.tgz"
step issuecapsule validate tinycart.executable.capsule.tgz
$IC validate "$OUT/tinycart.executable.capsule.tgz"
step issuecapsule inspect tinycart.executable.capsule.tgz
$IC inspect "$OUT/tinycart.executable.capsule.tgz"
if docker info >/dev/null 2>&1; then
  step issuecapsule run tinycart.executable.capsule.tgz --yes
  (cd "$OUT" && $IC run tinycart.executable.capsule.tgz --yes --out repro "${CA[@]}")
else
  echo "Docker not available: skipping 'issuecapsule run'."
fi
rm -rf "$WORK"
echo
echo "Outputs in $OUT"
