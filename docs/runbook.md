# StreamLite Operator Runbook

Operational reference for local, staging, and laptop demo operations.

---

## 1. Stack Profiles & Endpoints

| Profile | Command | Exposed Host Ports |
| --- | --- | --- |
| Core (`core`) | `make up` | Gateway `:8080`, Media Edge `:8090`, S3 `:8333`, Mailpit `:8025`, Redpanda `:19092`, Redis `:6379`, Postgres `5433..5438` |
| Observability (`obs`) | `make up-obs` | Grafana `:3000` (`admin`/`admin`), Prometheus `:9090`, Jaeger `:16686`, OTLP `:4317`/`:4318` |

---

## 2. Database Migrations

All 6 isolated PostgreSQL databases use forward-only SQL migrations via `node-pg-migrate`:

```bash
make migrate
```

Never edit a migration that has already been applied; generate a new timestamped SQL file inside `services/<name>/migrations/`.

---

## 3. Incident Playbooks (Prometheus Alerts)

### `TranscodeDeadJobsDetected` / `TranscodeQueueDepthHigh`
1. Inspect dead or stalled jobs in `transcoder_db`:
   ```sql
   SELECT id, video_id, status, attempts, max_attempts, error, lease_expires_at
   FROM jobs
   WHERE status IN ('queued', 'running', 'dead')
   ORDER BY updated_at DESC
   LIMIT 25;
   ```
2. Verify SeaweedFS object presence (`raw/{videoId}/...`) via `aws` / S3 SDK.
3. Requeue a transient failure manually after resolving root cause:
   ```sql
   UPDATE jobs
   SET status = 'queued', attempts = 0, locked_by = NULL, lease_expires_at = NULL, next_run_at = NOW()
   WHERE id = '<job-uuid>';
   ```

### `KafkaConsumerLagGrowing` / Outbox Backlog
1. Check `outbox_pending` rows in the producing DB (`upload_db`, `transcoder_db`, `watch_db`):
   ```sql
   SELECT COUNT(*) AS unsent, MIN(created_at) AS oldest_unsent FROM outbox WHERE sent_at IS NULL;
   ```
2. Check Redpanda broker health and active partitions:
   ```bash
   docker exec streamlite-redpanda rpk cluster health
   docker exec streamlite-redpanda rpk topic list
   ```
   *(If test runs hit the 128-partition container memory cap on `--memory 512M`, prune ephemeral `test.*` topics before running suites.)*

### `HighHttpErrorRate` (> 2% HTTP 5xx)
1. Open Grafana (`http://localhost:3000`) -> `StreamLite - Platform Overview` to pinpoint the failing service and route template.
2. Search traces in Jaeger (`http://localhost:16686`) by `service` + `error=true`, copy `traceId`, and grep service JSON stdout logs for `requestId` / `traceId`.

### `EventLoopLagP99High` (> 100 ms)
1. Check `StreamLite - Node.js Runtime & Event Loop Lag` in Grafana.
2. Verify Argon2 concurrency (`MAX_CONCURRENT_HASHES <= UV_THREADPOOL_SIZE`) in `auth-svc` and confirm recommendation similarity math executes inside `worker_threads` (`recommendation-svc`), not on the main Fastify thread.

---

## 4. Credential & Secret Rotation

- **`MEDIA_SECRET` (Signed HLS `secure_link` key):** Update `.env`, recreate `streamlite-media-edge` (`docker compose --env-file .env -f deploy/docker-compose.yml --profile core up -d --force-recreate media-edge`), and restart `streaming-svc`. Existing player manifests expire cleanly within `STREAMING_SIGNED_URL_TTL_SEC` (default 15 minutes).
- **Ed25519 JWT Signing Keys:** Rotate active `kid` in `auth-svc`; downstream microservices continue accepting prior tokens seamlessly until cached public keys age out of `/.well-known/jwks.json`.
