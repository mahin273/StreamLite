import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  EventTopics,
  MyListChangedEventDataSchema,
  RatingChangedEventDataSchema,
  WatchEventDataSchema,
  createEventEnvelope,
} from '@streamlite/events';
import { WATCH_DB, type WatchDatabase } from './database.js';
import type { ProgressSnapshot } from './progress-buffer.store.js';

export interface StoredProgressRow {
  profile_id: string;
  video_id: string;
  title_id: string;
  position_sec: number;
  duration_sec: number;
  completed: boolean;
  last_watched_at: Date;
}

export interface StoredMyListRow {
  profile_id: string;
  title_id: string;
  added_at: Date;
}

export interface KeysetCursor {
  ts: Date;
  id: string;
}

@Injectable()
export class WatchRepository {
  constructor(@Inject(WATCH_DB) private readonly db: WatchDatabase) {}

  /**
   * Persists a batch of buffered playback snapshots into `watch_progress` using one
   * multi-row UPSERT with monotonic `last_watched_at` protection, plus transactional
   * `watch.events` outbox rows on completion transitions or explicit `ended` state.
   */
  async upsertProgressBatch(rows: readonly ProgressSnapshot[]): Promise<number> {
    if (rows.length === 0) {
      return 0;
    }

    // Deduplicate within the batch keeping latest updatedAtMs per (profileId, videoId)
    const latestByPair = new Map<string, ProgressSnapshot>();
    for (const row of rows) {
      const key = `${row.profileId}:${row.videoId}`;
      const prev = latestByPair.get(key);
      if (!prev || row.updatedAtMs >= prev.updatedAtMs) {
        latestByPair.set(key, row);
      }
    }

    const batch = Array.from(latestByPair.values());

    await this.db.transaction().execute(async (trx) => {
      // Check prior completion state so COMPLETED fires only on false -> true transition
      const existingRows = await trx
        .selectFrom('watch_progress')
        .select(['profile_id', 'video_id', 'completed'])
        .where(
          sql<boolean>`(profile_id, video_id) IN (${sql.join(
            batch.map((r) => sql`(${r.profileId}::uuid, ${r.videoId}::uuid)`),
          )})`,
        )
        .execute();

      const previouslyCompleted = new Set<string>();
      for (const existing of existingRows) {
        if (existing.completed) {
          previouslyCompleted.add(`${existing.profile_id}:${existing.video_id}`);
        }
      }

      const values = batch.map((r) => ({
        profile_id: r.profileId,
        video_id: r.videoId,
        title_id: r.titleId,
        position_sec: r.positionSec,
        duration_sec: r.durationSec,
        completed: r.completed,
        last_watched_at: new Date(r.updatedAtMs),
      }));

      await trx
        .insertInto('watch_progress')
        .values(values)
        .onConflict((oc) =>
          oc
            .columns(['profile_id', 'video_id'])
            .doUpdateSet((eb) => ({
              title_id: eb.ref('excluded.title_id'),
              position_sec: eb.ref('excluded.position_sec'),
              duration_sec: eb.ref('excluded.duration_sec'),
              completed: sql<boolean>`watch_progress.completed OR excluded.completed`,
              last_watched_at: eb.ref('excluded.last_watched_at'),
            }))
            .where(sql<boolean>`excluded.last_watched_at >= watch_progress.last_watched_at`),
        )
        .execute();

      // Emit watch.events only for transitions (COMPLETED or explicit ended -> STOPPED), never per tick
      const outboxEntries: Array<{
        topic: string;
        key: string;
        payload: string;
        trace_id: string;
      }> = [];

      for (const r of batch) {
        if (r.durationSec <= 0) {
          continue;
        }
        const pairKey = `${r.profileId}:${r.videoId}`;
        const wasCompleted = previouslyCompleted.has(pairKey);
        let eventType: 'COMPLETED' | 'STOPPED' | null = null;

        if (r.completed && !wasCompleted) {
          eventType = 'COMPLETED';
        } else if (r.state === 'ended' && !r.completed) {
          eventType = 'STOPPED';
        }

        if (!eventType) {
          continue;
        }

        const eventData = WatchEventDataSchema.parse({
          profileId: r.profileId,
          videoId: r.videoId,
          titleId: r.titleId,
          eventType,
          positionSeconds: r.positionSec,
          durationSeconds: r.durationSec,
          occurredAt: new Date(r.updatedAtMs).toISOString(),
        });

        const envelope = createEventEnvelope({
          type: EventTopics.WATCH_EVENTS,
          producer: 'watch-history-svc',
          data: eventData,
        });

        outboxEntries.push({
          topic: EventTopics.WATCH_EVENTS,
          key: r.profileId,
          payload: JSON.stringify(envelope),
          trace_id: envelope.traceId,
        });
      }

      if (outboxEntries.length > 0) {
        await trx
          .insertInto('outbox')
          .values(
            outboxEntries.map((entry) => ({
              topic: entry.topic,
              key: entry.key,
              payload: sql`${entry.payload}::jsonb`,
              trace_id: entry.trace_id,
            })),
          )
          .execute();
      }

      const ownerPairs = new Map<string, string>();
      for (const r of batch) {
        if (r.userId) {
          ownerPairs.set(r.profileId, r.userId);
        }
      }
      if (ownerPairs.size > 0) {
        await trx
          .insertInto('profile_owners')
          .values(
            Array.from(ownerPairs.entries()).map(([profileId, userId]) => ({
              profile_id: profileId,
              user_id: userId,
            })),
          )
          .onConflict((oc) =>
            oc.column('profile_id').doUpdateSet((eb) => ({
              user_id: eb.ref('excluded.user_id'),
              updated_at: sql`NOW()`,
            })),
          )
          .execute();
      }
    });

    return batch.length;
  }

