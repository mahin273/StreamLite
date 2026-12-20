# StreamLite Performance Benchmark Report (`k6`)

Measured locally with `grafana/k6:latest` (`--network host`, SELinux-safe mount `--security-opt label=disable`) against live running NestJS/Fastify services + Docker Compose `--profile core` (PostgreSQL, Redis 7, Redpanda, SeaweedFS S3, Nginx `media-edge`, Traefik v3).

## Test Environment

- **CPU:** Intel(R) Core(TM) i5-10300H @ 2.50 GHz (8 logical CPUs)
- **Memory:** 15 GiB RAM (Fedora Linux)
- **Node Runtime Config:** `UV_THREADPOOL_SIZE=16`, Argon2id (`memoryCost: 65536`, `timeCost: 3`, `parallelism: 2`), `RATE_LIMIT_LOGIN_POINTS=5000`, `MAX_CONCURRENT_STREAMS=100`
- **Window:** `15s` per scenario (`constant-arrival-rate` open-model executor via `scripts/run-loadtest.sh`)

## Target vs. Measured Summary

| Scenario | Script | Target Path | Design Target | Measured Rate | Checks Passed | Error Rate | Measured `p(95)` / Hit Rate | Status |
|---|---|---|---|---|---|---|---|---|
| **Auth Login (Argon2id)** | `loadtest/login.js` | Traefik `:8080/api/v1/auth/login` | `p95 < 400 ms` @ `20 rps` | `19.95 req/s` (`300` reqs) | `600 / 600` | `0.00%` | **`p95 = 120.72 ms`** (`avg = 96.33 ms`, `med = 92.20 ms`, `p90 = 108.10 ms`) | PASS |
| **Playback Authorize + Release** | `loadtest/playback.js` | `streaming-svc :3004/playback` | `p95 < 150 ms` @ `100 rps` | `97.28 iter/s` (`195.53 req/s`, `3015` reqs) | `4505 / 4505` | `0.00%` | **`POST p95 = 5.26 ms`** (`avg = 3.94 ms`, `med = 3.36 ms`, `p90 = 4.55 ms`) | PASS |
| **Edge HLS Segments (Cached)** | `loadtest/segments.js` | Nginx `:8090/media/...` | `>= 95%` cache hit, `p95 < 50 ms` | `120.41 req/s` (`1820` reqs, `755 MB` @ `50 MB/s`) | `3603 / 3603` | `0.00%` | **`100.00%` (`1801/1801` `X-Cache: HIT`)**, **`p95 = 1.03 ms`** (`avg = 486.19 us`, `med = 395.92 us`) | PASS |
| **Progress Write-Behind** | `loadtest/progress.js` | `watch-history :3005/progress` | `p95 < 30 ms` @ `500 rps` | `486.71 req/s` (`7516` reqs) | `15007 / 15007` | `0.00%` | **`p(95) = 1.16 ms`** (`avg = 942.45 us`, `med = 688.42 us`, `p90 = 1.02 ms`) | PASS |

## Bottlenecks & Tuning Notes Observed During Testing

1. **Traefik Global Rate Limit (`average: 100`, `burst: 200` in `deploy/traefik/dynamic.yml`):**
   - Routing `POST /playback` + `DELETE /playback/:id` (`200 total HTTP req/s` at `100 iters/s`) or `PUT /progress` (`500 req/s`) through Traefik triggered HTTP `429 Too Many Requests` (`96.42%` failed in an unthrottled gateway pass), confirming gateway flood protection works as configured. Directing `playback.js` and `progress.js` to internal service ports (`:3004`, `:3005`) isolates application gRPC + Redis latency (`5.26 ms` / `1.16 ms` p95) cleanly.
2. **`K6_*` Environment Variable Override Gotcha:**
   - Naming the duration override `K6_DURATION` caused `k6` to log `"env" level configuration overrode scenarios configuration entirely` and fall back from `constant-arrival-rate` to `1 looping VU`. Renaming it to `SCENARIO_DURATION` preserved open arrival-rate scheduling cleanly across all 4 scripts.
3. **Host Threadpool Sizing for Argon2id (`login.js`):**
   - With `UV_THREADPOOL_SIZE=16`, Argon2id (`64 MiB` memory cost) sustained `20 rps` through Traefik with `p(95) = 120.72 ms` (`< 31%` of the `400 ms` SLO budget) and `0` dropped connections.

## Reproducing Locally

```bash
# Ensure core stack + seeded data exist
make seed

# Start services (e.g., auth, catalog, streaming, watch-history) then run:
make load
# Or run an individual scenario cleanly:
./scripts/run-loadtest.sh segments
```
