# ADR 0003: Direct-to-S3 Presigned Uploads & Nginx `media-edge` Segment Cache

## Context
Streaming multi-gigabyte raw video uploads or adaptive HLS `.m4s` segments through NestJS/Fastify ties up Node memory, saturates Traefik `buffering` limits, and hurts time-to-first-frame performance.

## Decision
- Enforce a `1 MiB` gateway payload cap in Traefik and issue presigned S3 multipart URLs from `upload-svc` using dual AWS SDK v3 clients (`s3Internal` `http://s3:8333` for backend I/O, `s3Public` `http://localhost:8333` so SigV4 `Host` headers match host browsers).
- Deliver encoded HLS manifests and segments through Nginx `media-edge` (`:8090`) protected by expiring MD5 `secure_link` URLs and cached on local volume by canonical `"media:$vid/$rest"` cache keys (stripping upstream `Origin` / `Vary` headers from S3).

## Consequences
- Video bytes never transit API microservices or the API gateway.
- Repeat segment reads serve directly from Nginx disk cache with shared multi-viewer hit rates even under per-user expiring tokens.
