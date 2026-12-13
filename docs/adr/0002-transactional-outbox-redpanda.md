# ADR 0002: Transactional Outbox & Redpanda Idempotent Consumers

## Context
Updating local PostgreSQL state and publishing directly to a Kafka broker in the same HTTP handler suffers from the dual-write hazard: a crash or broker timeout after DB commit drops domain events permanently.

## Decision
- Persist outbox records into the service's local `outbox` table inside the exact same ACID transaction as the domain mutation.
- Drain unsent rows via a polling `OutboxRelay` using `FOR UPDATE SKIP LOCKED` into **Redpanda** (Kafka API compatible).
- Wrap every downstream event handler in `IdempotentConsumer.execute(...)` (`INSERT INTO processed_events ... ON CONFLICT DO NOTHING` inside the handler transaction).

## Consequences
- Zero lost domain events across broker outages (`2 min` Redpanda downtime recovery).
- At-least-once broker delivery becomes effectively-once state transitions downstream.
