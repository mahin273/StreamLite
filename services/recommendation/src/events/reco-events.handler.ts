import { Inject, Injectable, Optional } from '@nestjs/common';
import type pg from 'pg';
import { z } from 'zod';
import {
  type EventEnvelope,
  MyListChangedEventDataSchema,
  RatingChangedEventDataSchema,
  UserDeletedEventDataSchema,
  WatchEventDataSchema,
} from '@streamlite/events';
import { logger } from '@streamlite/logger';
import { IdempotentConsumer } from '@streamlite/outbox';
import { RECO_CONFIG, type RecoConfig } from '../config.js';
import {
  computeDecayedWeight,
  computeListImplicitScore,
  computeRatingImplicitScore,
  computeWatchImplicitScore,
  toUtcDayString,
} from '../domain/scoring.js';
import { TrendingService } from '../domain/trending.service.js';
import { RECO_POOL } from '../store/database.js';
import { SimilarityJobService } from '../worker/similarity-scheduler.service.js';

const CONSUMER_NAME = 'recommendation-svc';

const TitlePublishedPayloadSchema = z.object({
  titleId: z.string().uuid(),
  type: z.string().optional(),
  genres: z.array(z.string()).default([]),
  ageRating: z.number().int().min(0).max(18).optional(),
  publishedAt: z.string().datetime().optional(),
});

const TitleUpdatedPayloadSchema = z.object({
  titleId: z.string().uuid(),
  genres: z.array(z.string()).optional(),
  ageRating: z.number().int().min(0).max(18).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
});

const TitleArchivedPayloadSchema = z.object({
  titleId: z.string().uuid(),
  status: z.string().optional(),
});

@Injectable()
export class RecoEventsHandler {
  constructor(
    @Inject(RECO_POOL) private readonly pool: pg.Pool,
    @Inject(RECO_CONFIG) private readonly config: RecoConfig,
    private readonly trendingService: TrendingService,
    @Optional() private readonly similarityJob?: SimilarityJobService,
  ) {}

