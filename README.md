# StreamLite

[![Node.js](https://img.shields.io/badge/Node.js-22%20LTS-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![NestJS](https://img.shields.io/badge/NestJS-10%20%28Fastify%29-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![gRPC](https://img.shields.io/badge/gRPC-Protobuf%20v3-244c5a?logo=grpc&logoColor=white)](https://grpc.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%20x6%20Isolated-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redpanda](https://img.shields.io/badge/Redpanda-Kafka%20API-FF3621?logo=redpanda&logoColor=white)](https://redpanda.com/)
[![Redis](https://img.shields.io/badge/Redis-7%20Alpine-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose%20v2-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A production-grade, Netflix-style video streaming platform engineered as distributed microservices in **TypeScript**, **NestJS (Fastify)**, and **Docker**. StreamLite provides an end-to-end media pipeline—from direct-to-storage resumable multipart ingestion, asynchronous FFmpeg adaptive bitrate transcoding, and expiring signed playback, to write-behind watch history and event-driven recommendations.

Designed from first principles to run completely locally on zero-cost, containerized infrastructure with strict reliability, security, and observability baselines.

---

## Table of Contents

- [Product Tour](#product-tour)
- [System Architecture](#system-architecture)
- [Key Features & Capabilities](#key-features--capabilities)
- [Core Engineering Decisions](#core-engineering-decisions)
- [Repository Layout](#repository-layout)
- [Infrastructure & Port Reference](#infrastructure--port-reference)
- [Getting Started](#getting-started)
- [Development Workflows](#development-workflows)
- [Security & Reliability Guarantees](#security--reliability-guarantees)
- [License](#license)

---

## Product Tour

### Public Landing & Household Profiles

| Apple TV+ × Netflix Hero Stage | Dark Glass Bento Grid | Household Profile Picker (`18+` / `Kids`) |
| :---: | :---: | :---: |
| ![Landing Hero](docs/screenshots/landing-hero.png) | ![Landing Bento Grid](docs/screenshots/landing-bento.png) | ![Profile Gallery](docs/screenshots/profiles.png) |

### Signed-In Catalog & Discovery

| Full-Bleed Hero & Continue Watching (`16:9`) | Top 10 Trending Now (`2:3` Posters) | Series Detail & Episode Guide |
| :---: | :---: | :---: |
| ![Home Hero Billboard](docs/screenshots/home-hero.png) | ![Top 10 Trending Now](docs/screenshots/home-top10.png) | ![Title Detail & Episodes](docs/screenshots/title-detail.png) |

### Signed Adaptive HLS Playback (`hls.js` + Nginx `secure_link`)

![Adaptive HLS Video Player](docs/screenshots/watch-player.png)
*Expiring Nginx `secure_link` stream (`master.m3u8` -> `720p` / `480p`), ABR quality switcher, Redis concurrent stream slot heartbeat (`15s`), and seamless Next Episode handoff.*

---

## System Architecture

StreamLite follows a **Database-per-Service** architecture. Edge ingress and media delivery are decoupled from application logic: public client traffic enters through the Traefik API Gateway, video segments are served directly by an Nginx caching proxy with cryptographic signature verification, and binary video uploads stream directly to S3-compatible object storage (SeaweedFS) via presigned URLs.

```mermaid
flowchart TD
    Browser["Client / Browser (React + hls.js)"]

    subgraph Ingress ["Edge & Ingress Layer"]
        Gateway["API Gateway (Traefik v3) :8080"]
        MediaEdge["Media Edge (Nginx secure_link + Cache) :8090"]
    end

    subgraph Storage ["Object Storage (SeaweedFS S3 :8333)"]
        RawBucket["raw bucket (Presigned Multipart Uploads)"]
        MediaBucket["media bucket (HLS Segments & Manifests)"]
        ImagesBucket["images bucket (Posters & Thumbnails)"]
    end

    subgraph Services ["Application Microservices (NestJS + Fastify)"]
        AuthSvc["auth-svc"]
        CatalogSvc["catalog-svc"]
        UploadSvc["upload-svc"]
        StreamingSvc["streaming-svc"]
        WatchSvc["watch-history-svc"]
        RecoSvc["recommendation-svc"]
    end

    subgraph Databases ["Data Layer (Physical Database-per-Service)"]
        AuthDB[("postgres-auth (auth_db) :5438")]
        CatalogDB[("postgres-catalog (catalog_db) :5433")]
        UploadDB[("postgres-upload (upload_db) :5434")]
        WatchDB[("postgres-watch (watch_db) :5436")]
        RecoDB[("postgres-reco (reco_db) :5437")]
        AppRedis[("Redis 7 (Streams, Buffer, Trending) :6379")]
    end

    subgraph AsyncAndWorkers ["Asynchronous Transcoding & Messaging"]
        Redpanda["Redpanda Event Broker (Kafka API) :19092"]
        TranscoderWorkers["Transcoder Workers xN (FFmpeg / ffprobe)"]
        TranscoderDB[("postgres-transcoder (transcoder_db) :5435")]
    end

    %% Client Ingress
    Browser -->|REST/JSON :8080| Gateway
    Browser -->|Expiring Signed HLS :8090| MediaEdge
    Browser -->|Presigned Multipart PUT :8333| RawBucket

    %% Gateway Routing
    Gateway --> AuthSvc
    Gateway --> CatalogSvc
    Gateway --> UploadSvc
    Gateway --> StreamingSvc
    Gateway --> WatchSvc
    Gateway --> RecoSvc

    %% Media Edge Proxy
    MediaEdge -->|Validated Proxy Pass| MediaBucket
    MediaEdge -->|Proxy Pass| ImagesBucket

    %% Service Data Ownership
    AuthSvc --> AuthDB
    CatalogSvc --> CatalogDB
    UploadSvc --> UploadDB
    StreamingSvc --> AppRedis
    WatchSvc --> WatchDB
    WatchSvc --> AppRedis
    RecoSvc --> RecoDB
    RecoSvc --> AppRedis

    %% Internal Synchronous Communication (gRPC)
    StreamingSvc -.->|gRPC| CatalogSvc
    StreamingSvc -.->|gRPC| WatchSvc
    UploadSvc -.->|gRPC| CatalogSvc
    WatchSvc -.->|gRPC| CatalogSvc

    %% Transcoder Pipeline
    TranscoderWorkers --> TranscoderDB
    TranscoderWorkers -->|Read Source| RawBucket
    TranscoderWorkers -->|Write HLS fMP4| MediaBucket
    TranscoderWorkers -->|Write Thumbnails| ImagesBucket

    %% Event Bus & Outbox
    AuthSvc ==Outbox / Events==> Redpanda
    CatalogSvc ==Outbox / Events==> Redpanda
    UploadSvc ==Outbox / Events==> Redpanda
    WatchSvc ==Outbox / Events==> Redpanda
    TranscoderWorkers ==Outbox / Events==> Redpanda
    Redpanda ==Events==> CatalogSvc
    Redpanda ==Events==> WatchSvc
    Redpanda ==Events==> RecoSvc
    Redpanda ==Events==> TranscoderWorkers
```

---

## Key Features & Capabilities

### Identity, Sessions & Access Control (`auth-svc`)

- **Password Security:** Memory-hard Argon2id password hashing with explicit concurrency semaphores to protect libuv threadpool performance.
- **Two-Tier EdDSA JWTs:**
  - _Account-scoped JWTs:_ Issued upon authentication for user profile, billing, and session management.
  - _Profile-scoped JWTs:_ Injects active `profileId` and parental `ageLimit` claims, mandatory for media playback and recommendations.
- **Decentralized Verification:** Services verify JWTs locally using an automated JSON Web Key Set (JWKS) cache without calling `auth-svc` on every request.
- **Rotating Refresh Tokens:** Sliding-window refresh cookies stored as SHA-256 binary hashes (`bytea`). Includes automatic token-family reuse detection (stealing an old token immediately revokes the entire family).
- **Hardened User Model:** Multi-profile isolation (up to 5 profiles per account, kids flag), case-insensitive email uniqueness via PostgreSQL `citext`, and anti-enumeration generic responses.

### Media Ingestion & Direct-to-Storage Upload (`upload-svc`)

- **Direct S3 Presigning:** High-throughput browser-to-storage uploads via presigned multipart S3 URLs. Server memory and event loop are never blocked by heavy video streams.
- **Resumable Transfers:** S3 `ListParts` verification enables pausing and resuming uploads across browser reloads.
- **Integrity Validation:** Client-side ETag header exposure for multipart chunk verification; asynchronous media format and codec validation via `ffprobe`.

### Adaptive Transcoding Pipeline (`transcoder`)

- **Adaptive Bitrate (ABR) Ladder:** Automatically transcodes video into 480p, 720p, and 1080p fragmented MP4 (fMP4) HLS streams with standard 6-second segment durations and an atomic master playlist (`master.m3u8`).
- **PostgreSQL Lease-Based Job Queue:** Avoids Kafka consumer group timeouts during long transcode operations by utilizing PostgreSQL `FOR UPDATE SKIP LOCKED` with timed worker leases and crash recovery.
- **Asset Generation:** Extracts seek-preview sprite sheets and poster frames during video processing.

### Edge Delivery & Streaming (`streaming-svc` + `media-edge`)

- **Expiring Signed URLs:** Nginx `secure_link` validates MD5 client IP and expiration tokens before proxying media segments. Public, unsigned video URLs do not exist.
- **Distributed Cache:** Shared local disk segment caching on the Nginx media edge reduces S3 storage I/O under concurrent viewership.
- **Concurrent Stream Management:** Redis-backed heartbeat sessions enforce a limit of 2 concurrent streams per account.

### Library & Watch Progress (`watch-history-svc`)

- **Write-Behind Caching:** High-frequency playback heartbeats buffer directly to Redis and asynchronously flush in timed batches to PostgreSQL, preventing database write exhaustion.
- **Continue Watching:** Automatically calculates resume offsets, detects completion thresholds, and determines next-episode transitions for episodic series.
- **Personal Watchlists:** Manages profile-specific favorites ("My List") and ratings (thumbs up/down).

### Recommendation Engine (`recommendation-svc`)

- **Event-Driven Aggregation:** Consumes watch events from Redpanda to generate time-decayed trending scores and "Top 10" rankings.
- **Non-Blocking Similarity Computations:** Offloads sparse item-item cosine similarity calculations to dedicated Node.js `worker_threads`, keeping the main event loop completely responsive.
- **Personalized Rails:** Tailored home screen rows incorporating user history, genre affinities, and cold-start fallbacks.

---

## Core Engineering Decisions

| Requirement            | Architectural Choice            | Justification                                                                                                                                                                                                                                                     |
| :--------------------- | :------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data Isolation**     | Physical Database-per-Service   | Each microservice owns an independent PostgreSQL container on its own port. Cross-database queries and joins are physically impossible, ensuring true microservice boundary enforcement.                                                                          |
| **Data Access Layer**  | Kysely + `node-pg-migrate`      | Replaces heavy ORMs (Prisma, TypeORM). Migrations are written in plain, forward-only SQL. Types are derived directly from the live PostgreSQL database via `kysely-codegen`, delivering complete compile-time type safety with zero runtime abstraction overhead. |
| **Internal Transport** | gRPC + Protobuf over HTTP/2     | Replaces internal REST/JSON with compact binary serialization (7–10x faster, up to 80% smaller payloads) and multiplexed connections across microservices.                                                                                                        |
| **Event Reliability**  | Transactional Outbox + Redpanda | Prevents dual-write data inconsistencies. Domain state mutations and outbox records commit within the same local database transaction. Dedicated relay workers poll using `FOR UPDATE SKIP LOCKED`, and consumers enforce idempotency via `processed_events`.     |
| **Object Storage**     | SeaweedFS (Local S3 API)        | Provides full AWS S3 API compatibility at $0 cost on local disk. Dual S3 clients handle internal container networking (`http://s3:8333`) and host browser presigning (`http://localhost:8333`).                                                                   |
| **Structured Logging** | Pino + `AsyncLocalStorage`      | Zero-overhead JSON logging. Request IDs and W3C traceparents automatically propagate across async boundaries without passing context objects through function signatures.                                                                                         |
| **Error Handling**     | RFC 7807 Problem Details        | Standardized error payload contract (`application/problem+json`) enforced monorepo-wide through shared HTTP exception filters.                                                                                                                                    |

---

## Repository Layout

StreamLite is organized as an npm monorepo with strict TypeScript project references:

```text
StreamLite/
├── packages/                         # Reusable core libraries (internal workspaces)
│   ├── authn/                        # Remote JWKS verification, @Roles & @RequireProfile guards
│   ├── blob/                         # Dual-client S3 storage abstraction (SeaweedFS)
│   ├── contracts/                    # Zod schemas, DTOs, pagination, enums, problem details
│   ├── events/                       # KafkaJS wrapper, envelope serialization & DLQ routing
│   ├── http/                         # RFC 7807 problem details exception filters & decorators
│   ├── logger/                       # Pino logging with AsyncLocalStorage & PII redaction
│   ├── otel/                         # OpenTelemetry tracing, prom-client RED & domain /metrics
│   ├── outbox/                       # Transactional outbox relay & idempotent consumer
│   └── proto-gen/                    # Buf-generated TypeScript types & gRPC service interfaces
│
├── services/                         # Microservices (NestJS + Fastify)
│   ├── auth/                         # Identity, sessions, JWKS, profiles, lockout & token rotation
│   ├── catalog/                      # Titles, seasons, episodes, full-text search & gRPC server
│   ├── upload/                       # Resumable S3 multipart upload lifecycle & quotas
│   ├── transcoder/                   # FFmpeg ABR HLS worker, S3 semaphore & lease job queue
│   ├── streaming/                    # Playback authorization, Redis Lua slots & signed URLs
│   ├── watch-history/                # Watch progress, Redis write-behind, Continue Watching & library
│   └── recommendation/               # Time-decayed trending & worker_threads cosine similarity
│
├── e2e/                              # Cross-service E2E journey & chaos verification suite
├── web/                              # Client application (React + Vite + hls.js streaming UI)
├── docs/                             # Runbook, Architecture Decision Records (ADRs), and screenshots
├── scripts/                          # Automation runners (e2e.sh)
├── proto/                            # Protocol Buffer contract definitions & buf.yaml
├── deploy/                           # Docker Compose + Traefik, Nginx, OTel, Prometheus, Grafana
├── Makefile                          # Unified developer & operator command automation
├── tsconfig.base.json                # Strict TypeScript root compiler configuration
└── package.json                      # Workspaces configuration and root scripts
```

---

## Infrastructure & Port Reference

All infrastructure runs via `deploy/docker-compose.yml` across two isolated Docker bridge networks (`streamlite-edge` and `streamlite-backend`).

| Service                  | Container Name                   | Host Port | Internal Port | Profile | Purpose                                                    |
| :----------------------- | :------------------------------- | :-------- | :------------ | :------ | :--------------------------------------------------------- |
| **API Gateway**          | `streamlite-gateway`             | `8080`    | `8080`        | `core`  | Traefik v3 edge routing, CORS, CSP, rate limit & body cap  |
| **Media Edge**           | `streamlite-media-edge`          | `8090`    | `8090`        | `core`  | Nginx reverse proxy with `secure_link` & segment cache     |
| **S3 Storage**           | `streamlite-s3`                  | `8333`    | `8333`        | `core`  | SeaweedFS S3 storage API (`raw`, `media`, `images`)        |
| **Kafka Broker**         | `streamlite-redpanda`            | `19092`   | `9092`        | `core`  | Redpanda event broker (Kafka API v2 compatible)            |
| **Redis**                | `streamlite-redis`               | `6379`    | `6379`        | `core`  | Stream limits, write-behind buffer & trending feeds        |
| **Mailpit Web**          | `streamlite-mailpit`             | `8025`    | `8025`        | `core`  | Local SMTP inbox interface for verification emails         |
| **Postgres Databases**   | `streamlite-postgres-*`          | `5433–5438`| `5432`       | `core`  | Isolated DBs (`catalog`, `upload`, `transcoder`, `watch`, `reco`, `auth`) |
| **Grafana**              | `streamlite-grafana`             | `3000`    | `3000`        | `obs`   | 6 provisioned dashboards & Prometheus/Jaeger datasources   |
| **Prometheus**           | `streamlite-prometheus`          | `9090`    | `9090`        | `obs`   | RED/runtime metrics scraper & 5 SLO alert rules            |
| **Jaeger UI**            | `streamlite-jaeger`              | `16686`   | `16686`       | `obs`   | Distributed trace search & cross-service waterfalls        |
| **OTel Collector**       | `streamlite-otel-collector`      | `4317/4318`| `4317/4318`  | `obs`   | OTLP gRPC/HTTP ingestion to Jaeger & Prometheus            |

---

## Getting Started

### Prerequisites

- **Node.js**: `v22.x LTS` or higher
- **npm**: `v10.x` or higher
- **Docker**: Docker Engine `v24+` and Docker Compose `v2+`
- **Make**: Standard build automation utility

### Installation & Initialization

1. **Clone the repository:**

   ```bash
   git clone https://github.com/mahin273/StreamLite.git
   cd StreamLite
   ```

2. **Install monorepo dependencies:**

   ```bash
   npm install
   ```

3. **Start the local infrastructure:**

   ```bash
   make up
   ```

   _This starts all 6 PostgreSQL instances, Redis 7, Redpanda, SeaweedFS, and Mailpit with container health checks._

4. **Verify container health:**

   ```bash
   make ps
   ```

   All containers should display status `Up (healthy)`.

5. **Run database migrations:**

   ```bash
   npm run migrate:up --workspace=@streamlite/auth-service
   ```

6. **Execute automated test suites:**
   ```bash
   make test
   ```

---

## Development Workflows

### Common Make Commands

```bash
make up         # Boot core infrastructure containers (--profile core)
make up-obs     # Boot core + OTel Collector, Jaeger, Prometheus & Grafana (--profile obs)
make down       # Stop core containers cleanly
make down-v     # Stop core & obs containers and purge local volumes
make migrate    # Apply pending forward-only SQL migrations across all 6 DBs
make build      # Build all TypeScript workspaces and Vite web bundle
make test       # Run workspace unit and integration test suites
make e2e        # Run cross-service E2E journey & fault-injection chaos tests
make lint       # Run ESLint across all workspaces
make typecheck  # Run strict composite TypeScript checking across all references
make clean      # Clean compilation artifacts and build caches
```

### TypeScript Compilation & Type Generation

- **Build all workspaces:**
  ```bash
  npm run build
  ```
- **Compile Protocol Buffers:**
  ```bash
  npm run proto:generate
  ```
- **Generate Kysely Database Types from Live Schema:**
  ```bash
  npm run codegen:kysely --workspace=@streamlite/auth-service
  ```

---

## Security & Reliability Guarantees

- **Zero Unparameterized Queries:** All SQL is executed strictly via Kysely's type-safe parameterized builder. SQL injection via raw string interpolation is prohibited.
- **At-Least-Once Delivery & Exactly-Once Processing:** The Transactional Outbox pattern guarantees no event is lost between database commits and broker publishing. Idempotent consumers verify incoming message IDs against an atomic `processed_events` table within the domain transaction.
- **Constant-Time Verification:** Argon2id password verification and cryptographic token lookups execute in constant time to prevent timing attacks.
- **Safe Integer Serialization:** PostgreSQL `int8` (OID 20) values are converted by a configured type parser to native JavaScript numbers, preventing integer parsing bugs while remaining within safe numeric bounds ($< 2^{53} - 1$).
- **Fail-Fast Configuration:** Every package and service validates its environment configuration at boot time using strict Zod schemas. Missing or malformed variables terminate the process immediately.

### Security Threat Checklist & Mitigations

- **Credential Stuffing & Brute Force:** Pre-flight Redis sliding-window rate limiting (HTTP `429`) + per-account PostgreSQL exponential lockout (`locked_until`) checked *before* bounded Argon2id hashing.
- **Refresh Token Theft:** Rotating `SHA-256` token hashes (`bytea`) with immediate entire `family_id` revocation upon stale token reuse; cookies restricted to `HttpOnly; SameSite=Strict; Path=/api/v1/auth`.
- **XSS Token Theft:** Access JWTs held strictly in browser JS memory (`AuthClient`); gateway `Content-Security-Policy` locks `frame-ancestors 'none'` and restricts `script-src`/`connect-src`.
- **IDOR & Parental Bypass:** Every ownership/profile query enforces `WHERE ... AND user_id = $2`; profile age limits are cryptographically signed (`pid`, `age`) and fail closed (`age ?? 0`) with `Cache-Control: private` on age-filtered catalog responses.
- **Malicious Uploads & Signed Link Sharing:** Browsers upload directly to SeaweedFS via presigned URLs under strict `1 MiB` gateway caps; `ffprobe` + array-arg `execFile` validate media without shells; `media-edge` enforces expiring IP-independent HMAC/MD5 `secure_link` URLs (`403`/`410`).
- **Stream-Limit Concurrency Bypass:** Single Redis Lua script atomically prunes expired slots, asserts `ZCARD < max`, and registers active playback sessions.

### Documentation & Architecture Decisions

- [Operator Runbook](./docs/runbook.md) — Startup profiles, migrations, Prometheus alert response playbooks, and key rotation
- Architecture Decision Records ([ADRs](./docs/adr/)): [DB-per-service & Kysely](./docs/adr/0001-database-per-service-and-kysely.md), [Outbox & Redpanda](./docs/adr/0002-transactional-outbox-redpanda.md), [Presigned S3 & Media Edge](./docs/adr/0003-direct-s3-presigned-and-media-edge.md), [Two-Tier JWTs](./docs/adr/0004-two-tier-jwt-and-refresh-families.md), and [Postgres Lease Job Queue](./docs/adr/0005-postgres-leases-over-kafka-worker.md)

---

## License

This project is licensed under the terms of the [MIT License](LICENSE).