  async findProgress(profileId: string, videoId: string): Promise<StoredProgressRow | null> {
    const row = await this.db
      .selectFrom('watch_progress')
      .select([
        'profile_id',
        'video_id',
        'title_id',
        'position_sec',
        'duration_sec',
        'completed',
        'last_watched_at',
      ])
      .where('profile_id', '=', profileId)
      .where('video_id', '=', videoId)
      .executeTakeFirst();

    return row ?? null;
  }

  async healthCheck(): Promise<boolean> {
    const res = await sql<{ ok: number }>`SELECT 1 as ok`.execute(this.db);
    return res.rows.length > 0;
  }

  async listRecentProgress(profileId: string, limit: number): Promise<StoredProgressRow[]> {
    return this.db
      .selectFrom('watch_progress')
      .select([
        'profile_id',
        'video_id',
        'title_id',
        'position_sec',
        'duration_sec',
        'completed',
        'last_watched_at',
      ])
      .where('profile_id', '=', profileId)
      .orderBy('last_watched_at', 'desc')
      .orderBy('video_id', 'desc')
      .limit(limit)
      .execute();
  }

  async listHistory(
    profileId: string,
    limit: number,
    cursor?: KeysetCursor,
  ): Promise<StoredProgressRow[]> {
    let query = this.db
      .selectFrom('watch_progress')
      .select([
        'profile_id',
        'video_id',
        'title_id',
        'position_sec',
        'duration_sec',
        'completed',
        'last_watched_at',
      ])
      .where('profile_id', '=', profileId);

    if (cursor) {
      query = query.where(
        sql<boolean>`(last_watched_at, video_id) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    return query
      .orderBy('last_watched_at', 'desc')
      .orderBy('video_id', 'desc')
      .limit(limit + 1)
      .execute();
  }

  async deleteHistoryItem(profileId: string, videoId: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom('watch_progress')
      .where('profile_id', '=', profileId)
      .where('video_id', '=', videoId)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async clearHistory(profileId: string): Promise<number> {
    const res = await this.db
      .deleteFrom('watch_progress')
      .where('profile_id', '=', profileId)
      .executeTakeFirst();
    return Number(res.numDeletedRows);
  }

  async listMyList(
    profileId: string,
    limit: number,
    cursor?: KeysetCursor,
  ): Promise<StoredMyListRow[]> {
    let query = this.db
      .selectFrom('my_list')
      .select(['profile_id', 'title_id', 'added_at'])
      .where('profile_id', '=', profileId);

    if (cursor) {
      query = query.where(
        sql<boolean>`(added_at, title_id) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    return query
      .orderBy('added_at', 'desc')
      .orderBy('title_id', 'desc')
      .limit(limit + 1)
      .execute();
  }

  /**
   * Idempotently adds `titleId` to `my_list` and records `(profileId, userId)` ownership.
   * Emits `mylist.changed` (`ADDED`) strictly when a new row is inserted.
   */
  async addToMyList(
    profileId: string,
    userId: string,
    titleId: string,
  ): Promise<{ added: boolean; addedAt: Date }> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('profile_owners')
        .values({ profile_id: profileId, user_id: userId })
        .onConflict((oc) =>
          oc.column('profile_id').doUpdateSet((eb) => ({
            user_id: eb.ref('excluded.user_id'),
            updated_at: sql`NOW()`,
          })),
        )
        .execute();

      const inserted = await trx
        .insertInto('my_list')
        .values({ profile_id: profileId, title_id: titleId })
        .onConflict((oc) => oc.columns(['profile_id', 'title_id']).doNothing())
        .returning(['added_at'])
        .executeTakeFirst();

      if (inserted) {
        const eventData = MyListChangedEventDataSchema.parse({
          profileId,
          titleId,
          action: 'ADDED',
        });
        const envelope = createEventEnvelope({
          type: EventTopics.MYLIST_CHANGED,
          producer: 'watch-history-svc',
          data: eventData,
        });

        await trx
          .insertInto('outbox')
          .values({
            topic: EventTopics.MYLIST_CHANGED,
            key: profileId,
            payload: sql`${JSON.stringify(envelope)}::jsonb`,
            trace_id: envelope.traceId,
          })
          .execute();

        return { added: true, addedAt: inserted.added_at };
      }

      const existing = await trx
        .selectFrom('my_list')
        .select(['added_at'])
        .where('profile_id', '=', profileId)
        .where('title_id', '=', titleId)
        .executeTakeFirstOrThrow();

      return { added: false, addedAt: existing.added_at };
    });
  }

  async removeFromMyList(profileId: string, titleId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const deleted = await trx
        .deleteFrom('my_list')
        .where('profile_id', '=', profileId)
        .where('title_id', '=', titleId)
        .returning(['title_id'])
        .executeTakeFirst();

      if (!deleted) {
        return false;
      }

      const eventData = MyListChangedEventDataSchema.parse({
        profileId,
        titleId,
        action: 'REMOVED',
      });
      const envelope = createEventEnvelope({
        type: EventTopics.MYLIST_CHANGED,
        producer: 'watch-history-svc',
        data: eventData,
      });

      await trx
        .insertInto('outbox')
        .values({
          topic: EventTopics.MYLIST_CHANGED,
          key: profileId,
          payload: sql`${JSON.stringify(envelope)}::jsonb`,
          trace_id: envelope.traceId,
        })
        .execute();

      return true;
    });
  }

  async upsertRating(
    profileId: string,
    userId: string,
    titleId: string,
    value: -1 | 1,
  ): Promise<{ value: -1 | 1; updatedAt: Date }> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('profile_owners')
        .values({ profile_id: profileId, user_id: userId })
        .onConflict((oc) =>
          oc.column('profile_id').doUpdateSet((eb) => ({
            user_id: eb.ref('excluded.user_id'),
            updated_at: sql`NOW()`,
          })),
        )
        .execute();

      const saved = await trx
        .insertInto('ratings')
        .values({ profile_id: profileId, title_id: titleId, value })
        .onConflict((oc) =>
          oc.columns(['profile_id', 'title_id']).doUpdateSet({
            value,
            updated_at: sql`NOW()`,
          }),
        )
        .returning(['updated_at'])
        .executeTakeFirstOrThrow();

      const eventData = RatingChangedEventDataSchema.parse({
        profileId,
        titleId,
        value,
      });
      const envelope = createEventEnvelope({
        type: EventTopics.RATING_CHANGED,
        producer: 'watch-history-svc',
        data: eventData,
      });

      await trx
        .insertInto('outbox')
        .values({
          topic: EventTopics.RATING_CHANGED,
          key: profileId,
          payload: sql`${JSON.stringify(envelope)}::jsonb`,
          trace_id: envelope.traceId,
        })
        .execute();

      return { value, updatedAt: saved.updated_at };
    });
  }

  async removeRating(profileId: string, titleId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const deleted = await trx
        .deleteFrom('ratings')
        .where('profile_id', '=', profileId)
        .where('title_id', '=', titleId)
        .returning(['title_id'])
        .executeTakeFirst();

      if (!deleted) {
        return false;
      }

      const eventData = RatingChangedEventDataSchema.parse({
        profileId,
        titleId,
        value: 0,
      });
      const envelope = createEventEnvelope({
        type: EventTopics.RATING_CHANGED,
        producer: 'watch-history-svc',
        data: eventData,
      });

      await trx
        .insertInto('outbox')
        .values({
          topic: EventTopics.RATING_CHANGED,
          key: profileId,
          payload: sql`${JSON.stringify(envelope)}::jsonb`,
          trace_id: envelope.traceId,
        })
        .execute();

      return true;
    });
  }
}
