#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

echo "[e2e] Checking Docker Compose core infrastructure..."
docker compose --env-file .env -f deploy/docker-compose.yml --profile core up -d --wait

echo "[e2e] Running database migrations across service databases..."
DATABASE_URL="${AUTH_DB_URL:-postgres://auth:10273@localhost:5438/auth_db}" npm run migrate:up --workspace=@streamlite/auth-service
DATABASE_URL="${CATALOG_DB_URL:-postgres://catalog:10273@localhost:5433/catalog_db}" npm run migrate:up --workspace=@streamlite/catalog-service
DATABASE_URL="${UPLOAD_DB_URL:-postgres://upload:10273@localhost:5434/upload_db}" npm run migrate:up --workspace=@streamlite/upload-service
DATABASE_URL="${TRANSCODER_DB_URL:-postgres://transcoder:10273@localhost:5439/transcoder_db}" npm run migrate:up --workspace=@streamlite/transcoder-service
DATABASE_URL="${WATCH_DB_URL:-postgres://watch:10273@localhost:5436/watch_db}" npm run migrate:up --workspace=@streamlite/watch-history-service
DATABASE_URL="${RECO_DB_URL:-postgres://reco:10273@localhost:5437/reco_db}" npm run migrate:up --workspace=@streamlite/recommendation-service

echo "[e2e] Building workspace packages and running cross-service E2E + Chaos suite..."
# Override internal Docker DNS endpoints so host-bound E2E services reach Compose ports cleanly.
export S3_ENDPOINT="http://localhost:${S3_PORT:-8333}"
export S3_INTERNAL_ENDPOINT="http://localhost:${S3_PORT:-8333}"
export S3_PUBLIC_ENDPOINT="http://localhost:${S3_PORT:-8333}"
export REDIS_URL="redis://localhost:${REDIS_PORT:-6379}"
export KAFKA_BROKERS="localhost:${REDPANDA_EXTERNAL_PORT:-19092}"

npm run build
npm run e2e