  async handleTitlePublished(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = TitlePublishedPayloadSchema.parse(envelope.data);
    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `INSERT INTO title_meta (title_id, genres, age_rating, status, published_at)
           VALUES ($1, $2::text[], $3, 'published', COALESCE($4::timestamptz, NOW()))
           ON CONFLICT (title_id)
           DO UPDATE SET
             genres = EXCLUDED.genres,
             age_rating = COALESCE($5::int, title_meta.age_rating),
             status = 'published',
             published_at = COALESCE(EXCLUDED.published_at, title_meta.published_at, NOW())`,
          [
            data.titleId,
            data.genres,
            data.ageRating ?? 18,
            data.publishedAt ?? null,
            data.ageRating ?? null,
          ],
        );
      },
    );

    return { processed: result.processed };
  }

  async handleTitleUpdated(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = TitleUpdatedPayloadSchema.parse(envelope.data);
    let evictedGenres: string[] = [];
    let shouldEvict = false;

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        const existingRes = await client.query<{ genres: string[] }>(
          'SELECT genres FROM title_meta WHERE title_id = $1',
          [data.titleId],
        );
        const currentGenres = existingRes.rows[0]?.genres ?? [];

        await client.query(
          `INSERT INTO title_meta (title_id, genres, age_rating, status)
           VALUES ($1, COALESCE($2::text[], '{}'::text[]), COALESCE($3::int, 18), COALESCE($4::text, 'published'))
           ON CONFLICT (title_id)
           DO UPDATE SET
             genres = COALESCE($2::text[], title_meta.genres),
             age_rating = COALESCE($3::int, title_meta.age_rating),
             status = COALESCE($4::text, title_meta.status)`,
          [data.titleId, data.genres ?? null, data.ageRating ?? null, data.status ?? null],
        );

        if (data.status === 'archived' || data.status === 'draft') {
          shouldEvict = true;
          evictedGenres = data.genres ?? currentGenres;
        }
      },
    );

    if (result.processed && shouldEvict) {
      await this.trendingService.evictTitle(data.titleId, evictedGenres);
    }

    return { processed: result.processed };
  }

  async handleTitleArchived(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = TitleArchivedPayloadSchema.parse(envelope.data);
    let genres: string[] = [];

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        const res = await client.query<{ genres: string[] }>(
          `UPDATE title_meta
           SET status = 'archived'
           WHERE title_id = $1
           RETURNING genres`,
          [data.titleId],
        );
        genres = res.rows[0]?.genres ?? [];
      },
    );

    if (result.processed) {
      await this.trendingService.evictTitle(data.titleId, genres);
    }

    return { processed: result.processed };
  }

  async handleWatchEvent(
    envelope: EventEnvelope<unknown>,
    nowMs = Date.now(),
  ): Promise<{ processed: boolean }> {
    const data = WatchEventDataSchema.parse(envelope.data);
    const watchWeight = computeWatchImplicitScore(
      data.eventType,
      data.positionSeconds,
      data.durationSeconds,
    );
    const dayStr = toUtcDayString(data.occurredAt);
    const playInc = data.eventType === 'PLAY_STARTED' || data.eventType === 'COMPLETED' ? 1 : 0;
    const compInc = data.eventType === 'COMPLETED' ? 1 : 0;

    let titleStatus: string | null = null;
    let titleGenres: string[] = [];

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `INSERT INTO interactions (profile_id, title_id, watch_score, rating_score, list_score, score, updated_at)
           VALUES ($1, $2, $3, 0, 0, $3, NOW())
           ON CONFLICT (profile_id, title_id)
           DO UPDATE SET
             watch_score = GREATEST(interactions.watch_score, EXCLUDED.watch_score),
             score = GREATEST(interactions.watch_score, EXCLUDED.watch_score)
                     + interactions.rating_score
                     + interactions.list_score,
             updated_at = NOW()`,
          [data.profileId, data.titleId, watchWeight],
        );

        if (playInc > 0 || compInc > 0) {
          await client.query(
            `INSERT INTO title_daily_stats (title_id, day, plays, completions)
             VALUES ($1, $2::date, $3, $4)
             ON CONFLICT (title_id, day)
             DO UPDATE SET
               plays = title_daily_stats.plays + EXCLUDED.plays,
               completions = title_daily_stats.completions + EXCLUDED.completions`,
            [data.titleId, dayStr, playInc, compInc],
          );

          const metaRes = await client.query<{ status: string; genres: string[] }>(
            'SELECT status, genres FROM title_meta WHERE title_id = $1',
            [data.titleId],
          );
          if (metaRes.rows[0]) {
            titleStatus = metaRes.rows[0].status;
            titleGenres = metaRes.rows[0].genres;
          }
        }
      },
    );

    if (result.processed && (playInc > 0 || compInc > 0) && titleStatus === 'published') {
      const occurredMs = new Date(data.occurredAt).getTime();
      const rawTrendingDelta = playInc + 0.5 * compInc;
      const decayedDelta = computeDecayedWeight(
        rawTrendingDelta,
        nowMs - occurredMs,
        this.config.trendingHalfLifeDays,
      );
      await this.trendingService.bumpTitle(data.titleId, titleGenres, decayedDelta);
    }

    if (result.processed) {
      this.similarityJob?.notifyInteractionBurst();
    }

    return { processed: result.processed };
  }

  async handleRatingChanged(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = RatingChangedEventDataSchema.parse(envelope.data);
    const ratingWeight = computeRatingImplicitScore(data.value);

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `INSERT INTO interactions (profile_id, title_id, watch_score, rating_score, list_score, score, updated_at)
           VALUES ($1, $2, 0, $3, 0, $3, NOW())
           ON CONFLICT (profile_id, title_id)
           DO UPDATE SET
             rating_score = EXCLUDED.rating_score,
             score = interactions.watch_score + EXCLUDED.rating_score + interactions.list_score,
             updated_at = NOW()`,
          [data.profileId, data.titleId, ratingWeight],
        );
      },
    );

    if (result.processed) {
      this.similarityJob?.notifyInteractionBurst();
    }

    return { processed: result.processed };
  }

  async handleMyListChanged(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = MyListChangedEventDataSchema.parse(envelope.data);
    const listWeight = computeListImplicitScore(data.action);

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `INSERT INTO interactions (profile_id, title_id, watch_score, rating_score, list_score, score, updated_at)
           VALUES ($1, $2, 0, 0, $3, $3, NOW())
           ON CONFLICT (profile_id, title_id)
           DO UPDATE SET
             list_score = EXCLUDED.list_score,
             score = interactions.watch_score + interactions.rating_score + EXCLUDED.list_score,
             updated_at = NOW()`,
          [data.profileId, data.titleId, listWeight],
        );
      },
    );

    if (result.processed) {
      this.similarityJob?.notifyInteractionBurst();
    }

    return { processed: result.processed };
  }

  async handleUserDeleted(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = UserDeletedEventDataSchema.parse(envelope.data);
    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        const mappedRes = await client.query<{ profile_id: string }>(
          'SELECT profile_id FROM profile_owners WHERE user_id = $1',
          [data.userId],
        );
        const profileIds = Array.from(
          new Set([...mappedRes.rows.map((r) => r.profile_id), ...(data.profileIds ?? [])]),
        );

        if (profileIds.length > 0) {
          await client.query(
            'DELETE FROM interactions WHERE profile_id = ANY($1::uuid[])',
            [profileIds],
          );
          await client.query(
            'DELETE FROM profile_recs WHERE profile_id = ANY($1::uuid[])',
            [profileIds],
          );
        }

        await client.query('DELETE FROM profile_owners WHERE user_id = $1', [data.userId]);
        logger.info(
          { eventId: envelope.id, userId: data.userId, profileCount: profileIds.length },
          'Purged recommendation state on user.deleted',
        );
      },
    );

    return { processed: result.processed };
  }
}
