/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

    CREATE TABLE IF NOT EXISTS watch_progress (
      profile_id UUID NOT NULL,
      video_id UUID NOT NULL,
      title_id UUID NOT NULL,
      position_sec INT NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
      duration_sec INT NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      last_watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (profile_id, video_id)
    );

    CREATE INDEX IF NOT EXISTS idx_watch_progress_profile_recent
      ON watch_progress (profile_id, last_watched_at DESC);

    CREATE TABLE IF NOT EXISTS my_list (
      profile_id UUID NOT NULL,
      title_id UUID NOT NULL,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (profile_id, title_id)
    );

    CREATE INDEX IF NOT EXISTS idx_my_list_profile_added
      ON my_list (profile_id, added_at DESC);

    CREATE TABLE IF NOT EXISTS ratings (
      profile_id UUID NOT NULL,
      title_id UUID NOT NULL,
      value SMALLINT NOT NULL CHECK (value IN (-1, 1)),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (profile_id, title_id)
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

    CREATE INDEX IF NOT EXISTS idx_outbox_unsent ON outbox (id ASC) WHERE sent_at IS NULL;

    CREATE TABLE IF NOT EXISTS processed_events (
      consumer VARCHAR(255) NOT NULL,
      event_id UUID NOT NULL,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (consumer, event_id)
    );
  `);
};

/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS processed_events CASCADE;
    DROP TABLE IF EXISTS outbox CASCADE;
    DROP TABLE IF EXISTS ratings CASCADE;
    DROP TABLE IF EXISTS my_list CASCADE;
    DROP TABLE IF EXISTS watch_progress CASCADE;
  `);
};
