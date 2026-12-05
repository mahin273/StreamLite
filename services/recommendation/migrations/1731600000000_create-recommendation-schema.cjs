/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

    CREATE TABLE IF NOT EXISTS interactions (
      profile_id UUID NOT NULL,
      title_id UUID NOT NULL,
      watch_score REAL NOT NULL DEFAULT 0,
      rating_score REAL NOT NULL DEFAULT 0,
      list_score REAL NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (profile_id, title_id)
    );

    CREATE INDEX IF NOT EXISTS idx_interactions_title_id
      ON interactions (title_id);
    CREATE INDEX IF NOT EXISTS idx_interactions_profile_recent
      ON interactions (profile_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS title_daily_stats (
      title_id UUID NOT NULL,
      day DATE NOT NULL,
      plays INT NOT NULL DEFAULT 0 CHECK (plays >= 0),
      completions INT NOT NULL DEFAULT 0 CHECK (completions >= 0),
      PRIMARY KEY (title_id, day)
    );

    CREATE INDEX IF NOT EXISTS idx_title_daily_stats_day
      ON title_daily_stats (day DESC);

    CREATE TABLE IF NOT EXISTS similar_titles (
      title_id UUID NOT NULL,
      similar_id UUID NOT NULL,
      score REAL NOT NULL,
      computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (title_id, similar_id)
    );

    CREATE INDEX IF NOT EXISTS idx_similar_titles_lookup
      ON similar_titles (title_id, score DESC);

    CREATE TABLE IF NOT EXISTS profile_recs (
      profile_id UUID NOT NULL,
      title_id UUID NOT NULL,
      score REAL NOT NULL,
      reason_title_id UUID,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (profile_id, title_id)
    );

    CREATE INDEX IF NOT EXISTS idx_profile_recs_ranked
      ON profile_recs (profile_id, score DESC);

    CREATE TABLE IF NOT EXISTS title_meta (
      title_id UUID PRIMARY KEY,
      genres TEXT[] NOT NULL DEFAULT '{}',
      age_rating INT NOT NULL DEFAULT 18 CHECK (age_rating >= 0 AND age_rating <= 18),
      status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
      published_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_title_meta_published
      ON title_meta (status, age_rating);
    CREATE INDEX IF NOT EXISTS idx_title_meta_genres_gin
      ON title_meta USING GIN (genres);

    CREATE TABLE IF NOT EXISTS profile_owners (
      profile_id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_reco_profile_owners_user_id
      ON profile_owners (user_id);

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
    DROP TABLE IF EXISTS profile_owners CASCADE;
    DROP TABLE IF EXISTS title_meta CASCADE;
    DROP TABLE IF EXISTS profile_recs CASCADE;
    DROP TABLE IF EXISTS similar_titles CASCADE;
    DROP TABLE IF EXISTS title_daily_stats CASCADE;
    DROP TABLE IF EXISTS interactions CASCADE;
  `);
};
