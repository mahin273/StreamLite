/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

    CREATE TABLE IF NOT EXISTS upload_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        video_id UUID NOT NULL,
        user_id UUID NOT NULL,
        bucket TEXT NOT NULL,
        object_key TEXT NOT NULL,
        s3_upload_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
        content_type TEXT NOT NULL,
        part_size INT NOT NULL CHECK (part_size >= 5242880),
        status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'uploading', 'completed', 'aborted', 'expired')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS outbox (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        topic VARCHAR(255) NOT NULL,
        key VARCHAR(255) NOT NULL,
        payload JSONB NOT NULL,
        trace_id VARCHAR(255),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS processed_events (
        consumer VARCHAR(255) NOT NULL,
        event_id UUID NOT NULL,
        processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (consumer, event_id)
    );

    CREATE INDEX IF NOT EXISTS idx_upload_sessions_user_status ON upload_sessions (user_id, status);
    CREATE INDEX IF NOT EXISTS idx_upload_sessions_user_created ON upload_sessions (user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_upload_sessions_expires ON upload_sessions (expires_at ASC) WHERE status IN ('initiated', 'uploading');
    CREATE INDEX IF NOT EXISTS idx_upload_sessions_video_id ON upload_sessions (video_id);
    CREATE INDEX IF NOT EXISTS idx_outbox_unsent ON outbox (id ASC) WHERE sent_at IS NULL;
  `);
};

/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS processed_events CASCADE;
    DROP TABLE IF EXISTS outbox CASCADE;
    DROP TABLE IF EXISTS upload_sessions CASCADE;
  `);
};
