/**
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

    CREATE TABLE IF NOT EXISTS titles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        type TEXT NOT NULL CHECK (type IN ('movie', 'series')),
        name TEXT NOT NULL,
        slug TEXT UNIQUE NOT NULL,
        synopsis TEXT NOT NULL DEFAULT '',
        release_year INT NOT NULL,
        age_rating INT NOT NULL DEFAULT 18 CHECK (age_rating >= 0 AND age_rating <= 18),
        genres TEXT[] NOT NULL DEFAULT '{}',
        cast_names TEXT[] NOT NULL DEFAULT '{}',
        poster_key TEXT,
        backdrop_key TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
        featured BOOLEAN NOT NULL DEFAULT FALSE,
        created_by UUID NOT NULL,
        published_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        search TSVECTOR GENERATED ALWAYS AS (
            setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
            setweight(to_tsvector('english', coalesce(synopsis, '')), 'B')
        ) STORED
    );

    CREATE TABLE IF NOT EXISTS seasons (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        title_id UUID NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
        number INT NOT NULL CHECK (number > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (title_id, number)
    );

    CREATE TABLE IF NOT EXISTS videos (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        title_id UUID NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
        season_id UUID REFERENCES seasons(id) ON DELETE SET NULL,
        episode_number INT CHECK (episode_number IS NULL OR episode_number > 0),
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'uploaded', 'processing', 'ready', 'failed')),
        duration_sec INT NOT NULL DEFAULT 0,
        renditions JSONB,
        master_playlist_key TEXT,
        poster_key TEXT,
        sprite_key TEXT,
        failure_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS subtitle_tracks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        lang TEXT NOT NULL,
        label TEXT NOT NULL,
        object_key TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (video_id, lang)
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

    CREATE INDEX IF NOT EXISTS idx_titles_search_gin ON titles USING GIN (search);
    CREATE INDEX IF NOT EXISTS idx_titles_name_trgm ON titles USING GIN (name gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS idx_titles_genres_gin ON titles USING GIN (genres);
    CREATE INDEX IF NOT EXISTS idx_titles_browse ON titles (status, age_rating, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_seasons_title_id ON seasons (title_id, number ASC);
    CREATE INDEX IF NOT EXISTS idx_videos_title_id ON videos (title_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_season_episode
        ON videos (season_id, episode_number)
        WHERE season_id IS NOT NULL AND episode_number IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_subtitle_tracks_video_id ON subtitle_tracks (video_id);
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
    DROP TABLE IF EXISTS subtitle_tracks CASCADE;
    DROP TABLE IF EXISTS videos CASCADE;
    DROP TABLE IF EXISTS seasons CASCADE;
    DROP TABLE IF EXISTS titles CASCADE;
  `);
};
