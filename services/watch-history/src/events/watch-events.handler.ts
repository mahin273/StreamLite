import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { type EventEnvelope, UserDeletedEventDataSchema } from '@streamlite/events';
import { logger } from '@streamlite/logger';
import { IdempotentConsumer } from '@streamlite/outbox';
import { WATCH_POOL } from '../store/database.js';
import { ProgressBufferStore } from '../store/progress-buffer.store.js';

const CONSUMER_NAME = 'watch-history-svc';

@Injectable()
export class WatchEventsHandler {
  constructor(
    @Inject(WATCH_POOL) private readonly pool: pg.Pool,
    private readonly bufferStore: ProgressBufferStore,
  ) {}

  /**
   * Idempotently purges all watch history, watchlist items, ratings, profile mappings,
   * and cached Redis progress keys for every profile belonging to a deleted user account.
   */
  async handleUserDeleted(
    envelope: EventEnvelope<unknown>,
  ): Promise<{ processed: boolean; purgedProfiles: string[] }> {
    const data = UserDeletedEventDataSchema.parse(envelope.data);
    let purgedProfiles: string[] = [];

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        const mappedRes = await client.query<{ profile_id: string }>(
          'SELECT profile_id FROM profile_owners WHERE user_id = $1',
          [data.userId],
        );

        const profileSet = new Set<string>(mappedRes.rows.map((r) => r.profile_id));
        for (const hintId of data.profileIds ?? []) {
          profileSet.add(hintId);
        }

        purgedProfiles = Array.from(profileSet);

        if (purgedProfiles.length > 0) {
          await client.query(
            'DELETE FROM watch_progress WHERE profile_id = ANY($1::uuid[])',
            [purgedProfiles],
          );
          await client.query(
            'DELETE FROM my_list WHERE profile_id = ANY($1::uuid[])',
            [purgedProfiles],
          );
          await client.query(
            'DELETE FROM ratings WHERE profile_id = ANY($1::uuid[])',
            [purgedProfiles],
          );
        }

        await client.query('DELETE FROM profile_owners WHERE user_id = $1', [data.userId]);
      },
    );

    if (result.processed) {
      for (const pid of purgedProfiles) {
        await this.bufferStore.clearProfileProgress(pid).catch((err) => {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err), profileId: pid },
            'Failed to clear Redis progress during user.deleted purge',
          );
        });
      }

      logger.info(
        { eventId: envelope.id, userId: data.userId, purgedProfileCount: purgedProfiles.length },
        'Purged watch history data on user.deleted',
      );
    }

    return { processed: result.processed, purgedProfiles };
  }
}
