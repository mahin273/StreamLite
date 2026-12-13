# ADR 0005: PostgreSQL Lease Job Queue over In-Consumer FFmpeg Execution

## Context
Adaptive multi-rung FFmpeg transcoding takes tens of seconds to minutes. Running FFmpeg directly inside a `kafkajs` `eachMessage` handler exceeds `max.poll.interval.ms`, causing Kafka rebalance storms and duplicate concurrent encodes.

## Decision
- `VideoUploadedConsumer` immediately inserts a `queued` job row into `transcoder_db.jobs` (`ON CONFLICT (video_id) DO NOTHING`) and commits the Kafka offset.
- `TranscoderWorker` polls jobs via PostgreSQL `FOR UPDATE SKIP LOCKED`, acquires a time-bounded lease (`NOW() + make_interval(...)`), renews heartbeats in background, and fences every state transition (`WHERE id = $1 AND locked_by = $2 AND status = 'running'`).
- Segment outputs upload under a 16-slot semaphore with `master.m3u8` uploaded strictly last as the atomic publish fence.

## Consequences
- Crashed workers release orphaned jobs naturally on PostgreSQL server lease expiration, allowing peer workers to resume with zero zombie overwrites and zero incomplete playlists.
