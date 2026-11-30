import { Inject, Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ConflictError } from '@streamlite/http';
import { CATALOG_DB, type CatalogDatabase } from './database.js';
import type { Titles, Seasons, Videos, SubtitleTracks, Json } from './types.js';

export type TitleRow = Selectable<Titles>;
export type SeasonRow = Selectable<Seasons>;
export type VideoRow = Selectable<Videos>;
export type SubtitleTrackRow = Selectable<SubtitleTracks>;

export interface OutboxEventInsert {
  id: string;
  topic: string;
  key: string;
  payload: Json;
  traceId?: string | undefined;
}

interface CursorPayload {
  k: string | number;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): CursorPayload | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as Partial<CursorPayload>;
    if ((typeof parsed.k === 'string' || typeof parsed.k === 'number') && typeof parsed.id === 'string') {
      return { k: parsed.k, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

@Injectable()
export class CatalogRepository {
  constructor(@Inject(CATALOG_DB) private readonly db: CatalogDatabase) {}

  async findTitleById(id: string): Promise<TitleRow | undefined> {
    return this.db.selectFrom('titles').selectAll().where('id', '=', id).executeTakeFirst();
  }

  async findTitleBySlug(slug: string): Promise<TitleRow | undefined> {
    return this.db.selectFrom('titles').selectAll().where('slug', '=', slug).executeTakeFirst();
  }

  async findTitlesByIds(ids: string[], maxAge: number): Promise<TitleRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .selectFrom('titles')
      .selectAll()
      .where('id', 'in', ids)
      .where('status', '=', 'published')
      .where('age_rating', '<=', maxAge)
      .execute();
  }

  async batchGetPublishedTitles(ids: string[]): Promise<TitleRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .selectFrom('titles')
      .selectAll()
      .where('id', 'in', ids)
      .where('status', '=', 'published')
      .execute();
  }

  async listTitles(params: {
    genre?: string | undefined;
    year?: number | undefined;
    type?: 'movie' | 'series' | undefined;
    sort: 'newest' | 'year' | 'name';
    maxAge: number;
    cursor?: string | undefined;
    limit: number;
  }): Promise<{ items: TitleRow[]; nextCursor: string | null }> {
    let query = this.db
      .selectFrom('titles')
      .selectAll()
      .where('status', '=', 'published')
      .where('age_rating', '<=', params.maxAge);

    if (params.genre) {
      query = query.where(sql<boolean>`${params.genre} = ANY(genres)`);
    }
    if (params.year !== undefined) {
      query = query.where('release_year', '=', params.year);
    }
    if (params.type) {
      query = query.where('type', '=', params.type);
    }

    const decoded = params.cursor ? decodeCursor(params.cursor) : null;

    if (params.sort === 'year') {
      if (decoded && typeof decoded.k === 'number') {
        query = query.where(
          sql<boolean>`(release_year, id) < (${decoded.k}, ${decoded.id}::uuid)`,
        );
      }
      query = query.orderBy('release_year', 'desc').orderBy('id', 'desc');
    } else if (params.sort === 'name') {
      if (decoded && typeof decoded.k === 'string') {
        query = query.where(sql<boolean>`(name, id) > (${decoded.k}, ${decoded.id}::uuid)`);
      }
      query = query.orderBy('name', 'asc').orderBy('id', 'asc');
    } else {
      // newest
      if (decoded && typeof decoded.k === 'string') {
        query = query.where(
          sql<boolean>`(created_at, id) < (${decoded.k}::timestamptz, ${decoded.id}::uuid)`,
        );
      }
      query = query.orderBy('created_at', 'desc').orderBy('id', 'desc');
    }

    const rows = await query.limit(params.limit + 1).execute();
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;

    let nextCursor: string | null = null;
    if (hasMore && items.length > 0) {
      const last = items[items.length - 1]!;
      const sortKey =
        params.sort === 'year'
          ? last.release_year
          : params.sort === 'name'
            ? last.name
            : last.created_at instanceof Date
              ? last.created_at.toISOString()
              : String(last.created_at);
      nextCursor = encodeCursor({ k: sortKey, id: last.id });
    }

    return { items, nextCursor };
  }

  async searchTitles(params: {
    query: string;
    maxAge: number;
    limit: number;
  }): Promise<TitleRow[]> {
    const q = params.query.trim();
    if (!q) return [];

    return this.db
      .selectFrom('titles')
      .selectAll()
      .where('status', '=', 'published')
      .where('age_rating', '<=', params.maxAge)
      .where(
        sql<boolean>`(search @@ websearch_to_tsquery('english', ${q}) OR similarity(name, ${q}) > 0.15)`,
      )
      .orderBy(
        sql`ts_rank(search, websearch_to_tsquery('english', ${q})) DESC, similarity(name, ${q}) DESC, id DESC`,
      )
      .limit(params.limit)
      .execute();
  }

  async listGenres(maxAge: number): Promise<string[]> {
    const result = await sql<{ genre: string }>`
      SELECT DISTINCT unnest(genres) AS genre
      FROM titles
      WHERE status = 'published' AND age_rating <= ${maxAge}
      ORDER BY genre ASC
    `.execute(this.db);

    return result.rows.map((r) => r.genre);
  }

  async createTitleWithOptionalMovieVideo(params: {
    type: 'movie' | 'series';
    name: string;
    slug: string;
    synopsis: string;
    releaseYear: number;
    ageRating: number;
    genres: string[];
    castNames: string[];
    createdBy: string;
  }): Promise<{ title: TitleRow; video?: VideoRow | undefined }> {
    return this.db.transaction().execute(async (trx) => {
      const title = await trx
        .insertInto('titles')
        .values({
          type: params.type,
          name: params.name,
          slug: params.slug,
          synopsis: params.synopsis,
          release_year: params.releaseYear,
          age_rating: params.ageRating,
          genres: params.genres,
          cast_names: params.castNames,
          status: 'draft',
          featured: false,
          created_by: params.createdBy,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      let video: VideoRow | undefined;
      if (params.type === 'movie') {
        video = await trx
          .insertInto('videos')
          .values({
            title_id: title.id,
            name: title.name,
            status: 'draft',
          })
          .returningAll()
          .executeTakeFirstOrThrow();
      }

      return { title, video };
    });
  }

  async updateTitle(params: {
    id: string;
    fields: {
      name?: string | undefined;
      synopsis?: string | undefined;
      releaseYear?: number | undefined;
      ageRating?: number | undefined;
      genres?: string[] | undefined;
      castNames?: string[] | undefined;
      posterKey?: string | undefined;
      backdropKey?: string | undefined;
      featured?: boolean | undefined;
    };
    outboxEvent?: OutboxEventInsert | undefined;
  }): Promise<TitleRow | undefined> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('titles')
        .set({
          ...(params.fields.name !== undefined ? { name: params.fields.name } : {}),
          ...(params.fields.synopsis !== undefined ? { synopsis: params.fields.synopsis } : {}),
          ...(params.fields.releaseYear !== undefined
            ? { release_year: params.fields.releaseYear }
            : {}),
          ...(params.fields.ageRating !== undefined
            ? { age_rating: params.fields.ageRating }
            : {}),
          ...(params.fields.genres !== undefined ? { genres: params.fields.genres } : {}),
          ...(params.fields.castNames !== undefined
            ? { cast_names: params.fields.castNames }
            : {}),
          ...(params.fields.posterKey !== undefined
            ? { poster_key: params.fields.posterKey }
            : {}),
          ...(params.fields.backdropKey !== undefined
            ? { backdrop_key: params.fields.backdropKey }
            : {}),
          ...(params.fields.featured !== undefined ? { featured: params.fields.featured } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', params.id)
        .returningAll()
        .executeTakeFirst();

      if (updated && params.outboxEvent) {
        await trx
          .insertInto('outbox')
          .values({
            id: params.outboxEvent.id,
            topic: params.outboxEvent.topic,
            key: params.outboxEvent.key,
            payload: params.outboxEvent.payload,
            trace_id: params.outboxEvent.traceId ?? null,
          })
          .execute();
      }

      return updated;
    });
  }

  async createSeason(titleId: string, number: number): Promise<SeasonRow> {
    try {
      return await this.db
        .insertInto('seasons')
        .values({
          title_id: titleId,
          number,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictError(`Season ${number} already exists for this title`);
      }
      throw err;
    }
  }

  async findSeasonByIdAndTitleId(
    seasonId: string,
    titleId: string,
  ): Promise<SeasonRow | undefined> {
    return this.db
      .selectFrom('seasons')
      .selectAll()
      .where('id', '=', seasonId)
      .where('title_id', '=', titleId)
      .executeTakeFirst();
  }

  async findSeasonById(seasonId: string): Promise<SeasonRow | undefined> {
    return this.db
      .selectFrom('seasons')
      .selectAll()
      .where('id', '=', seasonId)
      .executeTakeFirst();
  }

  async listSeasonsWithEpisodes(
    titleId: string,
  ): Promise<{ seasons: SeasonRow[]; videos: VideoRow[] }> {
    const [seasons, videos] = await Promise.all([
      this.db
        .selectFrom('seasons')
        .selectAll()
        .where('title_id', '=', titleId)
        .orderBy('number', 'asc')
        .execute(),
      this.db
        .selectFrom('videos')
        .selectAll()
        .where('title_id', '=', titleId)
        .orderBy('episode_number', 'asc')
        .orderBy('created_at', 'asc')
        .execute(),
    ]);

    return { seasons, videos };
  }

  async createEpisode(params: {
    titleId: string;
    seasonId: string;
    episodeNumber: number;
    name: string;
  }): Promise<VideoRow> {
    try {
      return await this.db
        .insertInto('videos')
        .values({
          title_id: params.titleId,
          season_id: params.seasonId,
          episode_number: params.episodeNumber,
          name: params.name,
          status: 'draft',
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictError(`Episode ${params.episodeNumber} already exists in this season`);
      }
      throw err;
    }
  }

  async findVideoById(videoId: string): Promise<VideoRow | undefined> {
    return this.db.selectFrom('videos').selectAll().where('id', '=', videoId).executeTakeFirst();
  }

  async findVideoWithTitle(
    videoId: string,
  ): Promise<{ video: VideoRow; title: TitleRow } | undefined> {
    const video = await this.findVideoById(videoId);
    if (!video) return undefined;
    const title = await this.findTitleById(video.title_id);
    if (!title) return undefined;
    return { video, title };
  }

  async listVideosByTitleId(titleId: string): Promise<VideoRow[]> {
    return this.db
      .selectFrom('videos')
      .selectAll()
      .where('title_id', '=', titleId)
      .orderBy('episode_number', 'asc')
      .orderBy('created_at', 'asc')
      .execute();
  }

  async countReadyVideos(titleId: string): Promise<number> {
    const result = await this.db
      .selectFrom('videos')
      .select((eb) => eb.fn.count<number>('id').as('count'))
      .where('title_id', '=', titleId)
      .where('status', '=', 'ready')
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  async upsertSubtitleTrack(params: {
    videoId: string;
    lang: string;
    label: string;
    objectKey: string;
  }): Promise<SubtitleTrackRow> {
    return this.db
      .insertInto('subtitle_tracks')
      .values({
        video_id: params.videoId,
        lang: params.lang,
        label: params.label,
        object_key: params.objectKey,
      })
      .onConflict((oc) =>
        oc.columns(['video_id', 'lang']).doUpdateSet({
          label: params.label,
          object_key: params.objectKey,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async transitionTitleStatus(params: {
    id: string;
    status: 'published' | 'archived';
    outboxEvent: OutboxEventInsert;
  }): Promise<TitleRow | undefined> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('titles')
        .set({
          status: params.status,
          ...(params.status === 'published'
            ? { published_at: sql`COALESCE(published_at, NOW())` }
            : {}),
          updated_at: new Date(),
        })
        .where('id', '=', params.id)
        .returningAll()
        .executeTakeFirst();

      if (updated) {
        await trx
          .insertInto('outbox')
          .values({
            id: params.outboxEvent.id,
            topic: params.outboxEvent.topic,
            key: params.outboxEvent.key,
            payload: params.outboxEvent.payload,
            trace_id: params.outboxEvent.traceId ?? null,
          })
          .execute();
      }

      return updated;
    });
  }

  async getNextReadyEpisode(
    titleId: string,
    currentSeasonNumber: number,
    currentEpisodeNumber: number,
  ): Promise<{
    videoId: string;
    name: string;
    episodeNumber: number;
    seasonNumber: number;
  } | null> {
    const res = await sql<{
      video_id: string;
      name: string;
      episode_number: number;
      season_number: number;
    }>`
      SELECT v.id AS video_id, v.name, v.episode_number, s.number AS season_number
      FROM videos v
      JOIN seasons s ON v.season_id = s.id
      WHERE v.title_id = ${titleId}
        AND v.status = 'ready'
        AND (
          (s.number = ${currentSeasonNumber} AND v.episode_number > ${currentEpisodeNumber})
          OR (s.number > ${currentSeasonNumber})
        )
      ORDER BY s.number ASC, v.episode_number ASC
      LIMIT 1
    `.execute(this.db);

    const row = res.rows[0];
    if (!row) return null;
    return {
      videoId: row.video_id,
      name: row.name,
      episodeNumber: row.episode_number,
      seasonNumber: row.season_number,
    };
  }
}
