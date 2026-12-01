import { Inject, Injectable, Optional } from '@nestjs/common';
import type pg from 'pg';
import { type EventEnvelope, VideoUploadedEventDataSchema } from '@streamlite/events';
import { logger } from '@streamlite/logger';
import { IdempotentConsumer } from '@streamlite/outbox';
import { TRANSCODER_CONFIG, type TranscoderConfig, loadTranscoderConfig } from '../config.js';
import { TRANSCODER_POOL } from '../store/database.js';

const CONSUMER_NAME = 'transcoder-svc';

@Injectable()
export class VideoUploadedConsumer {
  private readonly cfg: TranscoderConfig;

  constructor(
    @Inject(TRANSCODER_POOL) private readonly pool: pg.Pool,
    @Optional() @Inject(TRANSCODER_CONFIG) config?: TranscoderConfig,
  ) {
    this.cfg = config ?? loadTranscoderConfig();
  }

  /**
   * Decouples Kafka message consumption from CPU-bound transcoding by idempotently
   * inserting a queued job row and immediately releasing the consumer offset.
   */
  async handleMessage(envelope: EventEnvelope<unknown>): Promise<{ processed: boolean }> {
    const data = VideoUploadedEventDataSchema.parse(envelope.data);

    const result = await IdempotentConsumer.execute(
      this.pool,
      CONSUMER_NAME,
      envelope.id,
      async (client) => {
        await client.query(
          `INSERT INTO jobs (video_id, source_key, max_attempts)
           VALUES ($1, $2, $3)
           ON CONFLICT (video_id) DO NOTHING`,
          [data.videoId, data.rawS3Key, this.cfg.maxAttempts],
        );
      },
    );

    if (result.processed) {
      logger.info(
        { eventId: envelope.id, videoId: data.videoId, sourceKey: data.rawS3Key },
        'Queued transcoding job from video.uploaded event',
      );
    }

    return { processed: result.processed };
  }
}
