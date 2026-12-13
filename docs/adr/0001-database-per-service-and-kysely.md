# ADR 0001: Physical Database-per-Service & Kysely over Heavy ORMs

## Context
StreamLite models 6 bounded domains (`auth`, `catalog`, `upload`, `transcoder`, `watch-history`, `recommendation`) that require atomic transactions, cursor pagination, and row-level locking primitives (`FOR UPDATE SKIP LOCKED` for outbox relays and job queues).

## Decision
- Isolate each microservice inside its own physical PostgreSQL database container (`5433..5438`).
- Use **Kysely** over `pg` with plain forward-only SQL migrations (`node-pg-migrate`) and live-schema TypeScript type generation (`kysely-codegen`) instead of heavyweight runtime ORMs (Prisma, TypeORM).

## Consequences
- Cross-service joins are physically impossible, enforcing domain encapsulation and independent schema evolution.
- Concurrent primitives (`FOR UPDATE SKIP LOCKED`, partial unique indexes, `ON CONFLICT DO UPDATE` fencing) execute with zero ORM abstraction overhead.
