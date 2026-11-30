import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import {
  type EventEnvelope,
  VideoUploadedEventDataSchema,
  VideoTranscodedEventDataSchema,
  VideoTranscodeFailedEventDataSchema,
  UserDeletedEventDataSchema,
} from '@streamlite/events';
import { IdempotentConsumer } from '@streamlite/outbox';
import { logger } from '@streamlite/logger';
import { CATALOG_POOL } from '../store/database.js';

const ANONYMIZED_CREATOR_ID = '00000000-0000-0000-0000-000000000000';
const CONSUMER_NAME = 'catalog-svc';

@Injectable()
export class CatalogEventsHandler {
  constructor(@Inject(CATALOG_POOL) private readonly pool: pg.Pool) {}

  async handleVideoUploaded(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = VideoUploadedEventDataSchema.parse(envelope.data);
    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `UPDATE videos
           SET status = 'uploaded', updated_at = NOW()
           WHERE id = $1 AND status IN ('draft', 'failed')`,
          [data.videoId],
        );
      },
    );

    if (result.processed) {
      logger.info({ eventId: envelope.id, videoId: data.videoId }, 'Video marked uploaded');
    }
    return { processed: result.processed };
  }

  async handleVideoTranscoded(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = VideoTranscodedEventDataSchema.parse(envelope.data);
    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `UPDATE videos
           SET status = 'ready',
               duration_sec = $2,
               renditions = $3::jsonb,
               poster_key = $4,
               sprite_key = $5,
               master_playlist_key = $6,
               failure_reason = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [
            data.videoId,
            Math.round(data.durationSeconds),
            JSON.stringify(data.renditions),
            data.posterKey,
            data.spriteKey ?? null,
            data.masterPlaylistKey,
          ],
        );
      },
    );

    if (result.processed) {
      logger.info(
        { eventId: envelope.id, videoId: data.videoId, durationSec: data.durationSeconds },
        'Video marked ready from transcode completion',
      );
    }
    return { processed: result.processed };
  }

  async handleVideoTranscodeFailed(
    envelope: EventEnvelope<unknown>,
  ): Promise<{ processed: boolean }> {
    const data = VideoTranscodeFailedEventDataSchema.parse(envelope.data);
    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `UPDATE videos
           SET status = 'failed',
               failure_reason = $2,
               updated_at = NOW()
           WHERE id = $1`,
          [data.videoId, data.reason],
        );
      },
    );

    if (result.processed) {
      logger.warn(
        { eventId: envelope.id, videoId: data.videoId, reason: data.reason },
        'Video marked failed from transcode failure event',
      );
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
        await client.query(
          `UPDATE titles
           SET created_by = $2, updated_at = NOW()
           WHERE created_by = $1`,
          [data.userId, ANONYMIZED_CREATOR_ID],
        );
      },
    );

    if (result.processed) {
      logger.info({ eventId: envelope.id, userId: data.userId }, 'Anonymized creator on user.deleted');
    }
    return { processed: result.processed };
  }
}
