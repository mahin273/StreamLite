#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

RESULTS_DIR="$ROOT_DIR/loadtest/results"
mkdir -p "$RESULTS_DIR"

SCENARIO="${1:-all}"
SCENARIO_DURATION="${SCENARIO_DURATION:-15s}"

run_k6() {
  local script_name="$1"
  local summary_file="$RESULTS_DIR/${script_name}.summary.json"
  echo "[loadtest] Running loadtest/${script_name}.js (duration=${SCENARIO_DURATION})..."

  if command -v k6 >/dev/null 2>&1; then
    SCENARIO_DURATION="$SCENARIO_DURATION" k6 run \
      --summary-export="$summary_file" \
      "$ROOT_DIR/loadtest/${script_name}.js"
  else
    docker run --rm --network host \
      --security-opt label=disable \
      --user "$(id -u):$(id -g)" \
      -e "SCENARIO_DURATION=${SCENARIO_DURATION}" \
      -e "API_BASE_URL=${API_BASE_URL:-http://localhost:8080/api/v1}" \
      -e "STREAMING_BASE_URL=${STREAMING_BASE_URL:-http://localhost:3004}" \
      -e "WATCH_BASE_URL=${WATCH_BASE_URL:-http://localhost:3005}" \
      -e "MEDIA_BASE_URL=${MEDIA_BASE_URL:-http://localhost:8090}" \
      -e "LOGIN_RPS=${LOGIN_RPS:-20}" \
      -e "PLAYBACK_RPS=${PLAYBACK_RPS:-100}" \
      -e "SEGMENTS_RPS=${SEGMENTS_RPS:-120}" \
      -e "PROGRESS_RPS=${PROGRESS_RPS:-500}" \
      -v "$ROOT_DIR/loadtest:/scripts" \
      grafana/k6:latest run \
      --summary-export="/scripts/results/${script_name}.summary.json" \
      "/scripts/${script_name}.js"
  fi
}

case "$SCENARIO" in
  all)
    for name in login playback segments progress; do
      run_k6 "$name"
    done
    ;;
  login|playback|segments|progress)
    run_k6 "$SCENARIO"
    ;;
  *)
    echo "Usage: $0 [all|login|playback|segments|progress]" >&2
    exit 1
    ;;
esac

echo "[loadtest] Complete. Summaries written to $RESULTS_DIR"
