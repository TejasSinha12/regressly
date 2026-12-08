#!/usr/bin/env bash
# A one-minute demo of regressly for a screen recording. It runs for real, on the free echo model, in a new
# temporary folder, so it needs no API key and leaves nothing behind.
#
#   npm run build
#   asciinema rec demo.cast -c scripts/demo.sh      # or just: scripts/demo.sh
#   agg demo.cast demo.gif                          # optional: turn the recording into a GIF
#
# DEMO_PAUSE sets the seconds between steps (default 1.5; 0 for a quick check).
set -euo pipefail

CLI="$(cd "$(dirname "$0")/.." && pwd)/dist/cli.js"
[ -f "$CLI" ] || { echo "Build first: npm run build" >&2; exit 1; }
PAUSE="${DEMO_PAUSE:-1.5}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
regressly() { node "$CLI" "$@"; }

if [ -n "${NO_COLOR:-}" ]; then DIM="" BOLD="" OFF=""; else DIM=$'\033[2m' BOLD=$'\033[1m' OFF=$'\033[0m'; fi

say() { printf '\n%s# %s%s\n' "$DIM" "$1" "$OFF"; sleep "$PAUSE"; }
# print the command as if typed, then run it; a failing test run is part of the demo, so keep going
step() {
  printf '%s$ %s%s\n' "$BOLD" "$*" "$OFF"
  sleep "$PAUSE"
  eval "$@" || true
  sleep "$PAUSE"
}

say "A test file: the prompt, some inputs, and what every good answer must do"
step regressly init
step cat regressly/example.yaml

say "Run it and save the result as the baseline"
step regressly test --out .regressly/baseline.json

say "Now someone rewords the refund question..."
step "sed -i.bak 's/Can I get a refund within 30 days?/Can I get my money back?/' regressly/example.yaml && rm regressly/example.yaml.bak"

say "...and regressly catches the answer that got worse"
step regressly test --compare .regressly/baseline.json
