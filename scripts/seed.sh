#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
elif [[ -f .env.example ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.example
  set +a
fi

echo "[seed] Ensuring Docker Compose core infrastructure is healthy..."
docker compose --env-file "${ENV_FILE:-.env}" -f deploy/docker-compose.yml --profile core up -d --wait

echo "[seed] Running service database migrations..."
make migrate

if [[ ! -s "$ROOT_DIR/sample-media/big-buck-bunny.mp4" ]]; then
  echo "[seed] Generating local sample media fixtures..."
  "$ROOT_DIR/scripts/fetch-sample-media.sh" --synthetic
fi

echo "[seed] Running idempotent PostgreSQL + Redis + SeaweedFS S3 seed..."
node "$ROOT_DIR/scripts/seed.mjs"
